// src/social/comment-threads.ts
// Replies inside an Instagram comment thread (a comment under a comment). Instagram keeps one level: every reply hangs under the
// top-level comment, and an answer to a reply is posted there too, so an "@username" names who it is for (the Instagram app does the same).
// Decides which replies are for the venue. The venue's own replies, Claudia's included, must never look like a customer's, or she
// would propose answers to herself: they are known by account id, by username and by the ids of the replies we posted.
// Pure; never logs.
import type { SocialComment } from "../store/types";
import type { IncomingComment } from "./comments-graph";

const MENTION = /(?<![\p{L}\p{N}_.])@([A-Za-z0-9._]{1,30})/gu;
const USERNAME = /^[A-Za-z0-9._]{1,30}$/;
/** "@pesho." at the end of a sentence: Instagram usernames never end with a dot. */
const norm = (name: string) => name.trim().replace(/^@/, "").replace(/\.+$/, "").toLowerCase();

export function mentionsIn(text: string): string[] {
  return [...text.matchAll(MENTION)].map((m) => norm(m[1])).filter((n) => n !== "");
}

export interface VenueAccount {
  id: string;
  /** The connected username ("" when unknown). */
  username: string;
  /** Comment ids of the replies Site Manager posted. */
  replyIds: ReadonlySet<string>;
}

export function isOwnComment(c: Pick<IncomingComment, "author_id" | "author_name" | "comment_id">, own: VenueAccount): boolean {
  if (c.author_id !== "" && c.author_id === own.id) return true;
  if (own.username !== "" && norm(c.author_name) === norm(own.username)) return true;
  return own.replyIds.has(c.comment_id);
}

/**
 * True when a customer's reply in a thread is one the venue may answer. Not: the venue's own reply; one whose author is unknown (it could
 * be ours); one addressed to another customer (it starts with "@someone" and names neither the venue nor its own author, whom the
 * Instagram app puts there when people reply under their own comment); one the owner already answered by hand (a later reply of
 * the venue, not posted by us, that names the author). `all` = the comments read with it.
 */
export function isForVenue(c: IncomingComment, all: readonly IncomingComment[], own: VenueAccount): boolean {
  if (c.parent_id === null || c.author_name.trim() === "" || isOwnComment(c, own)) return false;
  const author = norm(c.author_name);
  const ours = all.filter((x) => isOwnComment(x, own));
  const venueNames = new Set([own.username, ...ours.map((x) => x.author_name)].map(norm).filter((n) => n !== ""));
  if (c.text.trim().startsWith("@")) {
    const named = mentionsIn(c.text);
    if (named.length > 0 && !named.some((n) => n === author || venueNames.has(n))) return false;
  }
  return !ours.some((x) => x.parent_id === c.parent_id && !own.replyIds.has(x.comment_id) && x.created_at > c.created_at && mentionsIn(x.text).includes(author));
}

/** The reply as it is posted: an answer inside an Instagram thread names its addressee, unless it already does. */
export function addressReply(c: Pick<SocialComment, "network" | "parent_id" | "author_name">, reply: string): string {
  if (c.network !== "instagram" || !c.parent_id || reply.trim() === "" || !USERNAME.test(c.author_name)) return reply;
  return mentionsIn(reply).includes(norm(c.author_name)) ? reply : `@${c.author_name} ${reply}`;
}

/** One earlier message of a thread, for the drafting prompt. */
export interface ThreadMessage {
  /** null = the venue itself. */
  author_name: string | null;
  text: string;
}
const THREAD_MAX = 8;

/** What was said in `c`'s thread before it, oldest first: the top-level comment, then the latest replies. `stored` = the venue's comments. */
export function threadBefore(c: SocialComment, stored: readonly SocialComment[]): ThreadMessage[] {
  if (c.parent_id === null) return [];
  const replyIds = new Set(stored.flatMap((x) => (x.reply_id ? [x.reply_id] : [])));
  const said = (x: SocialComment): ThreadMessage => ({ author_name: x.status === "own" || replyIds.has(x.comment_id) ? null : x.author_name, text: x.text });
  const top = stored.find((x) => x.comment_id === c.parent_id);
  const earlier = stored
    .filter((x) => x.parent_id === c.parent_id && x.id !== c.id && x.created_at <= c.created_at && x.status !== "deleted" && x.status !== "hidden")
    .sort((a, b) => a.created_at.localeCompare(b.created_at))
    .slice(-(THREAD_MAX - 1));
  return [...(top ? [top] : []), ...earlier].filter((x) => x.text.trim() !== "").map(said);
}
