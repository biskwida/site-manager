// src/campaigns/report.ts
// Two days after a campaign ends the owner hears how it went: a few numbers from Instagram against the venue's usual posts, and one
// question about sales. Numbers and answer stay on the campaign and shape the next one (src/campaigns/writer.ts pastLine).
import type { InstagramAccess } from "../agent/boost-tools";
import type { Messenger } from "../bot/messenger";
import { publishedIn, publishedTargets, PUBLISHED_TARGETS_MAX_ROWS } from "../destinations/social-common";
import { baseLang, tr } from "../domain/format";
import type { Lang, Venue } from "../domain/types";
import { recentPostStats, type PostStat } from "../social/insights-graph";
import { reachableOwners } from "../social/comments-propose";
import { addDays } from "../social/post-ideas/calendar";
import type { Store } from "../store/types";
import { localDate, localTime } from "../time";
import { dateRange } from "./package";
import type { Campaign, CampaignResult } from "./types";

/** Late reach still counts: the report waits this many days after the last day. */
export const REPORT_AFTER_DAYS = 2;
/** An owner who could not be reached by then gets no report; the numbers are kept all the same. */
const REPORT_GIVE_UP_DAYS = 14;
export const REPORT_FROM_HOUR = 10;
export const REPORT_UNTIL_HOUR = 20;
/** Fewer other posts than this are no "usual". */
const MIN_USUAL_POSTS = 3;
const STATS_DAYS = 60;
const DAY_MS = 86_400_000;

export type InsightsOf = (venueId: string) => Promise<InstagramAccess | null>;

export function reportDue(c: Pick<Campaign, "status" | "ends_on">, tz: string, now: Date): boolean {
  const hour = Number(localTime(now, tz).slice(0, 2));
  return c.status === "approved" && localDate(now, tz) >= addDays(c.ends_on, REPORT_AFTER_DAYS) && hour >= REPORT_FROM_HOUR && hour < REPORT_UNTIL_HOUR;
}

/** Instagram's numbers for the venue's recent feed posts; [] when there are none to be had. */
export async function instagramStats(insights: InsightsOf | null | undefined, venueId: string, now: Date): Promise<PostStat[]> {
  const access = insights ? await insights(venueId).catch(() => null) : null;
  return access ? recentPostStats(access.client, access.igUserId, new Date(now.getTime() - STATS_DAYS * DAY_MS).toISOString(), {}, access.log) : [];
}

const total = (posts: PostStat[], k: "reach" | "saved" | "shares"): number | null => {
  const known = posts.flatMap((p) => (p[k] === undefined ? [] : [p[k]]));
  return known.length ? known.reduce((a, b) => a + b, 0) : null;
};
const average = (posts: PostStat[]): number | null => {
  const known = posts.filter((p) => p.reach !== undefined);
  return known.length ? (total(known, "reach") as number) / known.length : null;
};

export function resultOf(published: number, mine: PostStat[], others: PostStat[]): CampaignResult {
  const usual = others.filter((p) => p.reach !== undefined).length >= MIN_USUAL_POSTS ? average(others) : null;
  const ours = average(mine);
  return {
    published, reach: total(mine, "reach"), saved: total(mine, "saved"), shares: total(mine, "shares"),
    reach_vs_usual_pct: usual && ours !== null ? Math.round((ours / usual - 1) * 100) : null,
    sales: null, note: null,
  };
}

export function reportText(c: Campaign, r: CampaignResult, lang: Lang): string {
  const lines = [tr(lang, `📊 Кампанията „${c.title_bg}“ приключи (${dateRange(c.starts_on, c.ends_on, lang)}).`, `📊 The campaign “${c.title_en}” is over (${dateRange(c.starts_on, c.ends_on, lang)}).`)];
  if (r.reach !== null) {
    const pct = r.reach_vs_usual_pct;
    const vs = pct === null ? "" : pct === 0 ? tr(lang, " (колкото обикновено)", " (the same as usual)") : pct > 0 ? tr(lang, ` (с ${pct}% повече на публикация от обичайното)`, ` (${pct}% more per post than usual)`) : tr(lang, ` (с ${-pct}% по-малко на публикация от обичайното)`, ` (${-pct}% less per post than usual)`);
    lines.push(`• ${tr(lang, "Обхват в Instagram", "Instagram reach")}: ${r.reach}${vs}`);
    if (r.saved !== null) lines.push(`• ${tr(lang, "Запазвания", "Saves")}: ${r.saved}`);
    if (r.shares !== null) lines.push(`• ${tr(lang, "Споделяния", "Shares")}: ${r.shares}`);
  } else if (r.published > 0) {
    lines.push(tr(lang, `Публикувани: ${r.published}. Още нямам числа от Instagram за тях.`, `Published: ${r.published}. I have no Instagram numbers for them yet.`));
  }
  if (c.plan?.offer) lines.push("", tr(lang, `Колко „${c.plan.offer.name_bg}“ продадохте, приблизително? Отговорете с 0–10, 10–30 или 30+. Ще го помня за следващата кампания.`, `Roughly how many “${c.plan.offer.name_en}” did you sell? Answer 0–10, 10–30 or 30+. I will remember it for the next campaign.`));
  return lines.join("\n");
}

/** Sends the report of a campaign that is due (reportDue); true when it was sent. */
export async function reportCampaign(d: { store: Store; messenger: Messenger; now: Date; insights?: InsightsOf | null }, venue: Venue, c: Campaign): Promise<boolean> {
  const owner = (await reachableOwners(d.store, venue.id, d.now)).reachable[0];
  if (!owner && localDate(d.now, venue.tz) < addDays(c.ends_on, REPORT_GIVE_UP_DAYS)) return false; // a Meta channel outside its window: tried again
  if (!(await d.store.claimCampaign(c.id, "approved", "reported"))) return false;
  const setIds = new Set((c.plan?.posts ?? []).flatMap((p) => (p.set_id ? [p.set_id] : [])));
  const since = new Date(d.now.getTime() - STATS_DAYS * DAY_MS).toISOString();
  // What Meta confirmed, not what was applied here: a post that could not be published is not counted.
  const done = setIds.size ? await d.store.listSyncs({ venueId: venue.id, status: ["done"], createdSince: since, order: "desc", limit: PUBLISHED_TARGETS_MAX_ROWS }) : [];
  const published = new Set(done.filter((s) => setIds.has(s.change_set_id) && publishedIn([s.result]).length > 0).map((s) => s.change_set_id)).size;
  const stats = published > 0 ? await instagramStats(d.insights, venue.id, d.now) : [];
  const ids = stats.length ? new Set((await publishedTargets(d.store, venue.id, since)).filter((t) => t.network === "instagram" && setIds.has(t.change_set_id)).map((t) => t.post_ref)) : new Set<string>();
  const result = resultOf(published, stats.filter((p) => ids.has(p.id)), stats.filter((p) => !ids.has(p.id)));
  await d.store.updateCampaign(c.id, { result });
  if (!owner) return false;
  return (await d.messenger.send(owner.chat_ref, reportText(c, result, baseLang(owner.lang)), { proactive: true })) !== null;
}
