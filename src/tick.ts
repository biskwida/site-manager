// src/tick.ts
import type { Messenger } from "./bot/messenger";
import { runPendingSyncs, type SyncDeps } from "./destinations/sync";
import { refreshInstagramTokens } from "./destinations/instagram";
import { pollDeployments } from "./deploy/run";
import type { Deployer } from "./deploy/types";
import { planChange } from "./domain/changes";
import { baseLang, itemName, keep, tr } from "./domain/format";
import type { Lang, Venue } from "./domain/types";
import type { ApplyResult, ExpiredTimer, SocialComment, Store } from "./store/types";
import { limitReachedLine, usageLine } from "./bot/limit";
import { channelOf, isMetaChannel } from "./channels/ref";
import { formatDateTime } from "./time";
import { COMMENT_POST_WINDOW_MS, pollVenueComments, purgeOldComments } from "./social/comments-poll";
import { runCampaigns, type CampaignRunDeps } from "./campaigns/run";
import { settleOpenCampaigns } from "./campaigns/settle";
import { runPostIdeas, type PostIdeasDeps } from "./social/post-ideas/run";
import { COMMENT_SET_MAX_ROWS, commentsOfSet, needsNoReply, proposalTargets, proposalTtlHours, proposalTtlMs, proposeForComments } from "./social/comments-propose";
import type { DraftFn } from "./social/comments-draft";
import { autoReplyToComments, type AutoChecks } from "./social/comments-auto";
import { runCommentDigests } from "./social/comments-digest";
import { entitlement, planIncludes } from "./billing/entitlements";
import { runShopifyDaily } from "./shopify/daily";
import { notifyShopifyFailed } from "./shopify/notices";
import { pauseExpiredTrials, sendTrialReminders, type TrialBilling } from "./billing/reminders";
import { runPreviewDeletion, type PreviewDeleteDeps } from "./billing/preview-delete";
import { sendPreviewReminders } from "./billing/preview-reminders";
import { pollVenueReviews } from "./social/reviews-poll";
import { runDailyBackups, type BackupDeps } from "./backup/run";
import { notifyGoogleBroken, notifyGoogleHoursFailed } from "./social/google-notices";

export interface TickDeps {
  store: Store;
  messenger: Messenger | null;
  now: Date;
  /** Restrict to one venue (the per-webhook tick). */
  venueId?: string;
  /** Destination pushes to retry (src/destinations/sync.ts); null/undefined = skip. */
  sync?: SyncDeps | null;
  /** When set, in-flight deployments are polled (pollDeployments). */
  deployer?: Deployer | null;
  /** Comment reply drafting (src/social/comments-draft.ts); null/undefined = comments are polled but never proposed. */
  comments?: { draft: DraftFn; auto?: AutoChecks | null } | null;
  /** Billing (BILLING_ENABLED on): the free trial's end and its reminders. null/undefined = billing is off, the tick does none of it. */
  billing?: TrialBilling | null;
  /** Daily backups (BACKUP_S3_* set); null/undefined = no backups are taken. */
  backups?: BackupDeps | null;
  /** Weekly post ideas (src/social/post-ideas): the model call and the card renderer; null/undefined = no ideas are sent. */
  postIdeas?: Pick<PostIdeasDeps, "ideas" | "render" | "venues"> | null;
  /** Campaigns around holidays (src/campaigns): the model call, the card renderer and Instagram's numbers; null/undefined = none are proposed or reported. */
  campaigns?: Pick<CampaignRunDeps, "write" | "render" | "insights" | "venues"> | null;
  /** The app's public base URL (PUBLIC_BASE_URL), for the dashboard link of the Google notices; absent = those notices are not sent. */
  baseUrl?: string;
  /**
   * Deleting ended, unpaid and unused previews (src/billing/preview-delete.ts): the backup bucket, the deployer and the operator's
   * notes it works with. null/undefined = nothing is warned or deleted (PREVIEW_AUTO_DELETE=false, and every per-webhook tick).
   */
  previewDelete?: Pick<PreviewDeleteDeps, "blobs" | "deployer" | "notifyOps"> | null;
}
export interface TickReport {
  applied: string[];
  auto: string[];
  reminded: string[];
  expired: string[];
  /** Venue ids whose site became ready / failed this tick. */
  deployed: string[];
  deployFailed: string[];
  /** Draft venue ids deleted this tick. */
  cleaned: string[];
  /** Destination sync rows pushed by this tick. */
  pushed?: string[];
  /** Due scheduled sets refused by the monthly change limit (now cancelled). */
  limited?: string[];
  /** New customer comments stored this tick (comment replies, 2026-10-15); absent without sync deps. */
  comments_found?: number;
  /** Comment sets proposed this tick (comments in mode "each", Google reviews in "each" and "digest"); absent without sync deps. */
  comments_proposed?: number;
  /** Comments answered without the owner's approval this tick (venues that turned it on, src/social/comments-auto.ts). */
  comments_auto_replied?: number;
  /** New Google reviews stored this tick (global tick only); absent without sync deps. */
  reviews_found?: number;
  /** Venue ids that got their daily comment digest this tick (global tick only). */
  digests?: string[];
  /** Venue ids whose free trial ran out and were paused this tick (billing on only). */
  trials_paused?: string[];
  /** Trial reminders sent this tick (billing on only). */
  trial_reminders?: number;
  /** Preview reminders sent this tick ("ends soon", "ended"; src/billing/preview-reminders.ts); absent when none was sent. */
  preview_reminders?: number;
  /** Ended, unpaid previews whose owner was warned of the deletion in this tick (venue ids), and the ones deleted (slugs). */
  preview_delete_warned?: string[];
  previews_deleted?: string[];
  /** Venue ids whose Shopify store got its morning brief / a season package this tick (global tick only). */
  shopify_briefs?: string[];
  shopify_seasons?: string[];
  /** Venue ids backed up this tick (global tick only). */
  backed_up?: string[];
  /** Venue ids whose backup failed this tick (retried at the next tick). */
  backup_failed?: string[];
  /** Venue ids that got their weekly post ideas this tick (global tick only). */
  post_ideas?: string[];
  /** Venue ids that got a campaign proposal / a campaign report this tick (global tick only). */
  campaigns_proposed?: string[];
  campaigns_reported?: string[];
}

const HOUR = 3_600_000;
const PROPOSAL_TTL_MS = 2 * HOUR;
const REMIND_WINDOW_MS = 24 * HOUR;
/** Wizard drafts nobody published are deleted after this. */
export const DRAFT_TTL_MS = 48 * HOUR;

async function langFor(store: Store, venueId: string, chatRef: string | null): Promise<{ lang: Lang; tz: string }> {
  const venue = await store.getVenue(venueId);
  const member = chatRef === null ? null : await store.findMember(chatRef);
  return { lang: member ? baseLang(member.lang) : venue.default_lang, tz: venue.tz };
}

/** Applies due scheduled sets, writes auto sets for elapsed timers, reminds about upcoming sets, expires stale proposals. */
export async function runTick(d: TickDeps): Promise<TickReport> {
  const now = d.now.toISOString();
  const report: TickReport = { applied: [], auto: [], reminded: [], expired: [], deployed: [], deployFailed: [], cleaned: [], limited: [] };

  // 1. Stale proposals (before applying, so an old proposal cannot be applied by a late tap). 2 h; comment sets and post ideas 24 h, campaigns and season packages 72 h, and
  //    every owner who got a comment set's buttons is told; its comments become expired.
  const cutoff = new Date(d.now.getTime() - PROPOSAL_TTL_MS).toISOString();
  for (const cs of await d.store.listProposedBefore(cutoff, d.venueId)) {
    if (Date.parse(cs.created_at) > d.now.getTime() - proposalTtlMs(cs.source)) continue;
    // Conditional: a tap that confirmed the set between the list and this write wins.
    if ((await d.store.expireChangeSet(cs.id, now)) !== "expired") continue;
    report.expired.push(cs.id);
    if (d.messenger) {
      const hours = proposalTtlHours(cs.source);
      for (const [chatRef, messageRef] of proposalTargets(cs)) {
        const { lang } = await langFor(d.store, cs.venue_id, chatRef);
        const preview = lang === "bg" ? cs.preview_bg : cs.preview_en;
        const line = tr(lang, `⌛ Изтекло: предложението не беше потвърдено в рамките на ${hours} часа.`, `⌛ Expired: the proposal was not confirmed within ${hours} hours.`);
        await d.messenger.conclude(chatRef, messageRef, `${preview}\n\n${line}`, line, { proactive: true });
      }
    }
    if (cs.source === "comment") for (const c of await commentsOfSet(d.store, cs)) await d.store.updateComment(c.id, { status: "expired" });
  }

  // 1b. Campaigns follow their main change set (src/campaigns/settle.ts): decided on the dashboard, expired above, or taken back with an
  //     undo. Before step 2, so a stopped campaign's next post does not go out.
  try {
    await settleOpenCampaigns({ store: d.store, messenger: d.messenger, now: d.now }, d.venueId);
  } catch (e) {
    console.error("[tick] settling campaigns failed:", e instanceof Error ? e.name : "error");
  }

  // 2. Due scheduled sets.
  for (const cs of await d.store.listDue(now, d.venueId)) {
    let result: ApplyResult;
    try {
      result = await d.store.applyChangeSet(cs.id, now);
    } catch (e) {
      console.error(`[tick] apply ${cs.id} failed:`, e instanceof Error ? e.message : e);
      continue;
    }
    if (result === "limited") {
      // The store cancelled it (monthly change limit), so later ticks leave it alone; the owner hears why once.
      // Its "⏰ Scheduled for …" message is concluded with the limit line, like an expired proposal. Telegram edits that message
      // in place without a notification, so the owner also gets a new message; elsewhere conclude already sends `text` as one.
      report.limited?.push(cs.id);
      if (d.messenger && cs.chat_ref !== null) {
        const { lang } = await langFor(d.store, cs.venue_id, cs.chat_ref);
        const summary = lang === "bg" ? cs.summary_bg : cs.summary_en;
        const preview = lang === "bg" ? cs.preview_bg : cs.preview_en;
        const line = await limitReachedLine(d.store, cs.venue_id, d.now, lang);
        const text = `${tr(lang, "⛔ Не е приложено по график", "⛔ Not applied as scheduled")}: ${summary}\n${line}`;
        if (cs.message_ref !== null) await d.messenger.conclude(cs.chat_ref, cs.message_ref, `${preview}\n\n${line}`, text, { proactive: true });
        if (cs.message_ref === null || !isMetaChannel(channelOf(cs.chat_ref))) await d.messenger.send(cs.chat_ref, text, { proactive: true });
      }
      continue;
    }
    if (result !== "applied") continue;
    report.applied.push(cs.id);
    if (d.messenger && cs.chat_ref !== null) {
      const { lang } = await langFor(d.store, cs.venue_id, cs.chat_ref);
      const summary = lang === "bg" ? cs.summary_bg : cs.summary_en;
      const usage = await usageLine(d.store, cs.venue_id, d.now, lang);
      const text = cs.source === "undo" ? `${tr(lang, "↩️ Отменено", "↩️ Reverted")}: ${summary}` : `${tr(lang, "✅ Приложено по график", "✅ Applied as scheduled")}: ${summary}`;
      await d.messenger.send(cs.chat_ref, usage ? `${text}\n${usage}` : text, { proactive: true });
    }
  }

  // 3. Auto sets for elapsed timers (read-time effectiveness already hides them; this makes the log complete).
  for (const t of await d.store.listExpiredTimers(now, d.venueId)) {
    try {
      const id = await writeAutoSet(d.store, t, now);
      report.auto.push(id);
    } catch (e) {
      console.error(`[tick] auto set for ${t.item.id} failed:`, e instanceof Error ? e.message : e);
    }
  }

  // 3b. The free trial's end (billing on only): pause trials that ran out, then send the two reminders (once each). Pausing stops NEW owner
  //     proposals only; the due scheduled sets above and the auto reverts of step 3 have already run, and nothing goes offline.
  if (d.billing?.config.billingEnabled) {
    try {
      const b = { store: d.store, messenger: d.messenger, billing: d.billing, venueId: d.venueId };
      report.trials_paused = await pauseExpiredTrials(b, d.now);
      report.trial_reminders = await sendTrialReminders(b, d.now);
    } catch (e) {
      console.error("[tick] trial end failed:", e instanceof Error ? e.message : e);
    }
  }

  // 3c. Preview sites (built in the chat, not paid for yet), with billing on or off: the owner hears once that the preview ends soon,
  //     and once that it ended. The page itself reads the preview's age, so nothing is hidden or deleted here.
  try {
    const n = await sendPreviewReminders({ store: d.store, messenger: d.messenger, venueId: d.venueId }, d.now);
    if (n > 0) report.preview_reminders = n;
  } catch (e) {
    console.error("[tick] preview reminders failed:", e instanceof Error ? e.message : e);
  }

  // 3d. An ended preview that stayed unpaid and unused: the warning a week before, then the deletion (the global tick only).
  if (d.previewDelete && !d.venueId) {
    const r = await runPreviewDeletion({ store: d.store, messenger: d.messenger, ...d.previewDelete }, d.now);
    if (r.warned.length > 0) report.preview_delete_warned = r.warned;
    if (r.deleted.length > 0) report.previews_deleted = r.deleted;
  }

  // 4. Reminders for sets due within 24 h.
  const until = new Date(d.now.getTime() + REMIND_WINDOW_MS).toISOString();
  for (const cs of await d.store.listUpcoming(now, until, d.venueId)) {
    await d.store.updateChangeSet(cs.id, { reminded_at: now });
    report.reminded.push(cs.id);
    if (d.messenger && cs.chat_ref !== null && cs.apply_at) {
      const { lang, tz } = await langFor(d.store, cs.venue_id, cs.chat_ref);
      const summary = lang === "bg" ? cs.summary_bg : cs.summary_en;
      await d.messenger.send(cs.chat_ref, `${tr(lang, "⏰ Напомняне: на", "⏰ Reminder: on")} ${formatDateTime(cs.apply_at, lang, tz)} ${tr(lang, "ще се приложи", "this will be applied")}: ${summary}`, { proactive: true });
    }
  }

  // 5. Deployments in flight (only when the caller has a deployer; tests of the content tick pass none).
  if (d.deployer) {
    try {
      const r = await pollDeployments({ store: d.store, deployer: d.deployer, messenger: d.messenger, now: () => d.now, venueId: d.venueId });
      report.deployed = r.ready;
      report.deployFailed = r.failed;
    } catch (e) {
      console.error("[tick] pollDeployments failed:", e instanceof Error ? e.message : e);
    }
  }

  // 6. Abandoned wizard drafts.
  report.cleaned = await cleanupDrafts({ store: d.store, now: d.now, venueId: d.venueId });

  // 7. Destination pushes that failed earlier (WordPress etc.), with backoff.
  if (d.sync) {
    try {
      const r = await runPendingSyncs(d.sync, { venueId: d.venueId, now: d.now });
      report.pushed = r.done;
      // A Shopify push that failed for good: whoever approved it is told why. A Google push that failed for good: the owner edits the profile (or answers the review) by hand. A broken connection
      // is told once by the notice of step 9 instead.
      if (d.messenger && r.failed.length > 0) await notifyPushFailures({ store: d.store, messenger: d.messenger, now: d.now, baseUrl: d.baseUrl ?? "", log: d.sync.log }, r.failed);
    } catch (e) {
      console.error("[tick] destination syncs failed:", e instanceof Error ? e.message : e);
    }
    // 8. Instagram tokens older than 30 days (social track, appended 2026-10-11): refresh before they expire at 60.
    try {
      await refreshInstagramTokens(d.sync, { venueId: d.venueId, now: d.now });
    } catch (e) {
      console.error("[tick] instagram token refresh failed:", e instanceof Error ? e.message : e);
    }
    // 9. Customer comments under the venue's posts (comment replies, 2026-10-15), global tick only: read every 15 min per venue
    //    (after step 8, so Instagram tokens are fresh) and propose in mode "each" (digest venues wait for their daily digest,
    //    "off" venues only show them on the dashboard). The per-venue tick runs before an owner's agent turn inside the webhook
    //    budget: it makes no Graph read and no model call, and only re-sends that venue's held comments (deferred, drafts
    //    stored), so the owner who just wrote gets them at once. Keep 30 days: the purge runs on the global tick only.
    //    Google reviews are proposed one at a time in modes "each" and "digest" alike (never in a digest batch, never posted
    //    without ✅), at most COMMENT_SET_MAX_ROWS per tick, newest first; the rest wait for the next tick.
    // With billing on, comments are read and drafted only for venues whose plan includes them (a free trial with no plan has every feature).
    // Paused venues are not gated here: the owner decides what to do with replies, and nothing is posted before their tap (automatic replies ask entitlement themselves).
    const commentsAllowed = (venue: Pick<Venue, "plan">) => !d.billing?.config.billingEnabled || planIncludes(venue.plan, "comments");
    report.comments_found = 0;
    report.comments_proposed = 0;
    report.reviews_found = 0;
    let venues: Venue[] = [];
    try {
      venues = d.venueId ? [await d.store.getVenue(d.venueId)] : await d.store.listVenues({ status: "live" });
    } catch (e) {
      console.error("[tick] comment poll failed:", e instanceof Error ? e.name : "error");
    }
    for (const venue of venues) {
      // One venue's failure (Graph, drafting) never stops the others.
      try {
        if (!commentsAllowed(venue)) continue; // billing on: the plan has no comments, so nothing is read or drafted for it
        if (!d.venueId) {
          const r = await pollVenueComments(d.sync, venue, d.now);
          report.comments_found += r.inserted.length;
        }
        // Google reviews (spec ruling 2: not read at all in mode "off"). The poll itself withdraws a proposal that waited on a
        // review edited or answered on Google since, and tells the owners why; an edited review is proposed again below.
        if (!d.venueId && venue.comment_mode !== "off") {
          const rr = await pollVenueReviews(d.sync, venue, d.now, { messenger: d.messenger });
          report.reviews_found += rr.inserted.length;
        }
        // Automatic replies, in every notification mode. Posting without a tap needs a venue in good standing, not only the plan.
        if (!d.venueId && d.messenger && d.comments?.auto && venue.comment_auto !== "off" && (!d.billing || entitlement(venue, "comments", d.now, d.billing.config).ok)) {
          const auto = await autoReplyToComments({ store: d.store, messenger: d.messenger, now: () => d.now, draft: d.comments.draft, checks: d.comments.auto, log: d.sync.log }, venue);
          if (auto.length > 0) report.comments_auto_replied = (report.comments_auto_replied ?? 0) + auto.length;
        }
        if (!d.comments || !d.messenger || venue.comment_mode === "off") continue;
        const since = new Date(d.now.getTime() - COMMENT_POST_WINDOW_MS).toISOString();
        // Newest first (listComments): the reviews past the per-tick cap are the oldest.
        const sendable = (await d.store.listComments(venue.id, { status: ["new"], since })).filter((c) => !needsNoReply(c) && (!d.venueId || (c.deferred && c.draft_kind !== null)));
        const reviews = sendable.filter((c) => c.network === "google").slice(0, COMMENT_SET_MAX_ROWS);
        const fresh = [...(venue.comment_mode === "each" ? sendable.filter((c) => c.network !== "google") : []), ...reviews];
        if (fresh.length === 0) continue;
        const draft = d.venueId ? noDraftOnScopedTick : d.comments.draft;
        // Read the status again right before proposing: the owner's agent turn (list_comments, then reply_to_comments) may have
        // proposed some of these meanwhile, and a second proposal for the same comment must not go out.
        const current = await Promise.all(fresh.map((c) => d.store.getComment(c.id)));
        const still = current.filter((c): c is SocialComment => c !== null && c.status === "new");
        if (still.length === 0) continue;
        const p = await proposeForComments({ store: d.store, messenger: d.messenger, now: () => d.now, draft, log: d.sync.log }, venue, still, { mode: "each" });
        report.comments_proposed += p.sets.length;
      } catch (e) {
        console.error(`[tick] comments for venue ${venue.id} failed:`, e instanceof Error ? e.name : "error");
      } finally {
        // Not gated by the plan or the comment mode: a broken Google connection also stops the hours.
        if (d.messenger && d.baseUrl) {
          try {
            await notifyGoogleBroken({ store: d.store, messenger: d.messenger, now: d.now, baseUrl: d.baseUrl, log: d.sync.log }, venue);
          } catch (e) {
            console.error(`[tick] google notice for venue ${venue.id} failed:`, e instanceof Error ? e.name : "error");
          }
        }
      }
    }
    // 10. Daily comment digests (venues in "digest" mode) at their local hour, once per local day. Global tick only: the
    //     per-venue tick before an owner's message leaves it to the cron.
    if (!d.venueId && d.comments && d.messenger) {
      try {
        const r = await runCommentDigests({ store: d.store, messenger: d.messenger, now: () => d.now, draft: d.comments.draft, log: d.sync.log }, { now: d.now, eligible: commentsAllowed });
        report.digests = r.sent;
      } catch (e) {
        console.error("[tick] comment digests failed:", e instanceof Error ? e.name : "error");
      }
    }
    if (!d.venueId) {
      try {
        await purgeOldComments(d.store, d.now);
      } catch (e) {
        console.error("[tick] comment purge failed:", e instanceof Error ? e.name : "error");
      }
    }
  }
  // 10b. Shopify stores (src/shopify/daily.ts), global tick only: the morning brief at each store's hour, and season packages.
  if (!d.venueId && d.sync && d.messenger) {
    try {
      const b = d.billing;
      const r = await runShopifyDaily({ sync: d.sync, messenger: d.messenger, allowed: b?.config.billingEnabled ? (venue) => entitlement(venue, "site", d.now, b.config).ok : undefined }, d.now);
      if (r.briefs.length > 0) report.shopify_briefs = r.briefs;
      if (r.seasons.length > 0) report.shopify_seasons = r.seasons;
    } catch (e) {
      console.error("[tick] shopify daily run failed:", e instanceof Error ? e.name : "error");
    }
  }
  // 11. Daily site backups (2026-12-10, src/backup/run.ts): global tick only, from the backup hour in each venue's zone, a batch per tick.
  if (!d.venueId && d.backups) {
    try {
      const r = await runDailyBackups(d.backups, d.now);
      if (r.backed_up.length) report.backed_up = r.backed_up;
      if (r.failed.length) report.backup_failed = r.failed;
    } catch (e) {
      console.error("[tick] backups failed:", e instanceof Error ? e.message : "error");
    }
  }
  // 12. Weekly post ideas (2026-12-17, src/social/post-ideas/run.ts): global tick only, Monday morning in each venue's zone,
  //     a few venues per tick. Each idea is a proposal; nothing is posted before the owner's ✅.
  if (!d.venueId && d.postIdeas && d.messenger) {
    try {
      const r = await runPostIdeas({ store: d.store, messenger: d.messenger, now: d.now, ideas: d.postIdeas.ideas, render: d.postIdeas.render, venues: d.postIdeas.venues, billing: d.billing?.config ?? null, log: d.sync?.log });
      if (r.sent.length) report.post_ideas = r.sent;
    } catch (e) {
      console.error("[tick] post ideas failed:", e instanceof Error ? e.name : "error");
    }
  }
  // 13. Campaigns (2026-12-22, src/campaigns/run.ts): global tick only, in the venue's daytime. The report of one that ended, and the
  //     proposal of the next date worth one, about three weeks ahead. One ✅ sets it all up; nothing happens before it.
  if (!d.venueId && d.campaigns && d.messenger) {
    const r = await runCampaigns({ store: d.store, messenger: d.messenger, now: d.now, ...d.campaigns, billing: d.billing?.config ?? null, log: d.sync?.log });
    if (r.proposed.length) report.campaigns_proposed = r.proposed;
    if (r.reported.length) report.campaigns_reported = r.reported;
  }
  return report;
}

/** Step 7: each Shopify row that failed for good, and each Google row that did, unless its destination is now `error` (the broken-connection notice covers it). */
async function notifyPushFailures(n: Parameters<typeof notifyGoogleHoursFailed>[0], failed: string[]): Promise<void> {
  for (const id of failed) {
    try {
      const sync = await n.store.getSync(id);
      if (sync.payload.kind === "shopify") await notifyShopifyFailed(n, sync);
      if (sync.payload.kind !== "google") continue;
      if ((await n.store.getDestination(sync.venue_id, "google"))?.status === "error") continue;
      await notifyGoogleHoursFailed(n, sync);
    } catch (e) {
      console.error(`[tick] push failure notice for sync ${id} failed:`, e instanceof Error ? e.name : "error");
    }
  }
}

/** The per-venue tick only re-sends held comments, whose drafts are stored: it never calls the model. */
const noDraftOnScopedTick: DraftFn = async () => {
  throw new Error("no drafting on a per-venue tick");
};

/**
 * Deletes draft venues created more than DRAFT_TTL_MS ago (cookie-only drafts nobody published), with their stored images.
 * Never touches a live venue. Runs only on the global tick (cron): a per-venue tick (webhook, ?key=) skips it entirely.
 * Returns the deleted ids.
 */
export async function cleanupDrafts(d: { store: Store; now: Date; venueId?: string }): Promise<string[]> {
  if (d.venueId) return [];
  const cutoff = d.now.getTime() - DRAFT_TTL_MS;
  const out: string[] = [];
  for (const v of await d.store.listVenues({ status: "draft" })) {
    if (v.status !== "draft") continue; // belt and braces: a store that ignores the filter must still never lose a live venue
    if (Date.parse(v.created_at) >= cutoff) continue;
    // Fresh read right before the delete: a draft published between the list and this point must survive (R10).
    let fresh;
    try {
      fresh = await d.store.getVenue(v.id);
    } catch {
      continue;
    }
    if (fresh.status !== "draft") continue;
    try {
      await d.store.deleteVenue(v.id, { withStorage: true });
      out.push(v.id);
    } catch (e) {
      console.error(`[tick] delete draft ${v.id} failed:`, e instanceof Error ? e.message : e);
    }
  }
  return out;
}

async function writeAutoSet(store: Store, t: ExpiredTimer, now: string): Promise<string> {
  const site = await store.getSite(t.item.venue_id);
  const ctx = { newId: () => crypto.randomUUID(), now };
  const change = t.kind === "sold_out"
    ? planChange(site, { op: "set_sold_out", item_id: t.item.id, until: null }, ctx)
    : planChange(site, { op: "remove_item", item_id: t.item.id }, ctx);
  // Kept like the dish names of every preview (src/domain/preview.ts): an undo of this set carries its summary into the chat. The
  // dashboard and the agent's tool results read them without the markers.
  const nameBg = keep(itemName(t.item, "bg"));
  const nameEn = keep(itemName(t.item, "en"));
  const cs = await store.createChangeSet({
    venue_id: t.item.venue_id,
    chat_ref: null,
    summary_bg: t.kind === "sold_out" ? `${nameBg} отново в наличност` : `Специалното „${nameBg}“ изтече`,
    summary_en: t.kind === "sold_out" ? `${nameEn} back in stock` : `Special “${nameEn}” expired`,
    preview_bg: t.kind === "sold_out" ? `• ${nameBg}: отново в наличност` : `• Премахва ${nameBg}`,
    preview_en: t.kind === "sold_out" ? `• ${nameEn}: back in stock` : `• Removes ${nameEn}`,
    source: "auto",
    status: "proposed",
    changes: [change],
  });
  await store.applyChangeSet(cs.id, now);
  return cs.id;
}
