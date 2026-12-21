// src/billing/preview-reminders.ts
// Server-only. The end of a PREVIEW site (src/billing/preview.ts), run from the tick (src/tick.ts) whether billing is on or off: the owner
// is told in the chat three days before the preview is taken down, again the day before, and once more when it is. Each goes out once
// ("soon" and "ended": venues.preview_reminder_sent; the day before: a one-time claim in the rate-limit table, so no new column).
// Nothing here hides a page or deletes anything: the page reads the preview's age itself.
import { copy, dayMonthLabel } from "../bot/copy";
import { goLiveLine } from "../bot/limit";
import type { Messenger } from "../bot/messenger";
import { baseLang } from "../domain/format";
import type { Lang, TrialReminder, Venue } from "../domain/types";
import type { Store } from "../store/types";
import { localDate } from "../time";
import { isPreview, PREVIEW_DAYS, PREVIEW_LAST_DAYS, PREVIEW_SOON_DAYS, previewDaysLeft, previewEndsAt, previewOver } from "./preview";

const DAY = 86_400_000;
/** "soon" and "ended" are marked on the venue; "tomorrow" is the reminder of the day before. */
export type PreviewReminder = TrialReminder | "tomorrow";

export interface PreviewReminderDeps {
  store: Store;
  messenger: Messenger | null;
  /** Only this venue (the per-webhook tick). */
  venueId?: string;
}

/**
 * Which reminder is due for this venue now; null = none. "tomorrow" stays due for the whole last day: the one-time claim in
 * sendPreviewReminders is what makes it go out once.
 */
export function duePreviewReminder(v: Pick<Venue, "status" | "preview_since" | "preview_reminder_sent">, now: Date): PreviewReminder | null {
  if (v.status !== "live" || !isPreview(v) || v.preview_reminder_sent === "ended") return null;
  if (previewOver(v, now)) return "ended";
  const left = previewDaysLeft(v, now) ?? Infinity;
  if (left <= PREVIEW_LAST_DAYS) return "tomorrow";
  if (v.preview_reminder_sent !== null) return null;
  return left <= PREVIEW_SOON_DAYS ? "soon" : null;
}

function line(store: Store, v: Venue, kind: PreviewReminder, lang: Lang, now: Date): string {
  const how = goLiveLine(store.billingConfig, v.slug, lang);
  if (kind === "ended") return copy(lang).previewEnded(how);
  const end = localDate(new Date(previewEndsAt(v) as string), v.tz);
  if (kind === "tomorrow") return copy(lang).previewEndsTomorrow(end === localDate(now, v.tz), dayMonthLabel(end, lang), how);
  return copy(lang).previewEndsSoon(previewDaysLeft(v, now) ?? 0, dayMonthLabel(end, lang), how);
}

/** Claims a reminder so it goes out once. The day before has no marker on the venue: one allowed call per preview in the rate-limit table. */
async function claim(store: Store, v: Venue, kind: PreviewReminder, now: Date): Promise<boolean> {
  if (kind !== "tomorrow") return store.claimPreviewReminder(v.id, kind);
  return store.bumpRateLimit(`preview:tomorrow:${v.id}:${v.preview_since}`, (PREVIEW_DAYS + 7) * DAY, 1, now.toISOString());
}

/**
 * Sends the reminders that are due: "soon" PREVIEW_SOON_DAYS before the end, "tomorrow" the day before, "ended" when the preview is
 * over. They go to the owner
 * members in their chat language. A venue with no owner in a chat (or a tick without a messenger) is skipped without being marked, so
 * a later tick tries again. The claim comes before the send: at most once, even when a send fails or two ticks overlap. Returns how
 * many reminders this call claimed.
 */
export async function sendPreviewReminders(d: PreviewReminderDeps, now: Date): Promise<number> {
  if (!d.messenger) return 0;
  let sent = 0;
  const venues = d.venueId ? [await d.store.getVenue(d.venueId)] : await d.store.listVenues({ status: "live" });
  for (const v of venues) {
    try {
      const kind = duePreviewReminder(v, now);
      if (!kind) continue;
      const owners = (await d.store.listMembers(v.id)).filter((m) => m.role === "owner");
      if (owners.length === 0) continue;
      if (!(await claim(d.store, v, kind, now))) continue;
      sent++;
      let failed = 0;
      for (const m of owners) {
        try {
          await d.messenger.send(m.chat_ref, line(d.store, v, kind, baseLang(m.lang), now), { proactive: true });
        } catch {
          failed++;
        }
      }
      const note = `[tick] preview reminder "${kind}" for venue ${v.id}: chats ${owners.length - failed} sent, ${failed} failed`;
      if (failed > 0) console.error(note);
      else console.log(note);
    } catch (e) {
      console.error(`[tick] preview reminder for ${v.id} failed:`, e instanceof Error ? e.message : e);
    }
  }
  return sent;
}
