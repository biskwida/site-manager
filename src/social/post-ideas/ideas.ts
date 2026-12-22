// src/social/post-ideas/ideas.ts
// One model call that writes the week's 2–3 post ideas for a venue: posts that are not about selling a dish (the calendar,
// a tip, something light, a question for followers, a peek behind the counter), in the venue's own language, from the venue's
// own facts only. Each idea becomes a picture with a short headline (src/visual/card.tsx) and a caption the owner approves.
// Never throws: any failure gives null and the week is skipped. Never logs venue text or model output.
import type Anthropic from "@anthropic-ai/sdk";
import { itemName } from "../../domain/format";
import type { BusinessType, Lang, SiteState } from "../../domain/types";
import { errorSummary } from "../../wizard/tool-schema";
import { firstObject } from "../comments-draft";
import { seasonOf, type CalendarEvent } from "./calendar";

export const IDEA_KINDS = ["seasonal", "tip", "fun", "question", "behind_the_scenes"] as const;
export type IdeaKind = (typeof IDEA_KINDS)[number];
export type IdeaFormat = "post" | "story";

export const HEADLINE_MAX = 60;
export const KICKER_MAX = 40;
export const CAPTION_MAX = 600;
export const PHOTO_TIP_MAX = 160;
export const IDEAS_MIN = 2;
export const IDEAS_MAX = 3;
const MENU_MAX_ITEMS = 40;
const RECENT_MAX = 10;
const MAX_TOKENS = 2000;

export interface PostIdea {
  kind: IdeaKind;
  format: IdeaFormat;
  /** The big words on the picture. */
  headline: string;
  /** A small line above the headline (the date and the occasion, or a word like "Съвет"); null = none. */
  kicker: string | null;
  caption: string;
  /** A calendar idea is published on its own day: that local date (YYYY-MM-DD, within the week); null = on ✅. */
  publish_on: string | null;
  /** One sentence to the owner: the photo that would make this post better (their own photos rank best). null = none. */
  photo_tip: string | null;
}

export interface IdeasContext {
  venue: { name: string; business_type: BusinessType; tagline: string; about: string; lang: Lang };
  /** Dish names only (no prices: an idea never states one). */
  menu: string[];
  /** Local date of the first day of the week the ideas are for. */
  today: string;
  /** The last day of that week (inclusive). */
  until: string;
  events: CalendarEvent[];
  /** Captions of the venue's recent posts, newest first: ideas must not repeat them. */
  recent: string[];
}

export type IdeasFn = (ctx: IdeasContext) => Promise<PostIdea[] | null>;

export function ideasContextOf(site: SiteState, o: { today: string; until: string; events: CalendarEvent[]; recent: string[] }): IdeasContext {
  const v = site.venue;
  const lang = v.default_lang;
  return {
    venue: { name: v.name, business_type: v.business_type, tagline: lang === "bg" ? v.tagline_bg : v.tagline_en, about: lang === "bg" ? v.about_bg : v.about_en, lang },
    menu: site.items.filter((i) => i.active).slice(0, MENU_MAX_ITEMS).map((i) => itemName(i, lang)),
    today: o.today,
    until: o.until,
    events: o.events,
    recent: o.recent.slice(0, RECENT_MAX),
  };
}

const BUSINESS: Record<BusinessType, string> = { cafe: "café", bar: "bar", restaurant: "restaurant" };

export function ideasSystemPrompt(ctx: IdeasContext): string {
  const language = ctx.venue.lang === "bg" ? "Bulgarian" : "English";
  return [
    `You write this week's Instagram post ideas for a small ${BUSINESS[ctx.venue.business_type]} in Bulgaria. The owner approves each one with a button before anything is posted.`,
    "Goal: keep the account active with posts that are NOT about selling a dish: the calendar (name days are celebrated in Bulgaria like birthdays; holidays; traditions), a useful tip, something light and funny, a question that invites comments, a peek behind the counter.",
    `Write ${IDEAS_MIN} or ${IDEAS_MAX} ideas, each a different kind. When the week has a calendar event, make one idea about it and set publish_on to its date. At most one idea may mention a dish, and only one from the menu list.`,
    "Hard rules:",
    "- Use only the facts given here. Never invent prices, discounts, free items, giveaways, events, opening hours, awards, ingredients or anything else about the venue. Name day posts congratulate the names; they never promise a treat.",
    "- Sound like a warm local owner, not like marketing or AI: plain words, short sentences, at most 2 emojis per caption, at most 3 hashtags, no clichés like \"indulge\" or \"elevate\".",
    "- Do not repeat or closely echo the recent captions listed.",
    `- Everything customers read (headline, kicker, caption) is in ${language}. photo_tip is for the owner, in ${language} too.`,
    `- headline: at most ${HEADLINE_MAX} characters, the big words on the picture, no hashtags or emojis. kicker: at most ${KICKER_MAX} characters (e.g. the date and occasion), or null. caption: at most ${CAPTION_MAX} characters.`,
    "- format: \"story\" for quick, light or question ideas, \"post\" for the rest. At least one idea is a post.",
    `- photo_tip: one short sentence telling the owner which photo of their own would make the post better (e.g. the morning setup, the team), or null.`,
    `Answer with one JSON object and nothing else: {"ideas":[{"kind":"${IDEA_KINDS.join("|")}","format":"post|story","headline":"…","kicker":"…"|null,"caption":"…","publish_on":"YYYY-MM-DD"|null,"photo_tip":"…"|null}]}`,
  ].join("\n");
}

function userText(ctx: IdeasContext): string {
  const events = ctx.events.length
    ? ctx.events.map((e) => `- ${e.date}: ${e.bg} / ${e.en} (${e.kind.replace("_", " ")})${e.names?.length ? `; names: ${e.names.join(", ")}` : ""}`).join("\n")
    : "- none this week";
  return [
    `Venue: ${ctx.venue.name}`,
    ctx.venue.tagline ? `Tagline: ${ctx.venue.tagline}` : null,
    ctx.venue.about ? `About: ${ctx.venue.about}` : null,
    `Menu: ${ctx.menu.length ? ctx.menu.join(", ") : "(empty)"}`,
    `Week: ${ctx.today} to ${ctx.until} (${seasonOf(ctx.today)})`,
    `Calendar this week:\n${events}`,
    `Recent captions:\n${ctx.recent.length ? ctx.recent.map((c) => `- ${c.replace(/\s+/g, " ").slice(0, 200)}`).join("\n") : "- none"}`,
  ].filter((l): l is string => l !== null).join("\n");
}

const len = (s: string) => Array.from(s).length;
const text = (v: unknown, max: number): string | null => (typeof v === "string" && v.trim() !== "" && len(v.trim()) <= max ? v.trim() : null);

/** The ideas in the model's text that pass every check; null when fewer than IDEAS_MIN do. Dates outside the week are dropped (the idea stays, on ✅). */
export function parseIdeas(raw: string, week: { today: string; until: string }): PostIdea[] | null {
  const obj = firstObject(raw);
  if (!obj) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(obj);
  } catch {
    return null;
  }
  const list = (parsed as { ideas?: unknown })?.ideas;
  if (!Array.isArray(list)) return null;
  const out: PostIdea[] = [];
  for (const x of list) {
    if (!x || typeof x !== "object") continue;
    const o = x as Record<string, unknown>;
    const headline = text(o.headline, HEADLINE_MAX);
    const caption = text(o.caption, CAPTION_MAX);
    if (!headline || !caption) continue;
    const kind: IdeaKind = (IDEA_KINDS as readonly unknown[]).includes(o.kind) ? (o.kind as IdeaKind) : "fun";
    const day = typeof o.publish_on === "string" && /^\d{4}-\d{2}-\d{2}$/.test(o.publish_on) ? o.publish_on : null;
    out.push({
      kind,
      format: o.format === "story" ? "story" : "post",
      headline,
      kicker: text(o.kicker, KICKER_MAX),
      caption,
      publish_on: day && day >= week.today && day <= week.until ? day : null,
      photo_tip: text(o.photo_tip, PHOTO_TIP_MAX),
    });
    if (out.length === IDEAS_MAX) break;
  }
  if (out.length < IDEAS_MIN) return null;
  // At least one feed post: a week of stories only leaves nothing on the profile.
  if (out.every((i) => i.format === "story")) out[0] = { ...out[0], format: "post" };
  return out;
}

/** The week's ideas, or null (no client, the call failed, was refused or cut off, or gave too few usable ideas). */
export async function writeIdeas(client: Anthropic | null, cfg: { model: string }, ctx: IdeasContext): Promise<PostIdea[] | null> {
  if (!client) return null;
  let res: Anthropic.Beta.BetaMessage;
  try {
    res = await client.beta.messages.create({
      model: cfg.model,
      max_tokens: MAX_TOKENS,
      output_config: { effort: "low" },
      system: ideasSystemPrompt(ctx),
      messages: [{ role: "user", content: [{ type: "text", text: userText(ctx) }] }],
    });
  } catch (e) {
    console.error("[post-ideas] model call failed:", errorSummary(e));
    return null;
  }
  if (res.stop_reason === "refusal" || res.stop_reason === "max_tokens") {
    console.error("[post-ideas] model answer unusable:", res.stop_reason);
    return null;
  }
  const raw = res.content.flatMap((b) => (b.type === "text" && b.text ? [b.text] : [])).join("\n");
  const ideas = parseIdeas(raw, ctx);
  if (!ideas) console.error("[post-ideas] model answer unusable:", raw ? "invalid ideas" : "no text");
  return ideas;
}
