// src/destinations/sync.ts
// Server-only. Queues one sync row per (change set, destination) and pushes it; failures retry with backoff from the tick.
import { publishedPostUrl } from "./wp-post-push";
import { isShopifyEntity, isWpEntity, type ChangeSet, type Lang } from "../domain/types";
import { afterSocialPush } from "../social/comments-status";
import type { DestinationSync, Store } from "../store/types";
import type { GoogleCreds } from "./google-api";
import type { ShopifyCreds } from "./shopify-client";
import { shopifyErrorText } from "./shopify-errors";
import { googleSyncLine } from "./google-lines";
import { adapterFor } from "./registry";
import { decryptSecrets, encryptSecrets } from "./secrets";
import { socialMissingLines, socialSyncLine } from "./social-lines";
import type { PushResult } from "./types";
import { formatSyncError, wpErrorText } from "./wp-errors";

export interface SyncDeps {
  store: Store;
  secretKey: Buffer | null;
  fetch?: typeof fetch;
  log?: (s: string) => void;
  /** Waits between Instagram container polls; default a real timer. */
  sleep?: (ms: number) => Promise<void>;
  /** Claudia's Google OAuth client (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET); null or absent = Google pushes fail as not connected. */
  google?: GoogleCreds | null;
  /** Claudia's Shopify app credentials (SHOPIFY_CLIENT_ID / SHOPIFY_CLIENT_SECRET); null or absent = an expired Shopify token cannot be refreshed. */
  shopify?: ShopifyCreds | null;
}
export const BACKOFF_MS = [60_000, 300_000, 1_500_000, 7_200_000, 36_000_000] as const;
export const MAX_ATTEMPTS = 5;

/** Lease the store hook puts on the rows it creates, so a tick running at the same time does not push them too. */
export const HOOK_LEASE_MS = 5 * 60_000;
/** How long one run holds a row while pushing it (claimSync); a run that crashed frees it after this. */
export const PUSH_LEASE_MS = 5 * 60_000;
/** Error codes after which a social or Google destination is marked "error" (the connection itself is broken); the comment poller uses the same set. */
export const CONNECTION_CODES: ReadonlySet<string> = new Set(["sm_meta_token", "sm_meta_permission", "sm_google_revoked", "sm_google_scope", "sm_google_permission"]);
/** The Shopify failures that mean the connection itself is broken (kept apart: the comment pollers share CONNECTION_CODES). */
export const SHOPIFY_CONNECTION_CODES: ReadonlySet<string> = new Set(["sm_shopify_revoked", "sm_shopify_scope"]);

/**
 * One pending row per destination that has something to push for this set. `leaseMs` moves the row's first
 * `next_at` into the future (the caller pushes it itself right away; a concurrent tick must not pick it).
 */
export async function enqueueForChangeSet(store: Store, cs: ChangeSet, now: Date, opts: { leaseMs?: number } = {}): Promise<DestinationSync[]> {
  const nextAt = new Date(now.getTime() + (opts.leaseMs ?? 0)).toISOString();
  const out: DestinationSync[] = [];
  for (const dest of await store.listDestinations(cs.venue_id)) {
    if (dest.status === "disconnected") continue;
    const adapter = adapterFor(dest.kind);
    if (!adapter) continue;
    const relevant = adapter.relevant(cs.changes);
    if (relevant.length === 0) continue;
    out.push(await store.createSync({ venue_id: cs.venue_id, destination_id: dest.id, change_set_id: cs.id, payload: { kind: dest.kind, changes: relevant.length }, next_at: nextAt }));
  }
  return out;
}

/**
 * Runs one attempt; returns null when the row is not pending, another run holds it (claimSync), or its destination is gone.
 * The row is claimed for PUSH_LEASE_MS first and freed with the outcome, so two runs never push the same row at once.
 */
export async function runSync(d: SyncDeps, listed: DestinationSync, now: Date): Promise<PushResult | null> {
  const log = d.log ?? ((s: string) => console.log(s));
  if (listed.status !== "pending") return null;
  if (!(await d.store.claimSync(listed.id, now.toISOString(), new Date(now.getTime() + PUSH_LEASE_MS).toISOString()))) return null;
  // Fresh read after the claim: the listed copy may predate another run's outcome.
  const sync = await d.store.getSync(listed.id);
  if (sync.status !== "pending") {
    await d.store.updateSync(sync.id, { leased_until: null });
    return null;
  }
  const venue = await d.store.getVenue(sync.venue_id);
  const dest = (await d.store.listDestinations(sync.venue_id)).find((x) => x.id === sync.destination_id);
  const withSecrets = dest ? await d.store.getDestination(sync.venue_id, dest.kind) : null;
  const adapter = dest ? adapterFor(dest.kind) : null;
  if (!dest || !withSecrets || !adapter) {
    await d.store.updateSync(sync.id, { status: "failed", attempts: sync.attempts + 1, last_error: "destination not found", updated_at: now.toISOString(), leased_until: null });
    return null;
  }
  const attempts = sync.attempts + 1;
  if (dest.status === "disconnected") {
    // Disconnected since the approval: nothing is sent, and the connection stays "disconnected" (not "error").
    const last_error = dest.kind === "shopify" ? formatSyncError("sm_shopify_revoked", "The store was disconnected.") : "destination disconnected";
    await d.store.updateSync(sync.id, { status: "failed", attempts, last_error, updated_at: now.toISOString(), leased_until: null });
    return { ok: false, retry: false, error: last_error, line: { bg: "не е свързан", en: "not connected" } };
  }
  const connectionError = (e: unknown, retry: boolean): PushResult => ({ ok: false, retry, error: e instanceof Error ? e.message : String(e), line: { bg: "WordPress: грешка при свързването", en: "WordPress: connection error" } });
  // A missing key or undecryptable secrets will not fix themselves: fail at once. Anything else (a store hiccup
  // while loading the set, an unexpected throw) is worth another attempt with the normal backoff.
  const result = await (async (): Promise<PushResult> => {
    if (!d.secretKey) return connectionError("DESTINATION_SECRET_KEY is not set", false);
    let secrets: Record<string, string>;
    try {
      secrets = decryptSecrets(withSecrets.secrets, d.secretKey);
    } catch (e) {
      return connectionError(e, false);
    }
    const key = d.secretKey;
    // Results this destination stored for a set (partial ones from failed attempts included): adapters skip what is already out.
    const resultsOf = async (changeSetId: string) =>
      (await d.store.listSyncs({ changeSetId })).filter((s) => s.destination_id === dest.id && s.result).map((s) => s.result as Record<string, unknown>);
    const saveConnection = async (config: Record<string, unknown>, fresh: Record<string, string>) => {
      if ((await d.store.getDestination(dest.venue_id, dest.kind))?.status === "disconnected") return; // disconnected during the push
      await d.store.upsertDestination({ venue_id: dest.venue_id, kind: dest.kind, config, secrets: encryptSecrets(fresh, key), status: dest.status });
    };
    const currentSecrets = async () => {
      const current = await d.store.getDestination(dest.venue_id, dest.kind);
      return current && current.id === dest.id && current.status !== "disconnected" ? decryptSecrets(current.secrets, key) : null;
    };
    const patchConfig = async (set: Record<string, unknown>, remove: readonly string[] = []) => {
      const current = await d.store.getDestination(dest.venue_id, dest.kind);
      if (!current || current.id !== dest.id || current.status === "disconnected") return; // disconnected during the push
      const config: Record<string, unknown> = { ...current.config, ...set };
      for (const k of remove) delete config[k];
      await d.store.updateDestination(current.id, { config });
    };
    // Written to the row at once (before a call whose answer might be lost), so a retry knows what may already be out.
    const checkpoint = async (partial: Record<string, unknown>) => {
      await d.store.updateSync(sync.id, { result: partial, updated_at: now.toISOString() });
    };
    try {
      const cs = await d.store.getChangeSet(sync.change_set_id);
      const prior = await resultsOf(sync.change_set_id);
      return await adapter.push({ venue, destination: dest, secrets, changeSet: cs, changes: adapter.relevant(cs.changes), fetch: d.fetch, now, prior, resultsOf, saveConnection, currentSecrets, patchConfig, sleep: d.sleep, checkpoint, loadSite: () => d.store.getSite(venue.id), google: d.google, shopify: d.shopify });
    } catch (e) {
      return connectionError(e, true);
    }
  })();
  const social = dest.kind === "facebook" || dest.kind === "instagram" || dest.kind === "google";
  // Comment sets: the social_comments rows follow what went out (never fails the push; no comment text in the log).
  const commentStatus = (r: Record<string, unknown> | null | undefined) =>
    social && r ? afterSocialPush(d.store, sync, r, now.toISOString()).catch((e) => log(`[comments] status update after push ${sync.id} failed: ${e instanceof Error ? e.message : String(e)}`)) : undefined;
  if (result.ok) {
    await d.store.updateSync(sync.id, { status: "done", attempts, last_error: null, result: result.result, updated_at: now.toISOString(), leased_until: null });
    if (dest.status === "error") await d.store.updateDestination(dest.id, { status: "connected", last_error: null });
    await commentStatus(result.result);
    return result;
  }
  const stored = formatSyncError(result.code, result.error);
  const giveUp = !result.retry || attempts >= MAX_ATTEMPTS;
  // Attempt n waits BACKOFF_MS[n-1]; attempts past the table reuse its last entry.
  const nextAt = new Date(now.getTime() + (BACKOFF_MS[Math.min(attempts, BACKOFF_MS.length) - 1] ?? BACKOFF_MS[BACKOFF_MS.length - 1])).toISOString();
  await d.store.updateSync(sync.id, { status: giveUp ? "failed" : "pending", attempts, next_at: nextAt, last_error: stored, updated_at: now.toISOString(), leased_until: null, ...(result.partial ? { result: result.partial } : {}) });
  await commentStatus(result.partial);
  // WordPress: any final failure marks the connection. Facebook/Instagram/Google/Shopify: only a broken token or a missing
  // permission does; a refused photo, refused hours, an edit that conflicts with the Shopify admin or an outage says nothing
  // about the connection.
  const byCode = social || dest.kind === "shopify";
  if (giveUp && (!byCode || CONNECTION_CODES.has(result.code ?? "") || SHOPIFY_CONNECTION_CODES.has(result.code ?? ""))) {
    // Disconnected during the push: it stays so.
    const current = await d.store.getDestination(dest.venue_id, dest.kind);
    if (current?.id === dest.id && current.status !== "disconnected") await d.store.updateDestination(dest.id, { status: "error", last_error: stored });
  }
  log(`[destinations] ${dest.kind} push for set ${sync.change_set_id} failed (attempt ${attempts}${giveUp ? ", giving up" : `, next at ${nextAt}`}): ${result.error}`);
  return result;
}

type QueueReport = { done: string[]; retry: string[]; failed: string[] };

/**
 * Pushes one destination's pending rows strictly in order (oldest first), so a late retry can never overwrite a
 * newer set or bring back an undone one.
 * - A row that ends `done` or fails for good (`failed`) lets the queue go on: nothing is left to protect behind it.
 * - A row that will be retried stops the queue; the rows behind it wait until that row's next attempt.
 * - Without `force` (the tick) only due rows run, and a pending row that is not due yet blocks the rows behind it.
 * - With `force` (the store hook, right after an apply) next_at is ignored, except for a row another approval is still
 *   pushing (never attempted, leased into the future, not in `ownIds`): the run leaves it alone, hands its own rows
 *   back to the queue (due now) and stops; the run that is pushing that row picks them up when it re-reads the queue.
 */
export async function runDestinationQueue(d: SyncDeps, destinationId: string, now: Date, opts: { force: boolean; venueId?: string; ownIds?: string[] }): Promise<QueueReport> {
  const report: QueueReport = { done: [], retry: [], failed: [] };
  const own = new Set(opts.ownIds ?? []);
  const nowIso = now.toISOString();
  const pending = async () => (await d.store.listSyncs({ venueId: opts.venueId, status: ["pending"] })).filter((s) => s.destination_id === destinationId);
  // Re-read the queue after each pass so rows handed back by a concurrent approval are pushed too (bounded).
  for (let pass = 0; pass < 20; pass++) {
    const rows = await pending();
    if (rows.length === 0) break;
    let stop = false;
    let progressed = false;
    for (const [i, sync] of rows.entries()) {
      const leasedByOther = !own.has(sync.id) && sync.attempts === 0 && sync.next_at > nowIso;
      if (opts.force ? leasedByOther : sync.next_at > nowIso) {
        for (const behind of rows.slice(i)) {
          if (opts.force && own.has(behind.id)) await d.store.updateSync(behind.id, { next_at: nowIso, updated_at: nowIso });
        }
        stop = true;
        break;
      }
      const r = await runSync(d, sync, now);
      progressed = true;
      const fresh = await d.store.getSync(sync.id);
      if (fresh.status === "done") {
        report.done.push(sync.id);
        continue;
      }
      if (r === null && fresh.status === "pending") {
        // Another run holds this row (claimSync): it pushes it and the rows behind it; leave them alone.
        stop = true;
        break;
      }
      if (r === null || fresh.status === "failed") {
        report.failed.push(sync.id);
        continue;
      }
      report.retry.push(sync.id);
      for (const behind of rows.slice(i + 1)) {
        await d.store.updateSync(behind.id, { next_at: fresh.next_at, updated_at: nowIso });
        report.retry.push(behind.id);
      }
      stop = true;
      break;
    }
    if (stop || !progressed) break;
  }
  return report;
}

/** Pushes every destination that has a due pending row, each destination's rows in order; called from the tick. */
export async function runPendingSyncs(d: SyncDeps, opts: { venueId?: string; now: Date }): Promise<QueueReport> {
  const report: QueueReport = { done: [], retry: [], failed: [] };
  const due = await d.store.listSyncs({ venueId: opts.venueId, status: ["pending"], dueBefore: opts.now.toISOString(), limit: 50 });
  const destinations = new Map<string, string>();
  for (const s of due) if (!destinations.has(s.destination_id)) destinations.set(s.destination_id, s.venue_id);
  for (const [destinationId, venueId] of destinations) {
    const r = await runDestinationQueue(d, destinationId, opts.now, { force: false, venueId });
    report.done.push(...r.done);
    report.retry.push(...r.retry);
    report.failed.push(...r.failed);
  }
  return report;
}

/**
 * One line per destination for the owner's confirmation ("WordPress: updated ✅"), from the sync rows of the set;
 * a set with WordPress changes and no active WordPress connection gets "not connected, the change was not sent".
 */
export async function syncLines(store: Store, changeSetId: string, lang: Lang): Promise<string[]> {
  const rows = await store.listSyncs({ changeSetId });
  const cs = await store.getChangeSet(changeSetId);
  if (cs.changes.some((c) => isWpEntity(c.entity))) {
    const wp = (await store.listDestinations(cs.venue_id)).find((x) => x.kind === "wordpress" && x.status !== "disconnected");
    if (!wp) return [lang === "bg" ? "WordPress: не е свързан, промяната не е изпратена" : "WordPress: not connected, the change was not sent"];
  }
  if (cs.changes.some((c) => isShopifyEntity(c.entity))) {
    const shop = (await store.listDestinations(cs.venue_id)).find((x) => x.kind === "shopify" && x.status !== "disconnected");
    if (!shop) return [lang === "bg" ? "Shopify: не е свързан, промяната не е изпратена" : "Shopify: not connected, the change was not sent"];
  }
  const lines = rows.map((s) => {
    const kind = String(s.payload.kind ?? "destination");
    if (kind === "facebook" || kind === "instagram") return socialSyncLine(kind, s.status, s.result, s.last_error, lang);
    if (kind === "google") return googleSyncLine(s.status, s.result, s.last_error, lang);
    const name = kind === "wordpress" ? "WordPress" : kind === "shopify" ? "Shopify" : kind;
    const post = kind === "wordpress" && s.status === "done" ? publishedPostUrl(s.result) : null;
    if (post) return lang === "bg" ? `${name}: публикувано ✅ ${post}` : `${name}: published ✅ ${post}`;
    if (s.status === "done") return lang === "bg" ? `${name}: обновено ✅` : `${name}: updated ✅`;
    if (s.status === "pending") return lang === "bg" ? `${name}: не успях да обновя, ще опитам пак` : `${name}: update failed, will retry`;
    const text = kind === "shopify" ? shopifyErrorText(s.last_error, lang) : wpErrorText(s.last_error, lang);
    return lang === "bg" ? `${name}: грешка: ${text}` : `${name}: error: ${text}`;
  });
  // Social posts aimed at a network without an active connection: say so (after the networks that did get it).
  const active = new Set((await store.listDestinations(cs.venue_id)).filter((x) => x.status !== "disconnected").map((x) => x.kind));
  return [...lines, ...socialMissingLines(cs.changes, active, lang)];
}
