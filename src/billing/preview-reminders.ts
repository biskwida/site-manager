// src/billing/preview-reminders.ts
// Server-only. The end of a PREVIEW site (src/billing/preview.ts), run from the tick (src/tick.ts) whether billing is on or off: the owner
// is told in the chat a few days before the preview is taken down, and once more when it is. Each reminder goes out once
// (venues.preview_reminder_sent). Nothing here hides a page or deletes anything: the page reads the preview's age itself.
import { copy, dayMonthLabel } from "../bot/copy";
import { goLiveLine } from "../bot/limit";
import type { Messenger } from "../bot/messenger";
import { baseLang } from "../domain/format";
import type { Lang, TrialReminder, Venue } from "../domain/types";
import type { Store } from "../store/types";
import { localDate } from "../time";
import { isPreview, PREVIEW_SOON_DAYS, previewDaysLeft, previewEndsAt, previewOver } from "./preview";

export interface PreviewReminderDeps {
  store: Store;
  messenger: Messenger | null;
  /** Only this venue (the per-webhook tick). */
  venueId?: string;
}

/** Which reminder is due for this venue now; null = none. */
export function duePreviewReminder(v: Pick<Venue, "status" | "preview_since" | "preview_reminder_sent">, now: Date): TrialReminder | null {
  if (v.status !== "live" || !isPreview(v) || v.preview_reminder_sent === "ended") return null;
  if (previewOver(v, now)) return "ended";
  if (v.preview_reminder_sent !== null) return null;
  return (previewDaysLeft(v, now) ?? Infinity) <= PREVIEW_SOON_DAYS ? "soon" : null;
}

function line(store: Store, v: Venue, kind: TrialReminder, lang: Lang, now: Date): string {
  const how = goLiveLine(store.billingConfig, v.slug, lang);
  if (kind === "ended") return copy(lang).previewEnded(how);
  return copy(lang).previewEndsSoon(previewDaysLeft(v, now) ?? 0, dayMonthLabel(localDate(new Date(previewEndsAt(v) as string), v.tz), lang), how);
}

/**
 * Sends the reminders that are due: "soon" PREVIEW_SOON_DAYS before the end, "ended" when the preview is over. They go to the owner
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
      if (!(await d.store.claimPreviewReminder(v.id, kind))) continue;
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
