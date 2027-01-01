// src/agent/run.ts
import Anthropic from "@anthropic-ai/sdk";
import type { Effort } from "../config";
import { baseLang, tr, unkeep } from "../domain/format";
import type { ChangeSource } from "../domain/types";
import { isPreview } from "../billing/preview";
import { copy } from "../bot/copy";
import { goLiveLine } from "../bot/limit";
import { startProgress } from "../bot/progress";
import { nowText } from "../time";
import { appendMemory, loadMemory, NO_REPLY } from "./memory";
import { commentsOfSet } from "../social/comments-propose";
import { nonBulgarianWords, repairBulgarian } from "./bulgarian";
import { isCommentReplySet } from "./comment-tools";
import { PHOTO_NO_CAPTION, SYSTEM_PROMPT, userMessage, type CorrectionCampaign, type CorrectionComment, type CorrectionIdea } from "./prompt";
import { makeTools, type AgentDeps } from "./tools";

export interface ImageInput {
  data: string; // base64
  media_type: "image/jpeg" | "image/png" | "image/webp" | "image/gif";
}
export interface TurnInput {
  text: string;
  source: Extract<ChangeSource, "text" | "voice" | "photo" | "video">;
  image?: ImageInput;
  mediaId?: string;
  /** The owner's inbound message id (WhatsApp ties its typing indicator to it). */
  replyTo?: string;
}
export interface AgentConfig {
  model: string;
  effort: Effort;
  apiKey?: string;
}

/** Bulk and scheduling cues in BG/EN; image turns are always high. */
const HIGH_CUES = /всички|всичк|процент|%|вдигни|намали|увеличи|all the|every|bulk|raise|increase|lower|reduce|утре|tomorrow|от понеделник|от вторник|от сряда|от четвъртък|от петък|от събота|от неделя|from monday|from tuesday|from wednesday|from thursday|from friday|from saturday|from sunday|next week|следващата седмица|насрочи|schedule|в \d{1,2}[:.]\d{2}|at \d{1,2}(:\d{2})?\s?(am|pm)?\b.*(tomorrow|on )|декември|януари|december|january/i;

export function pickEffort(base: Effort, input: { hasImage: boolean; text: string }): Effort {
  if (base === "high" || input.hasImage) return "high";
  return HIGH_CUES.test(input.text) ? "high" : base;
}

/** Token counts of a turn's last model call, no texts. "cached 0" after a turn with tool calls means the prompt cache is not working. */
function logUsage(u?: { input_tokens: number; output_tokens: number; cache_read_input_tokens: number | null; cache_creation_input_tokens: number | null }): void {
  if (u) console.log(`[agent] last call tokens: cached ${u.cache_read_input_tokens ?? 0}, written ${u.cache_creation_input_tokens ?? 0}, uncached ${u.input_tokens}, output ${u.output_tokens}`);
}

/** One owner message → one agent turn. Never throws; tells the owner on refusal/error. Returns the final text, "refused" or "error". */
export async function runTurn(deps: AgentDeps, input: TurnInput, cfg: AgentConfig, client?: Anthropic): Promise<string> {
  const now = deps.now();
  const venue = await deps.store.getVenue(deps.venueId);
  const memory = await loadMemory(deps.store, deps.venueId, deps.chatRef, now, input.mediaId);
  // The agent is told the owner's own language; the fixed texts below start from Bulgarian or English (baseLang).
  const lang = baseLang(deps.member.lang);
  const held = memory.waiting;
  const correctionComments = memory.correctionFor ? await correctionCommentsOf(deps, memory.correctionFor) : undefined;
  // The memory says what was waiting when each turn ended; the owner may have tapped ✅ or ❌ since. Without this line the model read
  // an applied proposal as still waiting ("the holiday still waits for your ✅" right after the owner applied it).
  const memoryText = memory.text ? `${memory.text}\n${await waitingNow(deps)}` : "";
  const correctionIdea = memory.correctionFor ? await correctionIdeaOf(deps, memory.correctionFor) : undefined;
  const correctionCampaign = memory.correctionFor ? await correctionCampaignOf(deps, memory.correctionFor) : undefined;
  const salesQuestion = await salesQuestionOf(deps, now);
  const text = userMessage({
    venueName: venue.name, slug: venue.slug, nowText: nowText(now, venue.tz), lang: deps.member.lang, role: deps.member.role,
    memory: memoryText, correctionFor: memory.correctionFor, correctionComments, correctionIdea, correctionCampaign, salesQuestion, mediaId: input.mediaId, heldMediaIds: held, text: input.text, source: input.source,
    previewGoLive: isPreview(venue) ? goLiveLine(deps.store.billingConfig, venue.slug, lang) : undefined,
  });
  const content = [
    ...(await heldPhotoUrls(deps, held)).map((url) => ({ type: "image" as const, source: { type: "url" as const, url } })),
    ...(input.image ? [{ type: "image" as const, source: { type: "base64" as const, media_type: input.image.media_type, data: input.image.data } }] : []),
    { type: "text" as const, text },
  ];
  const turnSets = new Set<string>();
  const notes: string[] = [];
  // The pictures make_visual sends to the chat in this turn only (social_post does not repeat them): the next message's proposals show theirs again.
  const sentPhotos = new Set<string>();
  const progress = startProgress({ messenger: deps.messenger, chatRef: deps.chatRef, lang, hasImage: !!input.image || held.length > 0, inReplyTo: input.replyTo });
  // Each tool call updates the status line ("Reading the menu…").
  // Counts what the tools put in the chat (proposals, pictures, concluded messages), so a turn that ends with no words and showed
  // nothing gets a line instead of silence. The status line (progress) uses deps.messenger and is not counted.
  let shown = 0;
  const counting = new Proxy(deps.messenger, {
    get(target, prop) {
      const v = Reflect.get(target, prop, target);
      if (typeof v !== "function") return v;
      if (prop === "send" || prop === "sendProposal" || prop === "sendPhoto" || prop === "conclude") return (...args: unknown[]) => { shown++; return (v as (...a: unknown[]) => unknown).apply(target, args); };
      return v.bind(target);
    },
  });
  /** What the owner wrote: its words are never a slip of the model's. */
  const known = input.text;
  const languageChecked = new Set<string>();
  const tools = makeTools({ ...deps, messenger: counting, correctionFor: memory.correctionFor, source: input.source, turnSets, notes, sentPhotos }).map((t) => {
    const run = t.run as (...args: unknown[]) => ReturnType<typeof t.run>;
    return {
      ...t,
      run: ((...args: unknown[]) => {
        progress.step(t.name);
        // A caption or site text with a Russian or Belarusian word in it goes back to the model once, before the owner sees it. Only
        // once per tool: a text the owner asked for in such a language, or a name, passes the second time. Replies to customers are in
        // the customer's language.
        if (deps.member.lang === "bg" && t.name !== "reply_to_comments" && !languageChecked.has(t.name)) {
          const slips = nonBulgarianWords(JSON.stringify(args[0] ?? ""), known);
          if (slips.length > 0) {
            languageChecked.add(t.name);
            console.log(`[agent] non-Bulgarian words in ${t.name}: ${slips.length}, sent back`);
            return `Nothing was done yet. These words have letters Bulgarian does not have: ${slips.slice(0, 10).join(", ")}. If they were meant to be Bulgarian, call ${t.name} again with them in correct Bulgarian. If the owner asked for that language, or they are a name or a quotation, call it again unchanged.`;
          }
        }
        return run(...args);
      }) as typeof t.run,
    };
  });
  const tag = input.source === "voice" ? "[voice] " : input.source === "photo" ? `[photo media_id: ${input.mediaId ?? "?"}] ` : input.source === "video" ? `[video media_id: ${input.mediaId ?? "?"}] ` : "";
  const about = held.length ? `[about the photos above: media_id ${held.join(", ")}] ` : "";
  const ownerLine = `${tag}${about}${input.text}`.trim();

  // A photo sent without a caption (src/bot/inbound.ts holds it silently first, so an album gathers instead of starting turns).
  const bare = input.source === "photo" && input.text === PHOTO_NO_CAPTION && !!input.mediaId;
  const claimed = input.mediaId ? [...held, input.mediaId] : held;

  const closeOut = async (reply: string, outcome?: string, answered = false) => {
    await progress.stop();
    // A caption-less photo the agent only asked about (no change set this turn) stays held for the owner's answer, like any held photo.
    const keep = bare && answered && turnSets.size === 0;
    // The model's own words are already in the owner's language: sent as written (verbatim). The fixed lines are translated.
    const verbatim = answered && !!reply;
    if (keep && !reply) reply = copy(lang).photoWaiting; // the model said nothing: ask the usual question rather than stay silent
    else if (answered && !reply && shown === 0) reply = copy(lang).noWords; // no words and nothing shown: never leave the owner in silence (a fixed line, translated)
    if (reply) await deps.messenger.send(deps.chatRef, reply, verbatim ? { verbatim: true } : undefined);
    const photos = keep ? { media_ids: [input.mediaId!, ...held], waiting: true } : {};
    const fullOutcome = [outcome, ...notes].filter(Boolean).join("; ") || undefined;
    // The memory holds what the owner read: no keep marker (the messenger removed any the model echoed).
    await appendMemory(deps.store, deps.venueId, deps.chatRef, { at: now.toISOString(), owner: ownerLine, agent: unkeep(reply) || NO_REPLY, outcome: fullOutcome, ...photos }, now, claimed);
  };

  try {
    let anthropic: Anthropic;
    let final: { stop_reason: string | null; content: { type: string; text?: string }[] };
    try {
      anthropic = client ?? new Anthropic(cfg.apiKey ? { apiKey: cfg.apiKey } : undefined);
      const last = await anthropic.beta.messages.toolRunner({
        model: cfg.model,
        max_tokens: 16000,
        max_iterations: 30,
        output_config: { effort: pickEffort(cfg.effort, { hasImage: !!input.image || held.length > 0, text: input.text }) },
        // One tool call at a time: proposals must be sequential and the queue in makeTools expects it.
        tool_choice: { type: "auto", disable_parallel_tool_use: true },
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        // The tools and SYSTEM_PROMPT are the same at every step (and for every venue with the same tools): cached, they cost a tenth
        // to read and do not count toward the input-token rate limit. Anything that varies belongs in the user message, never here.
        system: [{ type: "text", text: SYSTEM_PROMPT, cache_control: { type: "ephemeral" } }],
        // The rest of the turn so far (the message, the menu the agent read) is cached for the turn's next step.
        cache_control: { type: "ephemeral" },
        tools,
        messages: [{ role: "user", content }],
      });
      logUsage(last.usage);
      final = last;
    } catch (e) {
      console.error("[agent] turn failed:", e instanceof Error ? e.message : e);
      await closeOut(tr(lang, "Възникна грешка. Опитайте отново след малко.", "Something went wrong. Please try again in a moment."), "error");
      return "error";
    }

    if (final.stop_reason === "refusal") {
      await closeOut(tr(lang, "Не мога да изпълня това. Опитайте с друга формулировка.", "I can't do that one. Try putting it differently."), "refused");
      return "refused";
    }
    const written = final.content.flatMap((b) => (b.type === "text" && b.text ? [b.text] : [])).join("\n").trim();
    const reply = deps.member.lang === "bg" ? await repairBulgarian(anthropic, cfg.model, written, known) : written;
    await closeOut(reply, await pendingOutcome(deps, turnSets), true);
    return reply;
  } finally {
    await progress.stop(); // also after an unexpected throw, so typing never outlives the turn
  }
}

/**
 * ✏️ on a comment reply set: its comments and the previous drafts, so the owner can type only what changes. Undefined for any
 * other set (menu changes, set_comment_mode) and for a set that is no longer waiting.
 */
async function correctionCommentsOf(deps: AgentDeps, setId: string): Promise<CorrectionComment[] | undefined> {
  const cs = await deps.store.getChangeSet(setId).catch(() => null);
  if (!cs || cs.venue_id !== deps.venueId || cs.status !== "proposed" || !isCommentReplySet(cs)) return undefined;
  const rows = await commentsOfSet(deps.store, cs);
  return cs.changes.flatMap((ch): CorrectionComment[] => {
    if (ch.op !== "social_reply" && ch.op !== "social_moderate") return [];
    const row = (ch.after ?? {}) as Record<string, unknown>;
    const stored = rows.find((r) => r.comment_id === ch.entity_id);
    const action = row.action === "hide" || row.action === "delete" ? row.action : null;
    return [{ id: stored?.id ?? ch.entity_id, network: String(row.network ?? ""), author: String(row.author_name ?? ""), text: String(row.comment_text ?? ""), draft: typeof row.reply_text === "string" ? row.reply_text : null, action }];
  });
}

/** ✏️ on a weekly post idea: its picture, targets and caption, so the owner can say only what changes. Undefined for any other set. */
async function correctionIdeaOf(deps: AgentDeps, setId: string): Promise<CorrectionIdea | undefined> {
  const cs = await deps.store.getChangeSet(setId).catch(() => null);
  if (!cs || cs.venue_id !== deps.venueId || cs.status !== "proposed" || cs.source !== "idea") return undefined;
  const row = cs.changes.find((c) => c.op === "social_post")?.after as Record<string, unknown> | null | undefined;
  if (!row || typeof row.media_id !== "string") return undefined;
  return { mediaId: row.media_id, targets: Array.isArray(row.targets) ? row.targets.map(String) : [], caption: String(row.caption ?? ""), applyAt: cs.apply_at ?? null };
}

/** ✏️ on a campaign: everything propose_campaign needs to write it again. Undefined for any other set. */
async function correctionCampaignOf(deps: AgentDeps, setId: string): Promise<CorrectionCampaign | undefined> {
  const c = await deps.store.findCampaignBySet(setId).catch(() => null);
  if (!c || c.venue_id !== deps.venueId || c.status !== "proposed" || !c.plan) return undefined;
  const posts = c.plan.posts.map(({ date, time, format, headline, kicker, caption, photo_media_id }) => ({ date, time, format, headline, kicker, caption, photo_media_id }));
  return { id: c.id, current: { title_bg: c.title_bg, title_en: c.title_en, starts_on: c.starts_on, ends_on: c.ends_on, offer: c.plan.offer, banner: c.plan.banner, posts } };
}

/** How long after a campaign report a bare "около 20" is read as its answer. */
const SALES_ANSWER_MS = 5 * 86_400_000;

/** The newest campaign report still waiting for the owner's sales answer. A failure (e.g. no table yet) never costs the turn. */
async function salesQuestionOf(deps: AgentDeps, now: Date): Promise<{ id: string; title: string; offer: string } | undefined> {
  if (deps.member.role !== "owner") return undefined;
  const reported = await deps.store.listCampaigns({ venueId: deps.venueId, status: ["reported"], limit: 5 }).catch(() => []);
  const c = reported.find((x) => x.plan?.offer && x.result && x.result.sales === null && now.getTime() - Date.parse(x.updated_at) < SALES_ANSWER_MS);
  return c?.plan?.offer ? { id: c.id, title: c.title_en, offer: c.plan.offer.name_bg } : undefined;
}

/** Every proposal still waiting in this chat (earlier ones first, then this turn's in the order they were made), for the memory line. */
async function pendingOutcome(deps: AgentDeps, turnSets: Set<string>): Promise<string | undefined> {
  const proposed = (await deps.store.listChangeSets(deps.venueId, { status: ["proposed"], limit: 50 })).filter((cs) => cs.chat_ref === deps.chatRef);
  if (proposed.length === 0) return undefined;
  const order = [...turnSets];
  const rank = (id: string) => (turnSets.has(id) ? order.indexOf(id) : -1);
  proposed.sort((a, b) => rank(a.id) - rank(b.id) || a.created_at.localeCompare(b.created_at));
  const names = proposed.map((cs) => unkeep(deps.member.lang === "bg" ? cs.summary_bg : cs.summary_en)).join(" | ");
  return `proposed: ${names} (waiting for the owner's ${proposed.length === 1 ? "decision" : "decisions"})`;
}

/** What is waiting for this chat's decision right now, for the end of the recent conversation. Never throws. */
async function waitingNow(deps: AgentDeps): Promise<string> {
  const proposed = await deps.store.listChangeSets(deps.venueId, { status: ["proposed"], limit: 50 }).catch(() => null);
  if (!proposed) return "";
  const mine = proposed.filter((cs) => cs.chat_ref === deps.chatRef);
  if (mine.length === 0) return "Now: no proposal is waiting for a decision. Every proposal above was applied, cancelled or expired since; never say one still waits for ✅.";
  return `Now waiting for the owner's decision: ${mine.map((cs) => unkeep(deps.member.lang === "bg" ? cs.summary_bg : cs.summary_en)).join(" | ")}. Any other proposal above was applied, cancelled or expired since.`;
}

/** Public https addresses of the held photos, for Claude to fetch. Photos without one (offline storage) are only named by id in the text. */
async function heldPhotoUrls(deps: AgentDeps, ids: string[]): Promise<string[]> {
  const urls: string[] = [];
  for (const id of ids) {
    const m = await deps.store.getMedia(id).catch(() => null);
    if (m && m.venue_id === deps.venueId && /^https:\/\//.test(m.public_url)) urls.push(m.public_url);
  }
  return urls;
}
