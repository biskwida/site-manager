// src/domain/comment-preview.ts
// Preview lines for social_reply and social_moderate rows (replies and moderation of customer comments on the venue's
// Facebook Page / Instagram account, and replies to its Google reviews), the review stars, and the set_comment_mode label. Pure
// (the dashboard's client component imports it); both languages; undo-safe (an inverted row has after = null).
import { keep, quote, tr } from "./format";
import { NETWORK_NAMES, type Change, type Lang, type Row } from "./types";

export const EXCERPT_MAX = 60;

/** The first line of a comment, at most `max` characters, "…" when cut. */
export function excerpt(text: string, max = EXCERPT_MAX): string {
  const all = text.trim();
  const line = all.split("\n")[0].trim();
  const chars = Array.from(line);
  const cut = line.length < all.length || chars.length > max;
  return cut ? `${chars.slice(0, max - 1).join("")}…` : line;
}

/** "★★★★☆" for 4 stars; "" without a rating. */
export function reviewStars(rating: number | null): string {
  if (rating === null || !Number.isFinite(rating)) return "";
  const n = Math.min(5, Math.max(0, Math.round(rating)));
  return "★".repeat(n) + "☆".repeat(5 - n);
}

/** "при всеки" / "веднъж дневно в 10:00" / "изключени" for a venue's comment_mode + comment_digest_hour. */
export function commentModeLabel(mode: unknown, digestHour: unknown, lang: Lang): string {
  if (mode === "each") return tr(lang, "при всеки", "each comment");
  if (mode === "off") return tr(lang, "изключени", "off");
  const hour = `${String(digestHour ?? 9).padStart(2, "0")}:00`;
  return tr(lang, `веднъж дневно в ${hour}`, `once a day at ${hour}`);
}

/** The level of automatic replies (venue's comment_auto) in words. */
export function commentAutoLabel(auto: unknown, lang: Lang): string {
  if (auto === "thanks") return tr(lang, "на благодарности и похвали", "to thanks and praise");
  if (auto === "facts") return tr(lang, "на похвали и на въпроси за работно време, адрес, телефон и цени", "to praise and to questions about hours, address, phone and prices");
  if (auto === "most") return tr(lang, "на всичко без оплаквания, спам и неясни коментари", "to everything except complaints, spam and unclear comments");
  return tr(lang, "изключени", "off");
}

/** A set that Claudia posted by herself (src/social/comments-auto.ts): never what the owner means by "the last change". */
export function isAutoReplySet(changes: readonly Pick<Change, "op" | "after">[]): boolean {
  return changes.length > 0 && changes.every((c) => c.op === "social_reply" && c.after?.auto === true);
}

function rowOf(c: Change): Row {
  return c.after ?? c.before ?? {};
}
const str = (v: unknown) => (typeof v === "string" ? v : "");

export function commentPreviewLines(c: Change, lang: Lang): string[] {
  const row = rowOf(c);
  const network = str(row.network);
  const net = network in NETWORK_NAMES ? NETWORK_NAMES[network as keyof typeof NETWORK_NAMES] : network;
  // The customer's name and words, and the reply drafted for them, stay as written in any language (kept).
  const author = keep(str(row.author_name)) || tr(lang, "клиент", "a customer");
  const text = quote(keep(excerpt(str(row.comment_text))), lang);
  if (c.entity === "social_reply" && network === "google") {
    const stars = reviewStars(typeof row.rating === "number" ? row.rating : null);
    const s = stars ? ` ${stars}` : "";
    if (c.after === null) return [`• ${tr(lang, `Изтрива отговора на отзива в Google от ${author}`, `Deletes the reply to ${author}'s Google review`)}`];
    const said = str(row.comment_text).trim() ? text : tr(lang, "(само оценка, без текст)", "(rating only, no text)");
    return [`• ${tr(lang, `Отговор на отзива в Google от ${author}${s}`, `Reply to ${author}'s Google review${s}`)}: ${said} → ${quote(keep(str(row.reply_text)), lang)}`];
  }
  if (c.entity === "social_reply") {
    if (c.after === null) return [`• ${tr(lang, `Изтрива отговора на коментара от ${author}`, `Deletes the reply to ${author}'s comment`)} (${net})`];
    return [`• ${tr(lang, `Отговор на коментар от ${author}`, `Reply to a comment by ${author}`)} (${net}): ${text} → ${quote(keep(str(row.reply_text)), lang)}`];
  }
  const action = str(row.action);
  if (c.after === null) {
    // Undo of a moderation: a hidden comment is shown again; a deleted one is gone for good.
    if (action === "delete") return [`• ${tr(lang, `Коментарът от ${author} е изтрит и не може да бъде върнат`, `${author}'s comment was deleted and cannot be restored`)} (${net})`];
    if (action === "unhide") return [`• ${tr(lang, `Скрива коментар от ${author}`, `Hides a comment by ${author}`)} (${net}): ${text}`];
    return [`• ${tr(lang, `Показва отново коментара от ${author}`, `Shows ${author}'s comment again`)} (${net})`];
  }
  if (action === "delete") return [`• ${tr(lang, `Изтрива коментар от ${author}`, `Deletes a comment by ${author}`)} (${net}): ${text}`, `  (${tr(lang, "изтриването не може да се отмени", "a deletion cannot be undone")})`];
  if (action === "unhide") return [`• ${tr(lang, `Показва отново коментара от ${author}`, `Shows ${author}'s comment again`)} (${net})`];
  return [`• ${tr(lang, `Скрива коментар от ${author}`, `Hides a comment by ${author}`)} (${net}): ${text}`];
}
