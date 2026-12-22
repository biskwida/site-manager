// src/social/post-ideas/run.ts
// The weekly post ideas (2026-12-17): on Monday from POST_IDEAS_HOUR in the venue's zone, a venue with Instagram or Facebook
// connected gets 2–3 ready posts that are not about selling a dish (the Bulgarian calendar, a tip, something light, a question).
// Each is a normal social_post proposal with source "idea": the picture (src/visual/card.tsx) and the caption above ✅ / ✏️ / ❌.
// ✅ publishes it (or schedules it for its day, for a name day or holiday), ✏️ lets the owner say what to change, ❌ skips it.
// Nothing is ever posted without the owner's tap. Idea sets wait 24 h, never block the owner's own proposals, and do not use
// up the monthly change limit (they are Claudia's suggestions). Runs from the global tick only, a few venues per tick.
// "Once a week" is the local ISO week (Monday's date in the venue's zone). A venue whose owner cannot be reached yet (a Meta
// channel outside its 24-hour window) is retried until Wednesday; then the week is skipped. Logs ids and counts, never text.
import { baseLang, tr } from "../../domain/format";
import { renderPreview } from "../../domain/preview";
import { previewPictures } from "../../domain/social-preview";
import { storyBackground } from "../../domain/color";
import type { Change, Lang, Member, SocialPostRow, SocialTarget, Venue, Weekday } from "../../domain/types";
import { entitlement, type BillingConfig } from "../../billing/entitlements";
import type { Messenger } from "../../bot/messenger";
import { proposalText } from "../../agent/tools";
import { socialConnections } from "../../agent/social-tools";
import type { Store } from "../../store/types";
import { localDate, localTime, localWeekday, zonedToIso } from "../../time";
import type { CardProps } from "../../visual/card";
import { colours } from "../../visual/palette";
import { reachableOwners } from "../comments-propose";
import { addDays, upcomingEvents } from "./calendar";
import { ideasContextOf, type IdeasFn, type PostIdea } from "./ideas";

/** The local hour on Monday from which the week's ideas go out. */
export const POST_IDEAS_HOUR = 9;
/** A calendar idea is published at this local time on its day. */
export const PUBLISH_TIME = "09:00";
/** Venues handled per tick (each is one model call and a few pictures; the tick has 60 s). */
export const POST_IDEAS_PER_TICK = 2;
/** The days a week's ideas may still go out when the owner could not be reached on Monday. */
const SEND_DAYS: readonly Weekday[] = ["mon", "tue", "wed"];
const RECENT_SETS = 50;

export interface PostIdeasDeps {
  store: Store;
  messenger: Messenger;
  now: Date;
  ideas: IdeasFn;
  /** The card as a JPEG (renderCardJpeg; a fake in tests). */
  render: (props: CardProps) => Promise<Uint8Array>;
  /** Billing on: only venues whose plan includes social posting (and are not paused) get ideas. */
  billing?: Pick<BillingConfig, "billingEnabled" | "trialRequiresCard"> | null;
  /** Slugs of a trial (PROACTIVE_VENUES): only these venues get ideas; "all" or absent = every live venue. */
  venues?: "all" | string[];
  log?: (s: string) => void;
}

/** Monday's local date of the week `date` (YYYY-MM-DD) is in. */
export function weekStart(date: string, weekday: Weekday): string {
  const i = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"].indexOf(weekday);
  return addDays(date, -i);
}

/** Whether the venue's ideas for this week are due now: switched on, Monday from the hour (until Wednesday), not sent this week. */
export function ideasDue(venue: Pick<Venue, "post_ideas" | "last_post_ideas_at" | "tz">, now: Date): boolean {
  if (venue.post_ideas === false) return false;
  const day = localWeekday(now, venue.tz);
  if (!SEND_DAYS.includes(day)) return false;
  if (day === "mon" && Number(localTime(now, venue.tz).slice(0, 2)) < POST_IDEAS_HOUR) return false;
  const monday = weekStart(localDate(now, venue.tz), day);
  if (!venue.last_post_ideas_at) return true;
  const last = new Date(venue.last_post_ideas_at);
  return weekStart(localDate(last, venue.tz), localWeekday(last, venue.tz)) < monday;
}

export function introLine(n: number, lang: Lang): string {
  return tr(
    lang,
    `💡 Идеи за публикации за тази седмица: ${n}. Всяка е готова — ✅ я публикува, ✏️ я променя, ❌ я пропуска. С ваша снимка става още по-добре: изпратете я и кажете за коя идея е.\nНе искате такива идеи? Напишете „спри идеите за публикации“.`,
    `💡 Post ideas for this week: ${n}. Each one is ready: ✅ posts it, ✏️ changes it, ❌ skips it. With your own photo it gets even better: send it and say which idea it is for.\nDon't want these ideas? Write "stop post ideas".`,
  );
}

export function targetsFor(format: PostIdea["format"], social: { facebook: boolean; instagram: boolean }): SocialTarget[] {
  const out: SocialTarget[] = [];
  if (social.facebook) out.push(format === "story" ? "facebook_story" : "facebook_post");
  if (social.instagram) out.push(format === "story" ? "instagram_story" : "instagram_post");
  return out;
}

/** Captions of the venue's recent posts (proposed, scheduled or published), newest first. */
async function recentCaptions(store: Store, venueId: string): Promise<string[]> {
  const sets = await store.listChangeSets(venueId, { status: ["applied", "scheduled", "proposed"], limit: RECENT_SETS });
  return sets
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .flatMap((cs) => cs.changes.filter((c) => c.op === "social_post" && c.after).map((c) => String(c.after?.caption ?? "")))
    .filter((c) => c.trim() !== "");
}

/** Sends one venue's ideas to `owner`; returns the change set ids. */
async function sendIdeas(d: PostIdeasDeps, venue: Venue, owner: Member, social: { facebook: boolean; instagram: boolean }, ideas: PostIdea[]): Promise<string[]> {
  const lang = baseLang(owner.lang);
  const site = await d.store.getSite(venue.id);
  const palette = colours(storyBackground(venue.theme));
  await d.messenger.send(owner.chat_ref, introLine(ideas.length, lang), { proactive: true });
  const ids: string[] = [];
  for (const idea of ideas) {
    const bytes = await d.render({ format: idea.format, venueName: venue.name, headline: idea.headline, kicker: idea.kicker, colours: palette });
    const m = await d.store.saveMedia(venue.id, bytes, "image/jpeg");
    const row: SocialPostRow = { media_id: m.id, image_url: m.public_url, caption: idea.caption, targets: targetsFor(idea.format, social) };
    if (idea.format === "story") row.story_image_url = m.public_url;
    const change: Change = { position: 0, op: "social_post", entity: "social_post", entity_id: m.id, before: null, after: row as unknown as Change["after"] };
    const at = idea.publish_on ? zonedToIso(idea.publish_on, PUBLISH_TIME, venue.tz) : null;
    const applyAt = at && Date.parse(at) > d.now.getTime() ? at : null;
    const cs = await d.store.createChangeSet({
      venue_id: venue.id, chat_ref: owner.chat_ref,
      summary_bg: `Идея за публикация: ${idea.headline}`, summary_en: `Post idea: ${idea.headline}`,
      preview_bg: renderPreview(site, [change], "bg", venue.tz), preview_en: renderPreview(site, [change], "en", venue.tz),
      source: "idea", status: "proposed", apply_at: applyAt, changes: [change],
    });
    for (const pic of previewPictures(row, lang)) await d.messenger.sendPhoto(owner.chat_ref, pic.url, pic.label);
    const preview = lang === "bg" ? cs.preview_bg : cs.preview_en;
    const ref = await d.messenger.sendProposal(owner.chat_ref, proposalText(preview, lang, applyAt, venue.tz, idea.photo_tip ? { extra: `💡 ${idea.photo_tip}` } : {}), cs.id, lang);
    if (ref !== null) await d.store.updateChangeSet(cs.id, { message_ref: ref });
    ids.push(cs.id);
  }
  return ids;
}

/** Sends the due weekly ideas, at most POST_IDEAS_PER_TICK venues. Never throws; returns the venue ids that got ideas. */
export async function runPostIdeas(d: PostIdeasDeps): Promise<{ sent: string[] }> {
  const log = d.log ?? ((s: string) => console.log(s));
  const out = { sent: [] as string[] };
  let venues: Venue[];
  try {
    venues = await d.store.listVenues({ status: "live" });
  } catch (e) {
    log(`[post-ideas] venue list failed: ${e instanceof Error ? e.name : "error"}`);
    return out;
  }
  let handled = 0;
  for (const venue of venues) {
    if (handled >= POST_IDEAS_PER_TICK) break;
    if (Array.isArray(d.venues) && !d.venues.includes(venue.slug)) continue;
    if (!ideasDue(venue, d.now)) continue;
    try {
      if (d.billing?.billingEnabled && !entitlement(venue, "social", d.now, d.billing).ok) continue;
      const social = await socialConnections(d.store, venue.id);
      if (!social.facebook && !social.instagram) continue;
      const owner = (await reachableOwners(d.store, venue.id, d.now)).reachable[0];
      if (!owner) continue; // a Meta channel outside its window: tried again until Wednesday
      handled++;
      // The week is marked before the model call: a failure below loses this week's ideas rather than sending them twice.
      await d.store.updateVenue(venue.id, { last_post_ideas_at: d.now.toISOString() });
      const today = localDate(d.now, venue.tz);
      const until = addDays(weekStart(today, localWeekday(d.now, venue.tz)), 6);
      const site = await d.store.getSite(venue.id);
      const ideas = await d.ideas(ideasContextOf(site, { today, until, events: upcomingEvents(today, 7).filter((e) => e.date <= until), recent: await recentCaptions(d.store, venue.id) }));
      if (!ideas) {
        log(`[post-ideas] venue ${venue.id}: no usable ideas this week`);
        continue;
      }
      const ids = await sendIdeas(d, venue, owner, social, ideas);
      out.sent.push(venue.id);
      log(`[post-ideas] venue ${venue.id}: ${ids.length} idea(s) sent`);
    } catch (e) {
      log(`[post-ideas] venue ${venue.id} failed: ${e instanceof Error ? e.name : "error"}`);
    }
  }
  return out;
}
