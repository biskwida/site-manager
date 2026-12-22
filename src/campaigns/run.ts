// src/campaigns/run.ts
// The tick's part of campaigns: proposes the next date worth one (src/campaigns/occasions.ts) about three weeks ahead, and reports on
// campaigns that ended. Global tick only, in the venue's daytime. Nothing goes on the site or out as a post before the owner's ✅.
// A date is brought up once: the row (venue, occasion, year) is written before the model call, so two ticks never propose it twice; when
// the writing or sending fails, the row says "failed" and the next day tries again. Logs ids and counts, never text.
import { socialConnections } from "../agent/social-tools";
import { entitlement, type BillingConfig } from "../billing/entitlements";
import { isPreview } from "../billing/preview";
import { baseLang, tr } from "../domain/format";
import type { Lang, Venue } from "../domain/types";
import { reachableOwners } from "../social/comments-propose";
import type { Store } from "../store/types";
import { localDate, localTime } from "../time";
import { occasionToPropose, PROPOSAL_GAP_DAYS, type Occurrence } from "./occasions";
import { canPost, type CampaignParts } from "./package";
import { sendCampaign, type ProposeCampaignDeps } from "./propose";
import { instagramStats, reportCampaign, reportDue, type InsightsOf } from "./report";
import type { Campaign } from "./types";
import { pastLine, type CampaignWriter } from "./writer";

/** Local hours in which a campaign may be proposed (after the morning rush, and clear of Monday's post ideas at 9). */
export const PROPOSE_FROM_HOUR = 11;
export const PROPOSE_UNTIL_HOUR = 18;
/** Venues that get a proposal per tick: each is one model call and a few pictures, and the tick has 60 s. */
export const PROPOSALS_PER_TICK = 1;
/** A row still "drafting" after this belongs to a tick that died. */
const DRAFTING_STALE_MS = 3_600_000;
const RETRY_AFTER_MS = 20 * 3_600_000;
const DAY_MS = 86_400_000;
const BEST_POSTS = 3;
const PAST_CAMPAIGNS = 4;

export interface CampaignRunDeps extends ProposeCampaignDeps {
  write: CampaignWriter;
  /** Instagram's numbers (instagramAccess); absent = campaigns are written and reported without them. */
  insights?: InsightsOf | null;
  billing?: Pick<BillingConfig, "billingEnabled" | "trialRequiresCard"> | null;
  /** Slugs of a trial (PROACTIVE_VENUES): only these venues get proposals, a preview site included; "all" or absent = every live venue but previews. */
  venues?: "all" | string[];
  log?: (s: string) => void;
}

/**
 * What a campaign can do for this venue. Campaigns are part of every plan: the site part needs the plan's website changes, the posts
 * its social posting. (To sell them as an add-on, this is the one place to check it.)
 */
export async function campaignParts(store: Store, venue: Venue, now: Date, billing?: CampaignRunDeps["billing"]): Promise<CampaignParts> {
  const allowed = (f: "site" | "social") => !billing?.billingEnabled || entitlement(venue, f, now, billing).ok;
  const social = allowed("social") ? await socialConnections(store, venue.id) : { facebook: false, instagram: false };
  return { site: venue.site_mode !== "none" && allowed("site"), facebook: social.facebook, instagram: social.instagram };
}

export function introLine(o: Pick<Occurrence, "occasion" | "starts_on">, pitch: string, today: string, lang: Lang): string {
  const days = Math.round((Date.parse(o.starts_on) - Date.parse(today)) / DAY_MS);
  return tr(
    lang,
    `🎯 До ${o.occasion.bg} остават ${days} дни. Подготвих ви кампания.\n${pitch}\n\n✅ пуска всичко наведнъж, ✏️ променя, каквото кажете, ❌ я пропуска.\nНе искате такива предложения? Напишете „без кампании“.`,
    `🎯 ${o.occasion.en} is ${days} days away. I prepared a campaign for you.\n${pitch}\n\n✅ sets it all up at once, ✏️ changes what you say, ❌ skips it.\nDon't want these? Write "no campaigns".`,
  );
}

const inHours = (now: Date, tz: string, from: number, until: number) => {
  const h = Number(localTime(now, tz).slice(0, 2));
  return h >= from && h < until;
};

/** The row to write this date's campaign on, or null: another tick has it, or it failed less than a day ago. */
async function claimRow(d: CampaignRunDeps, venue: Venue, o: Occurrence, existing: Campaign | undefined): Promise<Campaign | null> {
  if (!existing) return d.store.createCampaign({ venue_id: venue.id, occasion: o.occasion.key, year: o.year, status: "drafting", title_bg: o.occasion.bg, title_en: o.occasion.en, starts_on: o.starts_on, ends_on: o.ends_on });
  if (d.now.getTime() - Date.parse(existing.updated_at) < RETRY_AFTER_MS) return null;
  return (await d.store.claimCampaign(existing.id, "failed", "drafting")) ? { ...existing, status: "drafting" } : null;
}

/** Proposes the venue's next campaign when one is due; true when a proposal went out, null when there was nothing to do. */
async function proposeFor(d: CampaignRunDeps, venue: Venue): Promise<boolean | null> {
  const today = localDate(d.now, venue.tz);
  if (!occasionToPropose(venue, today, () => false)) return null; // no date near: no query
  const all = await d.store.listCampaigns({ venueId: venue.id, limit: 100 });
  if (all.some((c) => c.status !== "failed" && d.now.getTime() - Date.parse(c.created_at) < PROPOSAL_GAP_DAYS * DAY_MS)) return null;
  const rowOf = (o: Occurrence) => all.find((c) => c.occasion === o.occasion.key && c.year === o.year);
  const occurrence = occasionToPropose(venue, today, (o) => (rowOf(o)?.status ?? "failed") !== "failed");
  if (!occurrence) return null;
  // The owner's own campaign already covers those days.
  if (all.some((c) => (c.status === "approved" || c.status === "proposed") && c.starts_on <= occurrence.ends_on && c.ends_on >= occurrence.starts_on)) return null;
  // An online shop sells no dishes: it gets its own kind of campaign (discount, shop banner), not this one.
  if ((await d.store.getDestination(venue.id, "shopify"))?.status === "connected") return null;
  const parts = await campaignParts(d.store, venue, d.now, d.billing);
  if (!parts.site && !canPost(parts)) return null;
  const owner = (await reachableOwners(d.store, venue.id, d.now)).reachable[0];
  if (!owner) return null; // a Meta channel outside its window: tried again while the date's window is open
  const row = await claimRow(d, venue, occurrence, rowOf(occurrence));
  if (!row) return null;
  try {
    const lang = baseLang(owner.lang);
    const site = await d.store.getSite(venue.id);
    const stats = parts.instagram ? await instagramStats(d.insights, venue.id, d.now) : [];
    const bestPosts = stats.flatMap((p) => (p.reach && p.caption ? [{ caption: p.caption, reach: p.reach }] : [])).sort((a, b) => b.reach - a.reach).slice(0, BEST_POSTS);
    const past = all.filter((c) => c.status === "reported").slice(0, PAST_CAMPAIGNS).map(pastLine);
    const written = await d.write({ site, occurrence, now: d.now, parts, ownerLang: lang, bestPosts, past });
    if (written && (await sendCampaign(d, { campaign: row, site, content: written, parts, chatRef: owner.chat_ref, lang, intro: introLine(occurrence, written.pitch, today, lang) }))) return true;
  } catch (e) {
    d.log?.(`[campaigns] venue ${venue.id} failed: ${e instanceof Error ? e.name : "error"}`);
  }
  await d.store.claimCampaign(row.id, "drafting", "failed");
  return false;
}

/** Reports what ended and proposes what comes; never throws. Returns the venue ids. */
export async function runCampaigns(d: CampaignRunDeps): Promise<{ proposed: string[]; reported: string[] }> {
  const log = d.log ?? ((s: string) => console.log(s));
  const out = { proposed: [] as string[], reported: [] as string[] };
  try {
    const venues = new Map((await d.store.listVenues({ status: "live" })).map((v) => [v.id, v]));
    for (const c of await d.store.listCampaigns({ status: ["approved", "drafting"], limit: 500 })) {
      try {
        const venue = venues.get(c.venue_id);
        if (c.status === "drafting") {
          if (d.now.getTime() - Date.parse(c.updated_at) > DRAFTING_STALE_MS) await d.store.claimCampaign(c.id, "drafting", "failed");
        } else if (venue && reportDue(c, venue.tz, d.now) && (await reportCampaign(d, venue, c))) out.reported.push(venue.id);
      } catch (e) {
        log(`[campaigns] campaign ${c.id} failed: ${e instanceof Error ? e.name : "error"}`);
      }
    }
    let handled = 0;
    for (const venue of venues.values()) {
      if (handled >= PROPOSALS_PER_TICK) break;
      if (Array.isArray(d.venues) ? !d.venues.includes(venue.slug) : isPreview(venue)) continue;
      if (venue.campaigns === false || !inHours(d.now, venue.tz, PROPOSE_FROM_HOUR, PROPOSE_UNTIL_HOUR)) continue;
      try {
        const r = await proposeFor({ ...d, log }, venue);
        if (r === null) continue;
        handled++;
        if (r) out.proposed.push(venue.id);
      } catch (e) {
        log(`[campaigns] venue ${venue.id} failed: ${e instanceof Error ? e.name : "error"}`);
      }
    }
  } catch (e) {
    log(`[campaigns] run failed: ${e instanceof Error ? e.name : "error"}`);
  }
  if (out.proposed.length || out.reported.length) log(`[campaigns] proposed ${out.proposed.length}, reported ${out.reported.length}`);
  return out;
}
