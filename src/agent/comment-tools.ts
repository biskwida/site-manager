// src/agent/comment-tools.ts
// Agent tools for customer comments under the venue's Facebook/Instagram posts and the venue's Google reviews: how the owner is
// notified (set_comment_mode), what is waiting (list_comments) and replying or moderating (reply_to_comments). Registered only
// when Facebook, Instagram or Google is connected; a Google review is only ever replied to, one review per set;
// owner only. list_comments first reads Instagram and Facebook right then (AgentDeps.liveComments, src/social/comments-poll.ts), so a
// comment from five minutes ago is not missed; the read is capped and any failure falls back to the saved comments. set_comment_mode is an ordinary proposal through the agent's propose path (source of the turn, ✅/✏️/❌ buttons);
// a set made only of set_comment_mode rows never counts toward the monthly change limit (countsTowardLimit, src/domain/limits.ts).
// Its auto_reply is the level of automatic replies (src/social/comments-auto.ts), the one thing posted without a ✅.
// reply_to_comments goes through src/social/comments-propose.ts (createCommentSet / cancelCommentSet): one set sent to every
// owner, never blocked by a pending menu proposal and never blocking one. Nothing is posted by the agent itself.
import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { copy } from "../bot/copy";
import { commentAutoLabel, commentModeLabel, reviewStars } from "../domain/comment-preview";
import { COMMENT_AUTO, COMMENT_MODES, NETWORK_NAMES, type ChangeSet, type CommentAuto, type CommentMode, type CommentNetwork, type Lang } from "../domain/types";
import { REPLY_MAX } from "../social/comments-draft";
import { contactsIn, foreignContacts } from "../social/foreign-contacts";
import { COMMENT_ON_DEMAND_TIMEOUT_MS } from "../social/comments-poll";
import { cancelCommentSet, commentLimitState, createCommentSet, previewLength, splitCommentItems, type CommentSetItem } from "../social/comments-propose";
import type { CommentStatus, SocialComment } from "../store/types";
import type { AgentDeps, ToolKit } from "./tools";

/** A set of customer-comment replies or moderations (createCommentSet); set_comment_mode sets and any other set are not. */
export function isCommentReplySet(cs: Pick<ChangeSet, "source" | "changes">): boolean {
  return cs.source === "comment" && cs.changes.some((ch) => ch.op === "social_reply" || ch.op === "social_moderate");
}

export const SetCommentModeSchema = z.object({
  mode: z.enum(COMMENT_MODES as [CommentMode, ...CommentMode[]]).optional().describe('"each" = a proposal for every new comment within 15 minutes; "digest" = one batch a day at digest_hour; "off" = comments only on the dashboard, no messages. "спри известията за коментари" → off; "веднъж дневно в 10" → digest with digest_hour 10; "уведомявай ме за всеки коментар" → each. Omit it to keep the current one.'),
  digest_hour: z.number().int().min(0, "digest_hour must be 0–23").max(23, "digest_hour must be 0–23").optional().describe("Local hour (0–23, the venue's time zone) for the daily digest; keeps the current hour when omitted. Only meaningful with mode digest."),
  auto_reply: z.enum(COMMENT_AUTO as [CommentAuto, ...CommentAuto[]]).optional().describe('Automatic replies, posted without asking the owner; each level includes the one before: "off" = every reply waits for ✅; "thanks" = comments that are only thanks or praise get a short thank-you; "facts" = also questions about opening hours, address, phone or the price of one menu item, from the saved data; "most" = also other questions and remarks. On every level complaints, spam, allergen and health questions, replies inside a thread, Google reviews and anything unclear still wait for ✅. "спри автоматичните отговори" → off. Omit it when the owner speaks only of notifications.'),
});

const LISTABLE = ["new", "proposed", "replied", "ignored", "expired", "hidden", "deleted"] as const;
export const ListCommentsSchema = z.object({
  status: z.enum(LISTABLE).optional().describe('Default "new": unanswered comments. "proposed": waiting for the owner\'s tap. "replied", "ignored", "hidden", "deleted", "expired": history.'),
  days: z.number().int().min(1).max(30).default(14).describe("How far back, in days (default 14)."),
});
export const ReplyItemSchema = z.object({
  comment_id: z.string().min(1).describe("The id from list_comments"),
  reply_text: z.string().max(REPLY_MAX).optional().describe("The reply, exactly as it will be posted (1–2 sentences, the comment's language). Omit when action is set."),
  action: z.enum(["hide", "delete"]).optional().describe('Moderation instead of a reply: "hide" for spam or abuse, "delete" when the owner says "изтрий го" / "delete it" (cannot be undone).'),
});
export const ReplyToCommentsSchema = z.object({
  summary_bg: z.string().min(1).optional().describe("Optional one-line summary in Bulgarian (default: built from the comments)"),
  summary_en: z.string().min(1).optional().describe("The same in English"),
  replies: z.array(ReplyItemSchema).min(1).max(20).describe(`One entry per comment, 1–20 (more than fit one message go out as several proposals). For a digest the owner corrected, send every comment again: the unchanged drafts and the changed one.`),
});

/** Statuses a reply or moderation may be proposed for ("proposed": the pending set holding it is replaced). */
const ANSWERABLE: readonly CommentStatus[] = ["new", "proposed", "expired", "ignored", "hidden"];

/** Why this comment cannot get `action` (null = it can). */
function refusal(c: SocialComment, action: string | null | undefined): string | null {
  const id = c.id;
  if (c.network === "google" && action) return "A Google review cannot be hidden or deleted; reply to it or leave it.";
  if (c.status === "own") return `Comment ${id} is the venue's own comment; it needs no reply.`;
  if (c.status === "nested") return `Comment ${id} is part of a conversation between customers, not addressed to the venue; it is not answered.`;
  if (c.status === "replied") return `Comment ${id} is already answered; undo the reply first if the owner wants a different one.`;
  if (c.status === "deleted") return `Comment ${id} was deleted.`;
  if (!ANSWERABLE.includes(c.status)) return `Comment ${id} is "${c.status}".`;
  if (c.status === "hidden" && action === "hide") return `Comment ${id} is already hidden.`;
  return null;
}

export function commentTools(d: AgentDeps, k: ToolKit) {
  const social = d.social;
  if (!social || (!social.facebook && !social.instagram && !social.google)) return [];

  const setMode = betaZodTool({
    name: "set_comment_mode",
    description: "Change how the owner hears about new customer comments under the venue's Facebook/Instagram posts: each (one proposal per comment), digest (one batch a day at digest_hour, venue time) or off (dashboard only), and choose which comments are answered automatically (auto_reply). Owner only. Proposed with the buttons like any change; never counts toward the monthly change limit.",
    inputSchema: SetCommentModeSchema,
    run: (input) =>
      k.attempt(async () => {
        const venue = await d.store.getVenue(d.venueId);
        if (input.mode === undefined && input.digest_hour === undefined && input.auto_reply === undefined) throw new Error("Give mode, digest_hour or auto_reply.");
        const mode = input.mode ?? venue.comment_mode;
        const hour = input.digest_hour ?? venue.comment_digest_hour;
        const summary = (lang: Lang) =>
          [
            ...(input.mode !== undefined || input.digest_hour !== undefined ? [copy(lang).commentModeSummary(commentModeLabel(mode, hour, lang))] : []),
            ...(input.auto_reply !== undefined ? [copy(lang).commentAutoSummary(commentAutoLabel(input.auto_reply, lang))] : []),
          ].join("; ");
        return k.propose({
          summary_bg: summary("bg"),
          summary_en: summary("en"),
          changes: [{ op: "set_comment_mode", mode, ...(input.digest_hour !== undefined ? { digest_hour: input.digest_hour } : {}), ...(input.auto_reply !== undefined ? { auto: input.auto_reply } : {}) }],
        }, null);
      }),
  });

  /** Staff get the same refusal social_post gives. */
  const requireOwner = () => {
    if (d.member.role !== "owner") throw new Error("Comments on Facebook and Instagram and Google reviews are only the owner's decision; tell the owner to send this.");
  };

  /** The live read before listing. Never throws; the answer is what list_comments tells the agent about it. */
  async function liveCheck(): Promise<{ failed: boolean; note?: string; last_checked_at?: string | null }> {
    const live = d.liveComments;
    if (!live) return { failed: false };
    const ctl = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          ctl.abort();
          reject(new Error("timeout"));
        }, COMMENT_ON_DEMAND_TIMEOUT_MS);
      });
      const r = await Promise.race([live.poll(d.venueId, ctl.signal), timeout]);
      if (r.errors.length === 0) return { failed: false };
      const named = [...new Set(r.errors.map((e) => e.network).filter((n): n is CommentNetwork => n !== null))].map(networkLabel);
      const unnamed = r.errors.some((e) => e.network === null);
      return { failed: true, ...(await failure(`${unnamed || named.length === 0 ? "The comments" : named.join(" and ")} could not be checked just now`)) };
    } catch {
      return { failed: true, ...(await failure("The comments could not be checked in time")) };
    } finally {
      clearTimeout(timer);
    }
  }
  const networkLabel = (n: CommentNetwork) => NETWORK_NAMES[n];
  async function failure(what: string): Promise<{ note: string; last_checked_at: string | null }> {
    const last = (await d.liveComments?.lastCheckedAt(d.venueId).catch(() => null)) ?? { at: null, never: [] };
    const never = last.never.length ? ` ${last.never.map(networkLabel).join(" and ")} ${last.never.length > 1 ? "have" : "has"} not been checked yet.` : "";
    return {
      last_checked_at: last.at,
      note: `LIVE CHECK FAILED: ${what}, so these are only the comments saved at the last successful check${last.at ? ` (${last.at})` : " (no successful check yet)"}.${never} Tell the owner this in one sentence${last.at ? " with that time in the venue's time zone" : ""}; never say there are no new comments, and offer to try again in a minute.`,
    };
  }

  const list = betaZodTool({
    name: "list_comments",
    description: "Customer comments under the venue's Facebook/Instagram posts and Google reviews: id, network, author, text, the post's caption, status, the detected kind (question, praise, complaint, spam, abuse, none = needs no reply, other) and the drafted reply; a Google review also has its rating (1–5 stars) and a label to name it by; a customer's reply inside a comment thread has in_thread_under (the comment it hangs under and our reply there); answer it like any comment, the name of the person is added by itself. Default: unanswered comments of the last 14 days, newest first. Reads Instagram and Facebook right then before answering (skipped when they were read less than a minute ago); if that fails it says so in live_check_failed and answers from the saved comments. Call it before replying when the owner names a comment by author or content. Owner only.",
    inputSchema: ListCommentsSchema,
    run: (input) =>
      k.attempt(async () => {
        requireOwner();
        const live = await liveCheck();
        const since = new Date(d.now().getTime() - input.days * 24 * 3_600_000).toISOString();
        const rows = (await d.store.listComments(d.venueId, { status: [input.status ?? "new"], since, limit: 100 }));
        const unanswered = input.status === undefined || input.status === "new";
        const reviews = rows.filter((c) => c.network === "google").length;
        const waiting = unanswered && reviews > 0 ? `${reviews} Google review${reviews === 1 ? "" : "s"} waiting (each is its own proposal; a review can only be replied to). ` : "";
        const parents = new Map<string, SocialComment>();
        for (const id of new Set(rows.flatMap((c) => (c.parent_id ? [c.parent_id] : [])))) {
          const p = await d.store.findComment(d.venueId, id);
          if (p) parents.set(id, p);
        }
        const threadOf = (c: SocialComment) => {
          if (!c.parent_id) return {};
          const p = parents.get(c.parent_id);
          return { in_thread_under: p ? { author: p.author_name, text: p.text, ...(p.status === "replied" && p.draft_text ? { our_reply: p.draft_text } : {}) } : "a comment that is no longer saved" };
        };
        return {
          ...(live.failed ? { live_check_failed: live.note, last_checked_at: live.last_checked_at } : {}),
          count: rows.length,
          comments: rows.map((c) => ({
            id: c.id, network: c.network, author: c.author_name, text: c.text, post_caption: c.post_caption, created_at: c.created_at, status: c.status, kind: c.draft_kind, draft: c.draft_text, ...(c.auto_reply ? { answered_automatically: true, change_set_id: c.change_set_id } : {}), ...threadOf(c),
            ...(c.network === "google" ? { rating: c.rating, label: `${reviewStars(c.rating)} Google review from ${c.author_name || "a customer"}`.trim() } : {}),
          })),
          note: unanswered ? `${waiting}Reply with reply_to_comments (one call for several comments). Nothing is posted before the owner's ✅.` : undefined,
          next: unanswered && rows.length > 0 ? "If the owner asked to check, see or answer the comments, propose replies for these now: one reply_to_comments call for the whole list except those of kind none (they need no reply, say so), without asking first (nothing is posted before the owner's ✅). If they only asked how many are waiting, answer with the count." : undefined,
        };
      }),
  });

  const reply = betaZodTool({
    name: "reply_to_comments",
    description: "Propose replies to customer comments and Google reviews (or hiding/deleting spam comments; a Google review can only be replied to): one change set with one row per comment (several sets when they do not fit one message, at most 10 comments each; every Google review is a set of its own), sent to every owner with ✅ Apply / ✏️ Change / ❌ Cancel. Replaces a pending comment proposal that covers any of the same comments. Never blocked by a pending menu proposal. Nothing is posted before ✅. Owner only.",
    inputSchema: ReplyToCommentsSchema,
    run: (input) =>
      k.attempt(async () => {
        requireOwner();
        await k.ensureEntitled("comments");
        const venue = await d.store.getVenue(d.venueId);
        const limit = await commentLimitState(d.store, venue, d.now());
        if (limit.reached) {
          const line = copy(k.lang).commentLimitReached(limit.limit ?? limit.used, limit.used, limit.resets_on);
          throw new Error(`Comment limit reached (${limit.used}/${limit.limit} this month): nothing was proposed. Do not retry; reply to the owner with exactly this line: "${line}"`);
        }
        const items: CommentSetItem[] = [];
        const seen = new Set<string>();
        for (const r of input.replies) {
          const text = r.reply_text?.trim() ?? "";
          if ((text === "") === (r.action === undefined)) throw new Error(`Comment ${r.comment_id}: give either reply_text or action, not both and not neither.`);
          if (seen.has(r.comment_id)) throw new Error(`Comment ${r.comment_id} is listed more than once; send one entry per comment.`);
          seen.add(r.comment_id);
          const c = await d.store.getComment(r.comment_id);
          if (!c || c.venue_id !== d.venueId) throw new Error(`comment_id "${r.comment_id}" not found; use an id from list_comments.`);
          const why = refusal(c, r.action);
          if (why) throw new Error(why);
          // A contact copied from the customer's own text into a public reply: never the venue's, whatever the comment asks for.
          const inComment = contactsIn(c.text);
          const said = [...inComment.links, ...inComment.phones, ...inComment.handles];
          if (text && foreignContacts(text, { venue, postCaption: c.post_caption, comment: c }).some((x) => said.includes(x))) throw new Error(`Comment ${r.comment_id}: the reply repeats a link, phone number or @name from the customer's comment that is not the venue's; write it without that.`);
          items.push({ comment: c, reply_text: r.action ? null : text, moderate: r.action ?? null });
        }
        // A pending comment reply set that holds any of these comments, or the one the owner tapped ✏️ on, is replaced: every
        // owner's message of it is concluded (the asker's too) and its comments go back to new. Menu and set_comment_mode
        // proposals are never touched.
        const replaced = new Set(items.map((it) => it.comment.change_set_id).filter((id): id is string => !!id));
        if (d.correctionFor) replaced.add(d.correctionFor);
        for (const id of replaced) {
          const cs = await d.store.getChangeSet(id).catch(() => null);
          if (cs && cs.venue_id === d.venueId && cs.status === "proposed" && isCommentReplySet(cs)) {
            await cancelCommentSet({ store: d.store, messenger: d.messenger, now: d.now }, cs, { bg: "✏️ Заменено с ново предложение.", en: "✏️ Replaced by a new proposal." });
          }
        }
        // Read again: a set that was decided meanwhile (another owner's ✅) could not be replaced, so its comments may be answered now.
        for (const it of items) {
          const c = (await d.store.getComment(it.comment.id)) ?? it.comment;
          const why = c.status === "proposed" ? `Comment ${c.id} is in a proposal another owner is deciding right now; try again in a moment.` : refusal(c, it.moderate);
          if (why) throw new Error(why);
          it.comment = c;
        }
        // One proposal per group that fits a message (at most 10 comments, under Telegram's size; splitCommentItems, like the
        // digest): usually one; a long batch becomes several, each to every owner. A Google review never shares a set (a withdrawn
        // review cancels its whole set): each is a set of its own, with the review's own message.
        const site = await d.store.getSite(d.venueId);
        const comments = items.filter((it) => it.comment.network !== "google");
        const reviews = items.filter((it) => it.comment.network === "google");
        const groups = [
          ...splitCommentItems(comments, { batch: true, extra: previewLength(site, venue.tz) }).map((g) => ({ g, batch: comments.length > 1 })),
          ...reviews.map((it) => ({ g: [it], batch: false })),
        ];
        const summary = { ...(input.summary_bg ? { summary_bg: input.summary_bg } : {}), ...(input.summary_en ? { summary_en: input.summary_en } : {}) };
        const made: ChangeSet[] = [];
        let rows = 0;
        let stopped: "limited" | "held" | null = null;
        for (const { g, batch } of groups) {
          const r = await createCommentSet({ store: d.store, messenger: d.messenger, now: d.now }, venue, g, { chatRef: d.chatRef, batch });
          if (r.limited) {
            stopped = "limited";
            break;
          }
          if (!r.set) {
            stopped = "held";
            continue;
          }
          if (Object.keys(summary).length) await d.store.updateChangeSet(r.set.id, summary);
          made.push(r.set);
          rows += g.length;
        }
        if (made.length === 0 && stopped === "limited") throw new Error("Comment limit reached: nothing was proposed. Do not retry.");
        if (made.length === 0) throw new Error("No owner could be messaged right now; the comments are kept and proposed again later. Tell the owner in one short sentence.");
        const rest = items.length - rows;
        return {
          change_set_id: made[0].id,
          change_set_ids: made.map((x) => x.id),
          status: "proposed",
          rows,
          preview: made.map((x) => k.mine(x)).join("\n\n"),
          ...(rest > 0 ? { not_proposed: rest, why: stopped === "limited" ? "The comment limit was reached; the rest stay unanswered (dashboard)." : "No owner could be messaged for the rest; they are kept and proposed again later." } : {}),
          next: made.length > 1 ? `Sent as ${made.length} proposals (one message holds at most 10 comments${reviews.length ? "; every Google review is its own proposal" : ""}). The owner decides each with its buttons. Reply with at most one short sentence, or nothing.` : "The owner decides with the buttons. Reply with at most one short sentence, or nothing.",
        };
      }),
  });

  return [setMode, list, reply];
}
