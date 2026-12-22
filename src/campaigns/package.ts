// src/campaigns/package.ts
// The content of a campaign as Claude writes it (the tick's writer and the propose_campaign tool use the same shape), checked in code:
// the dishes exist, the price adds up, the dates fit. Then the site changes and the preview made from it.
import { z } from "zod";
import { ALLERGENS, allergenName } from "../domain/allergens";
import { formatPrice, itemName, keep, quote, tr } from "../domain/format";
import { FORMAT } from "../domain/social-preview";
import type { ChangeOp, Item, Lang, SiteState } from "../domain/types";
import { addDays } from "../social/post-ideas/calendar";
import { formatDate, localDate, zonedToIso } from "../time";
import type { CampaignOffer, CampaignPlan, CampaignPost } from "./types";

export const POSTS_MAX = 3;
export const CAPTION_MAX = 500;
export const HEADLINE_MAX = 60;
export const KICKER_MAX = 40;
/** The site part goes live at this local time on the first day. */
export const START_TIME = "07:00";
export const POST_TIME = "10:00";
/** Posts may start this many days before the offer (a heads-up). */
const TEASER_DAYS = 3;
const MAX_LENGTH_DAYS = 31;
const MAX_AHEAD_DAYS = 180;
/** An offer Claude proposes on its own costs at least this share of its parts bought separately. */
export const MIN_PRICE_SHARE = 0.6;

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const line = (max: number) => z.string().trim().min(1).max(max);

export const OfferSchema = z.object({
  name_bg: line(80),
  name_en: line(80),
  desc_bg: z.string().trim().max(200).describe("What it includes, in Bulgarian; may be empty"),
  desc_en: z.string().trim().max(200),
  price_eur: z.number().positive().max(1000),
  items: z.array(z.object({ item_id: z.string().min(1), quantity: z.number().int().min(1).max(10) })).max(6).describe("The menu items it is made of (ids from get_menu); empty only for something that is not on the menu"),
  allergens: z.array(z.number().int().min(1).max(ALLERGENS.length)).max(ALLERGENS.length).default([]).describe("EU allergen codes of anything that is not a menu item; the menu items' own are added automatically"),
});

export const PostSchema = z.object({
  date: z.string().regex(DATE).describe("Local date, YYYY-MM-DD"),
  time: z.string().regex(TIME).default(POST_TIME).describe("Local time, HH:MM"),
  format: z.enum(["post", "story"]),
  headline: line(HEADLINE_MAX).describe("The big words on the picture"),
  kicker: z.string().trim().max(KICKER_MAX).nullable().default(null).describe("A small line above the headline, or null"),
  caption: line(CAPTION_MAX),
});

export interface CampaignContent {
  offer: CampaignOffer | null;
  banner: { bg: string; en: string } | null;
  posts: CampaignPost[];
}

/** Which parts a venue can use: the site (it has one and its plan covers it) and the networks to post on. */
export interface CampaignParts {
  site: boolean;
  facebook: boolean;
  instagram: boolean;
}
export const canPost = (p: CampaignParts) => p.facebook || p.instagram;

const cents = (n: number) => Math.round(n * 100);

/** What the offer's menu items cost bought separately; 0 when it has none. */
export function separatePrice(offer: Pick<CampaignOffer, "items">, site: SiteState): number {
  return offer.items.reduce((sum, x) => sum + cents(site.items.find((i) => i.id === x.item_id)?.price_eur ?? 0) * x.quantity, 0) / 100;
}

/** Every allergen of the offer: the ones declared plus those of its menu items. */
export function offerAllergens(offer: CampaignOffer, site: SiteState): number[] {
  const all = new Set(offer.allergens);
  for (const x of offer.items) for (const a of site.items.find((i) => i.id === x.item_id)?.allergens ?? []) all.add(a);
  return [...all].sort((a, b) => a - b);
}

/**
 * Checks dates and offer; throws an Error whose message tells the agent what to fix. `strict` is for a campaign nobody asked for:
 * its offer must be made of menu items, at a sensible price.
 */
export function checkCampaign(c: CampaignContent & { starts_on: string; ends_on: string }, o: { site: SiteState; now: Date; parts: CampaignParts; strict?: boolean }): void {
  const tz = o.site.venue.tz;
  const today = localDate(o.now, tz);
  if (!DATE.test(c.starts_on) || !DATE.test(c.ends_on) || addDays(c.starts_on, 0) !== c.starts_on || addDays(c.ends_on, 0) !== c.ends_on) throw new Error("starts_on and ends_on must be real dates, YYYY-MM-DD.");
  if (c.ends_on < c.starts_on) throw new Error("ends_on is before starts_on.");
  if (c.ends_on < today) throw new Error(`These dates are over; today is ${today}.`);
  if (c.starts_on > addDays(today, MAX_AHEAD_DAYS)) throw new Error(`A campaign can start at most ${MAX_AHEAD_DAYS} days from now.`);
  if (c.ends_on > addDays(c.starts_on, MAX_LENGTH_DAYS)) throw new Error(`A campaign lasts at most ${MAX_LENGTH_DAYS} days.`);
  if (c.offer) {
    for (const x of c.offer.items) {
      const item = o.site.items.find((i) => i.id === x.item_id);
      if (!item || !item.active || item.is_special) throw new Error(`item_id "${x.item_id}" is not a regular menu item; use an id from get_menu.`);
    }
    const sum = separatePrice(c.offer, o.site);
    if (c.offer.items.length > 0 && cents(c.offer.price_eur) > cents(sum)) throw new Error(`The offer costs ${c.offer.price_eur} but its parts cost ${sum} separately; it must not be dearer.`);
    if (o.strict && (c.offer.items.length === 0 || c.offer.price_eur < sum * MIN_PRICE_SHARE)) throw new Error("The offer must be made of menu items at a sensible price.");
  }
  if (c.posts.length > 0 && !canPost(o.parts)) throw new Error("Neither Facebook nor Instagram is connected for this venue, so it can have no posts.");
  for (const p of c.posts) {
    if (addDays(p.date, 0) !== p.date || p.date < addDays(c.starts_on, -TEASER_DAYS) || p.date > c.ends_on) throw new Error(`The post on ${p.date} must be between ${addDays(c.starts_on, -TEASER_DAYS)} and ${c.ends_on}.`);
    if (Date.parse(zonedToIso(p.date, p.time, tz)) <= o.now.getTime()) throw new Error(`The post on ${p.date} at ${p.time} is in the past; give a later time.`);
  }
  if (!(o.parts.site && (c.offer || c.banner)) && c.posts.length === 0) throw new Error("The campaign is empty: it needs an offer or a banner for the site, or at least one post.");
}

/** The site part as change ops; both rows run out by themselves at midnight after the last day. */
export function siteOps(c: Pick<CampaignPlan, "offer" | "banner"> & { ends_on: string }, site: SiteState): ChangeOp[] {
  const ends = zonedToIso(addDays(c.ends_on, 1), "00:00", site.venue.tz);
  const ops: ChangeOp[] = [];
  if (c.offer) {
    const first = site.items.find((i) => i.id === c.offer!.items[0]?.item_id);
    const category = first?.category_id ?? site.categories.filter((x) => x.active).sort((a, b) => a.position - b.position)[0]?.id;
    if (!category) throw new Error("The menu has no category yet, so an offer has nowhere to go; propose the campaign without an offer.");
    const { name_bg, name_en, desc_bg, desc_en, price_eur } = c.offer;
    ops.push({ op: "add_item", item: { category_id: category, name_bg, name_en, desc_bg, desc_en, price_eur, allergens: offerAllergens(c.offer, site), is_special: true, special_expires_at: ends } });
  }
  if (c.banner) ops.push({ op: "add_announcement", text_bg: c.banner.bg, text_en: c.banner.en, expires_at: ends });
  return ops;
}

export function dateRange(from: string, to: string, lang: Lang): string {
  return from === to ? formatDate(from, lang) : `${formatDate(from, lang)} – ${formatDate(to, lang)}`;
}

/** The proposal text: everything one ✅ sets up, in one message. */
export function campaignPreview(c: CampaignContent & { title_bg: string; title_en: string; starts_on: string; ends_on: string }, site: SiteState, parts: CampaignParts, lang: Lang): string {
  const out = [`🎯 ${tr(lang, "Кампания", "Campaign")}: ${keep(lang === "bg" ? c.title_bg : c.title_en)} (${dateRange(c.starts_on, c.ends_on, lang)})`];
  const name = (i: Pick<Item, "name_bg" | "name_en">) => keep(itemName(i, lang));
  if (c.offer) {
    const sum = separatePrice(c.offer, site);
    const saves = cents(sum) > cents(c.offer.price_eur) ? ` (${tr(lang, "отделно", "separately")} ${formatPrice(sum, lang)})` : "";
    out.push("", `• ${parts.site ? tr(lang, "Оферта в сайта", "Offer on the site") : tr(lang, "Оферта в обекта", "Offer at your place")}: ${name(c.offer)} — ${formatPrice(c.offer.price_eur, lang)}${saves}`);
    const desc = lang === "bg" ? c.offer.desc_bg : c.offer.desc_en;
    if (desc) out.push(`  ${keep(desc)}`);
    const codes = offerAllergens(c.offer, site);
    out.push(`  ${tr(lang, "Алергени", "Allergens")}: ${codes.length ? codes.map((x) => `${x} (${allergenName(x, lang)})`).join(", ") : tr(lang, "няма", "none")}`);
  }
  if (c.banner && parts.site) out.push(`• ${tr(lang, "Съобщение в сайта", "Banner on the site")}: ${quote(keep(lang === "bg" ? c.banner.bg : c.banner.en), lang)}`);
  if (c.posts.length > 0) {
    const networks = [parts.facebook ? "Facebook" : null, parts.instagram ? "Instagram" : null].filter(Boolean).join(tr(lang, " и ", " and "));
    out.push("", `• ${tr(lang, parts.facebook ? "Публикации във" : "Публикации в", "Posts on")} ${networks}:`);
    c.posts.forEach((p, i) => {
      out.push(`${i + 1}. ${formatDate(p.date, lang)}, ${p.time} (${FORMAT[p.format][lang]})`);
      if (p.format === "post") out.push(`  ${quote(keep(p.caption), lang)}`);
    });
  }
  if (parts.site && (c.offer || c.banner)) out.push("", tr(lang, `Офертата и съобщението се свалят сами след ${formatDate(c.ends_on, lang)}.`, `The offer and the banner come down by themselves after ${formatDate(c.ends_on, lang)}.`));
  return out.join("\n");
}
