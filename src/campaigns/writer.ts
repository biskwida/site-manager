// src/campaigns/writer.ts
// One model call that writes a whole campaign for a venue and a date: the offer (from dishes already on the menu), the banner and the
// posts. Everything it returns is checked in code (src/campaigns/package.ts). Never throws: any failure gives null and the tick tries
// again the next day. Never logs venue text or model output.
import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import type { BusinessType, Lang, SiteState } from "../domain/types";
import { firstObject } from "../social/comments-draft";
import { seasonOf } from "../social/post-ideas/calendar";
import { errorSummary } from "../wizard/tool-schema";
import type { Occurrence } from "./occasions";
import { CAPTION_MAX, canPost, checkCampaign, HEADLINE_MAX, KICKER_MAX, MIN_PRICE_SHARE, OfferSchema, POSTS_MAX, PostSchema, type CampaignContent, type CampaignParts } from "./package";
import type { Campaign } from "./types";

const MENU_MAX_ITEMS = 80;
const MAX_TOKENS = 3000;
export const PITCH_MAX = 220;

export interface WriterContext {
  site: SiteState;
  occurrence: Occurrence;
  now: Date;
  parts: CampaignParts;
  /** The owner's language, for the pitch. */
  ownerLang: Lang;
  /** Captions of the venue's best recent Instagram posts, best first. */
  bestPosts: { caption: string; reach: number }[];
  /** One line per earlier campaign: what it was and how it went. */
  past: string[];
}

export type WrittenCampaign = CampaignContent & {
  /** One or two sentences to the owner: why this campaign. */
  pitch: string;
};
export type CampaignWriter = (ctx: WriterContext) => Promise<WrittenCampaign | null>;

const AnswerSchema = z.object({
  offer: OfferSchema.nullable(),
  banner: z.object({ bg: z.string().trim().min(1).max(160), en: z.string().trim().min(1).max(160) }).nullable(),
  posts: z.array(PostSchema).max(POSTS_MAX),
  pitch: z.string().trim().min(1).max(PITCH_MAX),
});

/** One line about an earlier campaign, for the writer. */
export function pastLine(c: Campaign): string {
  const r = c.result;
  const facts = [
    c.plan?.offer ? `offer "${c.plan.offer.name_en}" at ${c.plan.offer.price_eur} EUR` : "no offer",
    r?.reach_vs_usual_pct != null ? `posts reached ${r.reach_vs_usual_pct >= 0 ? "+" : ""}${r.reach_vs_usual_pct}% against the usual` : null,
    r?.sales ? `sold ${r.sales}` : null,
    r?.note ? `owner's note: ${r.note}` : null,
  ];
  return `${c.title_en} ${c.year}: ${facts.filter(Boolean).join("; ")}`;
}

const BUSINESS: Record<BusinessType, string> = { cafe: "café", bar: "bar", restaurant: "restaurant" };

export function writerSystemPrompt(ctx: WriterContext): string {
  const v = ctx.site.venue;
  const language = v.default_lang === "bg" ? "Bulgarian" : "English";
  const { starts_on, ends_on, occasion } = ctx.occurrence;
  return [
    `You plan a small campaign for a ${BUSINESS[v.business_type]}: ${occasion.en} (${occasion.bg}), ${starts_on} to ${ends_on}. The owner approves all of it with one tap, so it must be ready to use and easy to serve.`,
    "Hard rules:",
    "- Use only the facts given here. Never invent dishes, ingredients, free items, giveaways, events, live music, opening hours, awards or history. No fake scarcity (\"only 10 left\") and no health claims.",
    `- offer: a simple set of 1 to 4 dishes from the menu list (their item_id and quantity), good for the occasion and quick to prepare. price_eur is a round, natural price, never above what the dishes cost separately and at least ${Math.round(MIN_PRICE_SHARE * 100)}% of it. name_bg/name_en name the offer; desc_bg/desc_en say exactly what is in it. Use null when the menu has nothing suitable or the date is only for good wishes (a name day).`,
    "- banner: one short sentence for the top of the website, in Bulgarian and English, or null.",
    canPost(ctx.parts)
      ? `- posts: 2 or ${POSTS_MAX} (one is enough for a one-day campaign), on different days between ${starts_on} and ${ends_on}. The first presents the campaign; the last reminds on the last or next to last day. At most one is a "story". Times between 09:00 and 18:00. headline: at most ${HEADLINE_MAX} characters, the words on the picture. kicker: at most ${KICKER_MAX} characters or null. caption: at most ${CAPTION_MAX} characters. A post that names the offer states its price and last day correctly.`
      : "- posts: [] (no social network is connected).",
    `- headline, kicker and caption are in ${language}. pitch is for the owner, in ${ctx.ownerLang === "bg" ? "Bulgarian" : "English"}: at most ${PITCH_MAX} characters on why this will work here; claim numbers only from the results given.`,
    "- Never invite guests on a day the venue is closed.",
    "- Sound like a warm local owner, not like marketing or AI: plain words, short sentences, at most 2 emojis and 3 hashtags per caption.",
    'Answer with one JSON object and nothing else: {"offer":{"name_bg":"…","name_en":"…","desc_bg":"…","desc_en":"…","price_eur":0,"items":[{"item_id":"…","quantity":1}]}|null,"banner":{"bg":"…","en":"…"}|null,"posts":[{"date":"YYYY-MM-DD","time":"HH:MM","format":"post|story","headline":"…","kicker":"…"|null,"caption":"…"}],"pitch":"…"}',
  ].join("\n");
}

export function writerUserText(ctx: WriterContext): string {
  const { venue, items, holidays } = ctx.site;
  const menu = items.filter((i) => i.active && !i.is_special && i.sold_out_until === null).slice(0, MENU_MAX_ITEMS);
  const closed = holidays.filter((h) => h.date >= ctx.occurrence.starts_on && h.date <= ctx.occurrence.ends_on).map((h) => h.date);
  const weekly = Object.entries(venue.hours).filter(([, h]) => h === null).map(([d]) => d);
  return [
    `Venue: ${venue.name}`,
    venue.tagline_bg || venue.tagline_en ? `Tagline: ${venue.tagline_bg} / ${venue.tagline_en}` : null,
    venue.about_bg || venue.about_en ? `About: ${venue.about_bg || venue.about_en}` : null,
    `Season: ${seasonOf(ctx.occurrence.starts_on)}`,
    `Closed on: ${[...weekly, ...closed].join(", ") || "never"}`,
    `Menu:\n${menu.length ? menu.map((i) => `- ${i.id}: ${i.name_bg} / ${i.name_en}, ${i.price_eur} EUR`).join("\n") : "(empty)"}`,
    `Best recent posts by reach:\n${ctx.bestPosts.length ? ctx.bestPosts.map((p) => `- ${p.reach}: ${p.caption.replace(/\s+/g, " ").slice(0, 200)}`).join("\n") : "- unknown"}`,
    `Earlier campaigns here:\n${ctx.past.length ? ctx.past.map((p) => `- ${p}`).join("\n") : "- none"}`,
  ].filter((l): l is string => l !== null).join("\n");
}

/** The campaign in the model's text when it passes every check, else null. */
export function parseCampaign(raw: string, ctx: Pick<WriterContext, "site" | "occurrence" | "now" | "parts">): WrittenCampaign | null {
  const obj = firstObject(raw);
  if (!obj) return null;
  try {
    const a = AnswerSchema.parse(JSON.parse(obj));
    const c: WrittenCampaign = { offer: a.offer, banner: a.banner, posts: a.posts.map((p) => ({ ...p, photo_media_id: null })), pitch: a.pitch };
    checkCampaign({ ...c, starts_on: ctx.occurrence.starts_on, ends_on: ctx.occurrence.ends_on }, { site: ctx.site, now: ctx.now, parts: ctx.parts, strict: true });
    return c;
  } catch {
    return null;
  }
}

export async function writeCampaign(client: Anthropic | null, cfg: { model: string }, ctx: WriterContext): Promise<WrittenCampaign | null> {
  if (!client) return null;
  let res: Anthropic.Beta.BetaMessage;
  try {
    res = await client.beta.messages.create({
      model: cfg.model,
      max_tokens: MAX_TOKENS,
      output_config: { effort: "low" },
      system: writerSystemPrompt(ctx),
      messages: [{ role: "user", content: [{ type: "text", text: writerUserText(ctx) }] }],
    });
  } catch (e) {
    console.error("[campaigns] model call failed:", errorSummary(e));
    return null;
  }
  if (res.stop_reason === "refusal" || res.stop_reason === "max_tokens") {
    console.error("[campaigns] model answer unusable:", res.stop_reason);
    return null;
  }
  const raw = res.content.flatMap((b) => (b.type === "text" && b.text ? [b.text] : [])).join("\n");
  const written = parseCampaign(raw, ctx);
  if (!written) console.error("[campaigns] model answer unusable:", raw ? "invalid campaign" : "no text");
  return written;
}
