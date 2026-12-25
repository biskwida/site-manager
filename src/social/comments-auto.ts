// src/social/comments-auto.ts
// Automatic replies (2026-12-25): the only path that posts under a customer's comment without the owner's approval. Off unless the
// owner chose a level (venues.comment_auto); each level includes the ones before it:
// - thanks: a comment that is nothing but thanks or praise gets one of the ready lines below (THANKS).
// - facts: a plain question about the hours, the address, the phone or one item's price gets an answer written by code from the saved
//   data (comments-auto-facts.ts). On these two levels the model only labels a comment (comments-auto-checks.ts); it never writes a
//   word that is posted, so a trick comment gets a thank-you or a true fact at worst.
// - most: other friendly questions and remarks get the usual draft (comments-draft.ts), when plain code finds no foreign contact and
//   no number that is not in the facts, and a second model call passes it.
// On every level plain code comes first (baseRefusal, thanksRefusal, questionRefusal), any doubt or error means the owner is asked,
// and complaints, spam, allergens and health, replies inside a thread (two sides could answer each other forever) and Google reviews
// always wait for the owner. An answer to a question says that it is automatic (AUTO_NOTE; EU AI Act, art. 50).
// Whatever is not answered here stays `new` and goes the usual way, with the owner's buttons. Each reply is a change set like an
// approved one (source "comment", applied at once), so it counts toward comment_limit and can be undone. Never logs comment text.
import { excerpt } from "../domain/comment-preview";
import { baseLang, detectScriptLang, keep, quote, tr } from "../domain/format";
import type { CommentAuto, Lang, SiteState, Venue } from "../domain/types";
import type { SocialComment } from "../store/types";
import { factAnswer, menuFor, menuLabel } from "./comments-auto-facts";
import { draftContextOf, factsBlock, type DraftContext, type DraftFn, type DraftKind } from "./comments-draft";
import { COMMENT_POST_WINDOW_MS } from "./comments-poll";
import { foreignContacts } from "./foreign-contacts";
import { createCommentSet, reachableOwners, type CommentSetDeps } from "./comments-propose";

const DAY_MS = 24 * 3_600_000;
/** Automatic replies per venue in 24 hours; past it the owner is asked as usual. */
export const AUTO_MAX_PER_DAY = 20;
/** An older comment is not answered on its own (the switch was just turned on, or the poll was down for days). */
export const AUTO_MAX_AGE_MS = DAY_MS;
/** Longer than this is rarely only a thank-you. */
export const AUTO_MAX_CHARS = 160;
/** A question is answered automatically up to this length. */
const QUESTION_MAX_CHARS = 300;
/** Automatic replies to one customer under one post; more is a conversation, and the owner's. */
const AUTO_MAX_PER_AUTHOR = 3;
/** The question check sees the whole menu or none of it. */
const MENU_MAX = 200;
/** The owner's note names at most this many replies. */
const NOTE_MAX_LINES = 10;
const NOTE_EXCERPT = 80;

type CommentText = Pick<SocialComment, "text" | "post_caption">;
/** What the thanks check says: the language to thank in ("none" = no words, only emojis), or null = not only thanks. */
export type ThanksVerdict = Lang | "none" | null;
export type FactQuestion = { topic: "hours" | "address" | "phone"; lang: Lang } | { topic: "price"; item: number; lang: Lang };
/** The model's part (makeAutoChecks). Every check fails closed. */
export interface AutoChecks {
  thanks(c: CommentText): Promise<ThanksVerdict>;
  /** `menu` = the item names; an item's number in the answer is its place in it, from 1. */
  fact(c: CommentText, menu: readonly string[]): Promise<FactQuestion | null>;
  /** Whether a drafted reply may be posted unseen. */
  safe(c: CommentText, reply: string, facts: string): Promise<boolean>;
}
const RANK: Readonly<Record<CommentAuto, number>> = { off: 0, thanks: 1, facts: 2, most: 3 };
export const AUTO_NOTE: Readonly<Record<Lang, string>> = { bg: " (автоматичен отговор)", en: " (automatic reply)" };

export const THANKS: Readonly<Record<Lang, readonly string[]>> = {
  bg: ["Благодарим ви!", "Много ви благодарим!", "Благодарим от сърце!", "Сърдечно благодарим!", "Благодарим, че сте с нас!", "Много мило, благодарим ви!", "Благодарим за подкрепата!", "Това ни радва, благодарим!"],
  en: ["Thank you!", "Thank you so much!", "Many thanks!", "Thanks a lot!", "Thank you for being with us!", "So kind of you, thank you!", "Thank you for the support!", "That means a lot, thank you!"],
};
const HEART = " ❤️";

/** Words that turn praise into something else ("great, but …", "never again"). A false alarm only means that the owner is asked. */
const TURNS = new Set([
  "но", "ама", "обаче", "ала", "жалко", "уви", "освен", "само", "не", "без", "нито", "никога", "никакъв", "никаква", "никакво", "няма", "нямаше", "алергия", "алергична", "алергичен",
  "but", "however", "though", "although", "except", "unfortunately", "only", "not", "no", "never", "without", "nothing", "isn", "wasn", "don", "didn", "doesn", "dont", "didnt", "wont", "won", "can", "cant", "allergy", "allergic",
]);
const LINK = /https?:|www\.|[\p{L}\p{N}-]\.(?=\p{L}{2,})/iu;
const EMOJI = /\p{Extended_Pictographic}/u;

/** Why the text cannot be only thanks or praise; null = it may be. */
export function thanksRefusal(text: string): string | null {
  const t = text.trim();
  if (t === "") return "empty";
  if (Array.from(t).length > AUTO_MAX_CHARS) return "long";
  if (/[?？¿;؟]/u.test(t)) return "question";
  if (/\p{N}/u.test(t.replace(/[\d#*]\uFE0F?\u20E3/gu, "x"))) return "number";
  if (/[@#<>{}[\]\\|=]/.test(t)) return "mention or code";
  if (LINK.test(t)) return "link";
  if (!/\p{L}/u.test(t) && !EMOJI.test(t)) return "no words";
  if ((t.toLowerCase().match(/\p{L}+/gu) ?? []).some((w) => TURNS.has(w))) return "not only praise";
  return languageRefusal(t);
}

function languageRefusal(t: string): string | null {
  const script = detectScriptLang(t);
  return script !== null && script !== "bg" && script !== "en" ? "language" : null;
}

/** What people may get hurt by, or go to court over: the owner's words only. */
const SENSITIVE = /алерг|глутен|ц[ьъ]?ол[иъ]?ак|целиак|лактоз|непонос|ядк|фъстъ|диабет|бременн|отрав|отров|натров|повръщ|болниц|хлебарк|адвокат|кзп|бабх|allerg|gluten|c[eo]+liac|lactos|intoleran|peanut|\bnuts?\b|diabet|pregnan|poison|\bsick\b|hospital|cockroach|lawyer|refund/iu;

/** Why the text is not for an automatic answer to a question or a remark; null = it may be. */
export function questionRefusal(text: string): string | null {
  const t = text.trim();
  if (!/\p{L}/u.test(t)) return "no words";
  if (Array.from(t).length > QUESTION_MAX_CHARS) return "long";
  if (/[@#<>{}[\]\\|=]/.test(t)) return "mention or code";
  if (LINK.test(t)) return "link";
  if (SENSITIVE.test(t)) return "sensitive";
  return languageRefusal(t);
}

const who = (c: Pick<SocialComment, "author_id" | "author_name">) => c.author_id || c.author_name.trim().toLowerCase();

const repliesTo = (c: SocialComment, stored: readonly SocialComment[]) => stored.filter((x) => x.id !== c.id && x.auto_reply === true && x.post_ref === c.post_ref && who(x) === who(c)).length;

/** Why `c` is left to the owner whatever it says; null = its text decides. `stored` = the venue's comments of the post window, `ownIds` = its accounts. */
export function baseRefusal(c: SocialComment, stored: readonly SocialComment[], ownIds: ReadonlySet<string>, now: Date): string | null {
  if (c.network !== "instagram" && c.network !== "facebook") return "network";
  if (c.parent_id !== null) return "in a thread";
  if (now.getTime() - Date.parse(c.created_at) > AUTO_MAX_AGE_MS) return "old";
  if (who(c) === "") return "unknown author";
  // The owner answered by hand: the venue's own comment hangs under this one (stored as "nested" before 2026-12-25).
  if (stored.some((x) => x.parent_id === c.comment_id && (x.status === "own" || ownIds.has(x.author_id)))) return "answered by hand";
  if (repliesTo(c, stored) >= AUTO_MAX_PER_AUTHOR) return "a conversation";
  return null;
}

/** Numbers in `reply` (prices, hours, dates, amounts) that the facts do not have. */
export function foreignNumbers(reply: string, ctx: DraftContext): string[] {
  const numbers = (s: string) => (s.match(/\d+(?:[.,:]\d+)*/g) ?? []).map((n) => n.split(/[.,:]/).map((p) => p.replace(/^0+(?=\d)/, "")).join("."));
  const known = numbers(`${factsBlock(ctx, "bg", "")}\n${factsBlock(ctx, "en", "")}\n${ctx.postCaption}`);
  const ok = new Set([...known, ...known.flatMap((n) => n.split("."))]);
  return numbers(reply).filter((n) => !ok.has(n));
}

/** The line for `c`: the one used least under its post, so a busy post does not repeat itself; the heart only when the comment has an emoji. */
export function thanksLine(c: Pick<SocialComment, "text" | "post_ref">, lang: Lang, stored: readonly SocialComment[]): string {
  const used = stored.filter((x) => x.auto_reply === true && x.post_ref === c.post_ref).map((x) => (x.draft_text ?? "").replace(HEART, ""));
  const times = (line: string) => used.filter((u) => u === line).length;
  const line = [...THANKS[lang]].sort((a, b) => times(a) - times(b))[0]; // a stable sort: the first of the least used
  return EMOJI.test(c.text) ? line + HEART : line;
}

export interface AutoDeps extends CommentSetDeps {
  draft: DraftFn;
  checks: AutoChecks;
}
interface AutoAnswer {
  /** The reply without AUTO_NOTE: what the owner is offered should the post fail. */
  text: string;
  note: string;
  kind: DraftKind;
}

/**
 * The automatic answer for one comment on the venue's level, or null = the owner decides. A draft made on the way (level "most") is kept
 * on the comment, so the owner's proposal does not cost a second one.
 */
export async function answerFor(d: Pick<AutoDeps, "draft" | "checks"> & { store: Pick<AutoDeps["store"], "updateComment"> }, venue: Venue, site: () => Promise<SiteState>, c: SocialComment, stored: readonly SocialComment[], now: Date): Promise<AutoAnswer | null> {
  const level = RANK[venue.comment_auto];
  if (thanksRefusal(c.text) === null) {
    const v = await d.checks.thanks(c);
    // One thank-you per customer and post, however many hearts they leave.
    if (v !== null) return repliesTo(c, stored) > 0 ? null : { text: thanksLine(c, v === "none" ? venue.default_lang : v, stored), note: "", kind: "praise" };
  }
  if (level < RANK.facts || questionRefusal(c.text) !== null) return null;
  const s = await site();
  const menu = menuFor(s, now.getTime());
  const q = menu.length > MENU_MAX ? null : await d.checks.fact(c, menu.map(menuLabel));
  if (q !== null) {
    const text = factAnswer(s, q, c.text, now);
    if (text !== null) return { text, note: AUTO_NOTE[q.lang], kind: "question" };
  }
  if (level < RANK.most) return null;
  const ctx = draftContextOf(s, { author_name: c.author_name, text: c.text, post_caption: c.post_caption }, undefined, now);
  const r = await d.draft(ctx);
  await d.store.updateComment(c.id, { draft_text: r.kind === "spam" || r.kind === "abuse" ? null : r.reply, draft_kind: r.kind });
  if (r.fallback || !r.reply.trim() || (r.kind !== "question" && r.kind !== "praise" && r.kind !== "other")) return null;
  if (foreignContacts(r.reply, ctx).length > 0 || foreignNumbers(r.reply, ctx).length > 0 || SENSITIVE.test(r.reply)) return null;
  if (!(await d.checks.safe(c, r.reply, factsBlock(ctx, "en", "Business")))) return null;
  return { text: r.reply, note: AUTO_NOTE[/\p{Script=Cyrillic}/u.test(r.reply) ? "bg" : "en"], kind: r.kind };
}

/** How many automatic replies went out (or are on their way) in the last 24 hours. */
const lastDay = (stored: readonly SocialComment[], now: Date) =>
  stored.filter((x) => x.auto_reply === true && (x.status === "proposed" || (x.replied_at !== null && now.getTime() - Date.parse(x.replied_at) < DAY_MS))).length;

/**
 * Answers the venue's new comments that its level allows, and tells the owners when they hear about every comment
 * (comment_mode "each"; the digest counts them, src/social/comments-digest.ts). The caller checked the plan. Each comment is looked at
 * once: `auto_reply` becomes true (answered here) or false (left to the owner). Returns the answered comments' row ids.
 */
export async function autoReplyToComments(d: AutoDeps, venue: Venue): Promise<string[]> {
  if (venue.comment_auto === "off") return [];
  const now = d.now();
  const stored = await d.store.listComments(venue.id, { since: new Date(now.getTime() - COMMENT_POST_WINDOW_MS).toISOString(), limit: 1000 });
  // A comment with a draft went the usual way already (held for an unreachable owner, or a proposal that was taken back).
  const fresh = stored.filter((c) => c.status === "new" && c.auto_reply === null && c.draft_kind === null && c.network !== "google").reverse(); // oldest first
  if (fresh.length === 0) return [];
  const [ig, fb] = await Promise.all([d.store.getDestination(venue.id, "instagram"), d.store.getDestination(venue.id, "facebook")]);
  const ownIds = new Set([ig?.config.ig_user_id, fb?.config.page_id].filter((x) => x !== undefined && x !== null && x !== "").map(String));
  let loaded: Promise<SiteState> | null = null;
  const site = () => (loaded ??= d.store.getSite(venue.id));
  const done: SocialComment[] = [];
  let sentToday = lastDay(stored, now);
  for (const c of fresh) {
    const answer = sentToday >= AUTO_MAX_PER_DAY || baseRefusal(c, stored, ownIds, now) !== null ? null : await answerFor(d, venue, site, c, stored, now);
    if (answer === null) {
      await d.store.updateComment(c.id, { auto_reply: false });
      c.auto_reply = false;
      continue;
    }
    const status = await post(d, venue, c, answer);
    if (status === null) continue;
    // Seen by the next comments of this round: the daily cap, the replies per customer and post, the least used line.
    Object.assign(c, { auto_reply: true, draft_text: answer.text + answer.note, status });
    sentToday++;
    done.push(c);
  }
  if (done.length > 0) {
    (d.log ?? console.log)(`[comments] venue ${venue.id}: ${done.length} automatic reply(ies)`);
    if (venue.comment_mode === "each") await tellOwners(d, venue, done);
  }
  return done.map((c) => c.id);
}

/** Posts one reply. Null = not posted and nothing on its way: the comment is `new` again, with the text as the draft the owner is asked about. */
async function post(d: AutoDeps, venue: Venue, c: SocialComment, a: AutoAnswer): Promise<SocialComment["status"] | null> {
  // Only one of two overlapping ticks (or an owner's turn in the chat) gets the comment.
  if (!(await d.store.claimComment(c.id))) return null;
  const release = async () => {
    await d.store.updateComment(c.id, { status: "new", change_set_id: null, auto_reply: false, draft_text: a.text, draft_kind: a.kind });
    return null;
  };
  try {
    const { set } = await createCommentSet(d, venue, [{ comment: c, reply_text: a.text + a.note, moderate: null, kind: a.kind }], { silent: true, auto: true });
    if (!set || (await d.store.applyChangeSet(set.id, d.now().toISOString())) !== "applied") return await release();
    const status = (await d.store.getComment(c.id))?.status ?? c.status;
    // Refused for good (e.g. a missing permission): nothing is in flight, so the owner decides. A pending push is retried by the tick.
    if (status === "proposed" && !(await d.store.listSyncs({ changeSetId: set.id })).some((s) => s.status === "pending")) return await release();
    return status === "expired" ? null : status; // expired: the customer deleted the comment meanwhile
  } catch (e) {
    (d.log ?? console.log)(`[comments] automatic reply for venue ${venue.id} failed: ${e instanceof Error ? e.name : "error"}`);
    // Whether it was posted is unknown here: a comment whose push is on its way or done keeps its state.
    if ((await d.store.getComment(c.id))?.change_set_id == null) return release();
    return null;
  }
}

export function autoRepliedText(done: readonly SocialComment[], lang: Lang): string {
  const n = done.length;
  const head = lang === "bg" ? `🤖 Отговорих автоматично на ${n === 1 ? "1 коментар" : `${n} коментара`}:` : `🤖 I answered ${n === 1 ? "1 comment" : `${n} comments`} automatically:`;
  // The customer's name and words and the posted line stay as written in any language (kept).
  const lines = done.slice(0, NOTE_MAX_LINES).map((c) => `• ${keep(c.author_name) || tr(lang, "клиент", "a customer")}: ${quote(keep(excerpt(c.text, NOTE_EXCERPT)), lang)} → ${quote(keep(c.draft_text ?? ""), lang)}${c.status === "replied" ? "" : tr(lang, " (още се публикува)", " (still being posted)")}`);
  if (n > NOTE_MAX_LINES) lines.push(tr(lang, `• и още ${n - NOTE_MAX_LINES}`, `• and ${n - NOTE_MAX_LINES} more`));
  return [head, ...lines, "", tr(lang, "За да махна някой отговор или да спра автоматичните, просто ми пишете.", "To remove a reply or stop the automatic ones, just tell me.")].join("\n");
}

/** Best-effort: the replies are out, so a failed note changes nothing. */
async function tellOwners(d: AutoDeps, venue: Venue, done: readonly SocialComment[]): Promise<void> {
  for (const m of (await reachableOwners(d.store, venue.id, d.now())).reachable) {
    try {
      await d.messenger.send(m.chat_ref, autoRepliedText(done, baseLang(m.lang)), { proactive: true });
    } catch (e) {
      (d.log ?? console.log)(`[comments] automatic reply note for venue ${venue.id} failed: ${e instanceof Error ? e.name : "error"}`);
    }
  }
}
