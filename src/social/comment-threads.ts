// src/social/comment-threads.ts
// Replies inside a comment thread on Instagram or Facebook (a comment under a comment). An answer to a reply is posted under the
// thread's top-level comment (Instagram takes no other place, Facebook always takes that one), so it names who it is for:
// "@username" on Instagram, as its app does; the plain name on Facebook, where the API has no tag for a customer.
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

const plain = (name: string) => name.trim().toLowerCase();
function startsWithName(text: string, name: string): boolean {
  const t = plain(text).replace(/^@/, "");
  return name !== "" && t.startsWith(name) && !/^[\p{L}\p{N}]/u.test(t.slice(name.length));
}

/**
 * Facebook puts the name of the person replied to at the start of the text. A private profile comes without an author; the Page's own
 * comments always carry theirs, so an unknown author is a customer here, as for a top-level comment.
 */
function isForPage(c: IncomingComment, all: readonly IncomingComment[], own: VenueAccount): boolean {
  if (isOwnComment(c, own)) return false;
  const author = plain(c.author_name);
  const thread = all.filter((x) => x.comment_id === c.parent_id || x.parent_id === c.parent_id);
  if (thread.some((x) => !isOwnComment(x, own) && plain(x.author_name) !== author && startsWithName(c.text, plain(x.author_name)))) return false;
  return !thread.some((x) => author !== "" && isOwnComment(x, own) && !own.replyIds.has(x.comment_id) && x.created_at > c.created_at && plain(x.text).includes(author));
}

/**
 * True when a customer's reply in a thread is one the venue may answer. Not: the venue's own reply; one whose author is unknown (it could
 * be ours); one addressed to another customer (it starts with "@someone" and names neither the venue nor its own author, whom the
 * Instagram app puts there when people reply under their own comment); one the owner already answered by hand (a later reply of
 * the venue, not posted by us, that names the author). `all` = the comments known of its thread. Facebook: isForPage.
 */
export function isForVenue(c: IncomingComment, all: readonly IncomingComment[], own: VenueAccount): boolean {
  if (c.parent_id === null) return false;
  if (c.network === "facebook") return isForPage(c, all, own);
  if (c.author_name.trim() === "" || isOwnComment(c, own)) return false;
  const author = norm(c.author_name);
  const ours = all.filter((x) => isOwnComment(x, own));
  const venueNames = new Set([own.username, ...ours.map((x) => x.author_name)].map(norm).filter((n) => n !== ""));
  if (c.text.trim().startsWith("@")) {
    const named = mentionsIn(c.text);
    if (named.length > 0 && !named.some((n) => n === author || venueNames.has(n))) return false;
  }
  return !ours.some((x) => x.parent_id === c.parent_id && !own.replyIds.has(x.comment_id) && x.created_at > c.created_at && mentionsIn(x.text).includes(author));
}

/** The reply as it is posted: an answer inside a thread names its addressee, unless it already does. */
export function addressReply(c: Pick<SocialComment, "network" | "parent_id" | "author_name">, reply: string): string {
  if (!c.parent_id || reply.trim() === "") return reply;
  if (c.network === "facebook") {
    const name = c.author_name.trim();
    return name === "" || plain(reply).includes(plain(name)) ? reply : `${name}, ${reply}`;
  }
  if (c.network !== "instagram" || !USERNAME.test(c.author_name)) return reply;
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
