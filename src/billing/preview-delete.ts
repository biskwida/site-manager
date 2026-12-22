// src/billing/preview-delete.ts
// Server-only. The end of an UNPAID preview's data (Tanya's decision, 2026-12-21): a preview site that ended and was never paid for or
// put live is not kept forever. PREVIEW_DELETE_DAYS (90) after the preview ended the venue is deleted for good, with its photo files
// and its backups (src/ops/delete-venue.ts), and the owner is warned in the chat PREVIEW_DELETE_WARN_DAYS (7) before.
//
// Deleting is the one thing here that cannot be undone, so every rule leans towards keeping:
//   - Only a live venue whose preview has ended, with no Stripe subscription. A draft, a normal site and a running preview are never touched.
//   - Only an ABANDONED venue. A venue is in use when a social account, Google or WordPress is connected to it, or when its people
//     wrote to Claudia or got a change proposed in the last PREVIEW_QUIET_DAYS (30). A venue in use is not warned and not deleted, and
//     a warning it already got is withdrawn: when it falls quiet again it is warned again first.
//   - Never without a warning that REACHED an owner's chat and is at least PREVIEW_DELETE_WARN_DAYS old. venues.preview_delete_warned_at
//     is written only after a chat took the message. An owner nobody can reach (the bot is blocked, or a Messenger / WhatsApp /
//     Instagram chat outside Meta's 24-hour window) is never deleted here: the operator is told, and decides (`npm run site:delete`).
//   - A venue due a warning is looked at, and written to, at most once in WARN_EVERY_DAYS (7): one atomic claim in rate_limits, so two
//     ticks never both warn. Before anything is sent the column is written once (cleared): where it cannot be written (the migration
//     is not applied yet) nothing is sent at all.
//   - At most MAX_DELETES_PER_TICK venues a tick, and only from the global tick (never inside a chat's own tick).
//   - PREVIEW_AUTO_DELETE=false (config.previewAutoDelete) turns all of it off.
// Paying or going live ends the preview (endPreview): such a venue is no longer seen here. A warning counts only for the preview it
// was made in, so a venue that becomes a preview again later starts with none (previewDeleteWarning).
import { copy, dayMonthLabel } from "../bot/copy";
import { goLiveLine } from "../bot/limit";
import type { Messenger } from "../bot/messenger";
import { baseLang, keep } from "../domain/format";
import type { Member, Venue } from "../domain/types";
import { deleteVenueFully, type DeleteVenueDeps } from "../ops/delete-venue";
import type { NotifyOps } from "../ops/notify";
import type { Store } from "../store/types";
import { localDate } from "../time";
import { isPreview, PREVIEW_DELETE_DAYS, PREVIEW_DELETE_WARN_DAYS, previewDeleteDueAt, previewOver } from "./preview";

const DAY = 86_400_000;
/** A venue whose people wrote to Claudia, or got a change proposed, within this many days is in use. */
export const PREVIEW_QUIET_DAYS = 30;
/** A venue due a warning is looked at (and its owner written to) at most once in this many days. Under 24 days: rate_limits counts its window in 32-bit milliseconds. */
export const WARN_EVERY_DAYS = 7;
export const MAX_DELETES_PER_TICK = 3;

export interface PreviewDeleteDeps extends DeleteVenueDeps {
  store: Store;
  messenger: Messenger | null;
  /** Tells the operator of every warning and every deletion (src/ops/notify.ts); absent = the log only. */
  notifyOps?: NotifyOps | null;
  log?: (line: string) => void;
}

export interface PreviewDeleteReport {
  /** Venue ids warned in this run. */
  warned: string[];
  /** Slugs deleted in this run. */
  deleted: string[];
}

type Stage = "none" | "warn" | "wait" | "delete";
type StageFields = Pick<Venue, "status" | "preview_since" | "preview_delete_warned_at" | "stripe_subscription_id">;

/** The first moment the warning may go out: PREVIEW_DELETE_WARN_DAYS before the deletion is due. */
function warnFrom(v: Pick<Venue, "preview_since">): number {
  return Date.parse(previewDeleteDueAt(v) as string) - PREVIEW_DELETE_WARN_DAYS * DAY;
}

/**
 * The warning that stands for THIS preview, as a time; null when there is none. A warning made before this preview's own warning
 * time belongs to an earlier preview of the same venue (it went live, or was made a preview again, in between) and does not count.
 */
export function previewDeleteWarning(v: Pick<Venue, "preview_since" | "preview_delete_warned_at">): number | null {
  if (v.preview_since === null || v.preview_delete_warned_at === null) return null;
  const at = Date.parse(v.preview_delete_warned_at);
  return at >= warnFrom(v) ? at : null;
}

/**
 * Where an ended preview stands by the clock and its warning alone (whether the venue is in use is asked separately):
 * "none" before the warning is due, "warn" when it is due and none stands, "wait" between the warning and the deletion, "delete" when
 * both the 90 days and the 7 days after the warning have passed.
 */
export function previewDeleteStage(v: StageFields, now: Date): Stage {
  if (v.status !== "live" || !isPreview(v) || !previewOver(v, now) || v.stripe_subscription_id !== null) return "none";
  if (now.getTime() < warnFrom(v)) return "none";
  const warned = previewDeleteWarning(v);
  if (warned === null) return "warn";
  return now.getTime() >= Date.parse(previewDeleteDueAt(v) as string) && now.getTime() >= warned + PREVIEW_DELETE_WARN_DAYS * DAY ? "delete" : "wait";
}

/** The day the venue will be deleted, as the warning says it: the later of the 90th day and 7 days from the warning. */
export function previewDeletionDay(v: Pick<Venue, "preview_since" | "tz">, warnedAt: Date): string {
  const due = Date.parse(previewDeleteDueAt(v) as string);
  return localDate(new Date(Math.max(due, warnedAt.getTime() + PREVIEW_DELETE_WARN_DAYS * DAY)), v.tz);
}

/** Why the venue counts as in use, or null when it is abandoned. Any doubt (a failed read) counts as in use. */
export async function previewInUse(store: Pick<Store, "listDestinations" | "listChangeSets">, venue: Pick<Venue, "id">, members: Pick<Member, "last_seen_at">[], now: Date): Promise<string | null> {
  try {
    const since = now.getTime() - PREVIEW_QUIET_DAYS * DAY;
    // Every message of a member is recorded on the member (handleInbound), commands and photos too.
    if (members.some((m) => m.last_seen_at !== null && Date.parse(m.last_seen_at) >= since)) return "its people wrote lately";
    if ((await store.listDestinations(venue.id)).some((x) => x.status !== "disconnected")) return "an account is connected";
    const [latest] = await store.listChangeSets(venue.id, { limit: 1 });
    if (latest && Date.parse(latest.created_at) >= since) return "a change was proposed lately";
    return null;
  } catch (e) {
    return `could not be checked (${e instanceof Error ? e.message : String(e)})`;
  }
}

/** Writes to every owner chat; a chat counts as reached only when the channel took the message (send returns null when it did not). */
async function tell(d: PreviewDeleteDeps, owners: Member[], text: (m: Member) => string): Promise<{ sent: number; failed: number }> {
  let sent = 0;
  let failed = 0;
  for (const m of owners) {
    let ref: string | null = null;
    try {
      ref = d.messenger ? await d.messenger.send(m.chat_ref, text(m), { proactive: true }) : null;
    } catch {
      ref = null;
    }
    if (ref === null) failed++;
    else sent++;
  }
  return { sent, failed };
}

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Warns and deletes what is due. Never throws: one venue's failure is logged, the operator is told (once a day), and the next venue goes on. */
export async function runPreviewDeletion(d: PreviewDeleteDeps, now: Date): Promise<PreviewDeleteReport> {
  const log = d.log ?? console.log;
  const nowIso = now.toISOString();
  const note = (subject: string, lines: string[]) => d.notifyOps?.({ subject, lines }).catch(() => undefined);
  const report: PreviewDeleteReport = { warned: [], deleted: [] };
  let venues: Venue[];
  try {
    venues = await d.store.listVenues({ status: "live" });
  } catch (e) {
    console.error("[preview] deletion: could not list venues:", errText(e));
    return report;
  }
  for (const listed of venues) {
    try {
      const first = previewDeleteStage(listed, now);
      if (first === "none" || first === "wait") continue;
      // The claim for a warning: one look a week, so two ticks never both write to the owner, and a venue that is in use or cannot
      // be reached is not read again every five minutes.
      if (first === "warn" && !(await d.store.bumpRateLimit(`preview:delete-warn:${listed.id}`, WARN_EVERY_DAYS * DAY, 1, nowIso))) continue;
      // Read again: the list may be minutes old, and the owner may have paid, gone live or been warned since.
      const v = await d.store.getVenue(listed.id);
      if (previewDeleteStage(v, now) !== first) continue;
      const members = await d.store.listMembers(v.id);
      const owners = members.filter((m) => m.role === "owner");
      const inUse = await previewInUse(d.store, v, members, now);
      if (inUse) {
        if (v.preview_delete_warned_at !== null) {
          await d.store.updateVenue(v.id, { preview_delete_warned_at: null });
          if (previewDeleteWarning(v) !== null) log(`[preview] ${v.slug}: deletion warning withdrawn, the venue is in use (${inUse})`);
        }
        continue;
      }
      const how = (m: Member) => goLiveLine(d.store.billingConfig, v.slug, baseLang(m.lang));
      if (first === "warn") {
        // Clears a warning left from an earlier preview, and proves the column can be written BEFORE anything is sent: where it
        // cannot (the migration is not applied), this throws and the owner is not written to week after week.
        await d.store.updateVenue(v.id, { preview_delete_warned_at: null });
        const day = previewDeletionDay(v, now);
        const r = await tell(d, owners, (m) => copy(baseLang(m.lang)).previewDeleteSoon(keep(v.name), dayMonthLabel(day, baseLang(m.lang)), how(m)));
        if (r.sent === 0) {
          log(`[preview] ${v.slug}: deletion warning reached nobody (${owners.length} owner chats), the venue is kept`);
          await note(`Preview kept, owner not reached: ${v.name}`, [`${v.slug}: the preview ended ${PREVIEW_DELETE_DAYS - PREVIEW_DELETE_WARN_DAYS} or more days ago and nobody paid or used it, but the warning reached none of its ${owners.length} owner chats.`, `It is NOT deleted. I will try again in ${WARN_EVERY_DAYS} days.`, `To delete it by hand: npm run site:delete -- --slug ${v.slug}`]);
          continue;
        }
        // Recorded only now that a chat took it: no record, no deletion.
        await d.store.updateVenue(v.id, { preview_delete_warned_at: nowIso });
        report.warned.push(v.id);
        log(`[preview] ${v.slug}: deletion warning for ${day}: chats ${r.sent} sent, ${r.failed} failed`);
        await note(`Preview will be deleted: ${v.name}`, [`${v.slug}: the preview ended and nobody paid or used it. It will be deleted on ${day}.`, `Owner chats warned: ${r.sent} of ${owners.length}.`, `To keep it: npm run venue:set -- --slug ${v.slug} --preview off`]);
        continue;
      }
      if (report.deleted.length >= MAX_DELETES_PER_TICK) {
        log(`[preview] ${v.slug}: deletion is due, left for the next tick (${MAX_DELETES_PER_TICK} a tick)`);
        continue;
      }
      const warnedOn = localDate(new Date(previewDeleteWarning(v) as number), v.tz);
      const r = await deleteVenueFully(d, v);
      report.deleted.push(v.slug);
      log(`[preview] ${v.slug} (${v.id}) deleted: the preview ended and stayed unpaid and unused; backups ${r.backups}, backup photos ${r.backup_photos}`);
      // The goodbye goes after the deletion, so a deletion that fails and is tried again never says it twice. Best-effort.
      await tell(d, owners, (m) => copy(baseLang(m.lang)).previewDeleted(keep(v.name)));
      await note(`Preview deleted: ${v.name}`, [`${v.slug}: deleted with its photos and ${r.backups} backups. Its owner was warned on ${warnedOn}.`]);
    } catch (e) {
      console.error(`[preview] deletion for ${listed.slug} (${listed.id}) failed:`, errText(e));
      const first = await d.store.bumpRateLimit(`preview:delete-failed:${listed.id}`, DAY, 1, nowIso).catch(() => false);
      if (first) await note(`Preview deletion failed: ${listed.name}`, [`${listed.slug}: ${errText(e)}`, "The venue is kept as it is. It is tried again by itself: a deletion at the next tick, a warning in a week."]);
    }
  }
  return report;
}
