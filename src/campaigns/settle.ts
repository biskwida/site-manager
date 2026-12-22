// src/campaigns/settle.ts
// A campaign follows its main change set. Wherever that set is decided (chat, dashboard, an undo, the expiry), settleCampaign brings the
// campaign in line: ✅ schedules the posts, ❌ closes it, taking the offer back stops the posts that are still to come. The chat calls it
// right after the tap; the tick calls it for every open campaign, so a decision made elsewhere or cut short is picked up too.
// Each move is one conditional update (claimCampaign), so two callers never do it twice.
import type { DecisionResult } from "../bot/approvals";
import { copy } from "../bot/copy";
import type { Messenger } from "../bot/messenger";
import { baseLang, tr } from "../domain/format";
import type { Change, ChangeSet, Lang, Venue } from "../domain/types";
import type { Store } from "../store/types";
import { formatDate, formatDateTime, localDate, zonedToIso } from "../time";
import type { Campaign, CampaignPlan, CampaignStatus, PlannedPost } from "./types";

export interface SettleDeps {
  store: Store;
  messenger: Messenger | null;
  now: Date;
}

/** Posts an approved campaign still misses are only filled in this long after its last change: until then the tap itself is at work. */
const HEAL_AFTER_MS = 10 * 60_000;

/** When the post goes out: its own time, right away when that passed earlier today, null when its day is over. */
function postTime(p: PlannedPost, tz: string, now: Date): string | null {
  const at = zonedToIso(p.date, p.time, tz);
  if (Date.parse(at) > now.getTime()) return at;
  return p.date === localDate(now, tz) ? now.toISOString() : null;
}

/** Schedules every post that has no change set yet. A post is known by its picture, so a run cut short is continued without doubles. */
async function schedulePosts(d: SettleDeps, c: Campaign, main: ChangeSet, tz: string): Promise<CampaignPlan | null> {
  if (!c.plan) return null;
  const made = new Map<string, string>();
  for (const cs of await d.store.listChangeSets(c.venue_id, { limit: 200 })) if (cs.source === "campaign") for (const ch of cs.changes) if (ch.op === "social_post") made.set(ch.entity_id, cs.id);
  const nowIso = d.now.toISOString();
  const posts: PlannedPost[] = [];
  for (const p of c.plan.posts) {
    let setId = p.set_id ?? made.get(p.media_id) ?? null;
    const at = setId ? null : postTime(p, tz, d.now);
    if (at) {
      const change: Change = { position: 0, op: "social_post", entity: "social_post", entity_id: p.media_id, before: null, after: p.row as unknown as Change["after"] };
      const day = { bg: formatDate(p.date, "bg"), en: formatDate(p.date, "en") };
      const cs = await d.store.createChangeSet({
        venue_id: c.venue_id, chat_ref: main.chat_ref,
        summary_bg: `Публикация за ${c.title_bg} (${day.bg})`, summary_en: `Post for ${c.title_en} (${day.en})`,
        preview_bg: `• Публикация за ${c.title_bg}: ${p.caption}`, preview_en: `• Post for ${c.title_en}: ${p.caption}`,
        source: "campaign", status: "scheduled", apply_at: at, changes: [change],
      });
      setId = cs.id;
      // The owner approved the dates a moment ago: no "will be applied tomorrow" note for every post.
      await d.store.updateChangeSet(cs.id, { decided_at: nowIso, reminded_at: nowIso });
    }
    posts.push({ ...p, set_id: setId });
  }
  const plan = { ...c.plan, posts };
  await d.store.updateCampaign(c.id, { plan });
  return plan;
}

/** Cancels the campaign's posts that have not gone out; returns how many. */
async function stopPosts(d: SettleDeps, c: Campaign): Promise<number> {
  let n = 0;
  for (const p of c.plan?.posts ?? []) {
    const cs = p.set_id ? await d.store.getChangeSet(p.set_id).catch(() => null) : null;
    if (cs?.status !== "scheduled") continue;
    await d.store.updateChangeSet(cs.id, { status: "cancelled", decided_at: d.now.toISOString() });
    n++;
  }
  return n;
}

export interface Settled {
  to: CampaignStatus;
  /** Scheduled posts (after ✅). */
  posts: PlannedPost[];
  /** Posts cancelled (the campaign was stopped). */
  stopped: number;
}

/** Brings one campaign in line with its main change set; null when nothing changed. */
export async function settleCampaign(d: SettleDeps, c: Campaign): Promise<Settled | null> {
  if (!c.main_set_id || (c.status !== "proposed" && c.status !== "approved")) return null;
  const main = await d.store.getChangeSet(c.main_set_id);
  const on = main.status === "scheduled" || main.status === "applied";
  if (c.status === "proposed") {
    if (main.status === "proposed") return null;
    const to: CampaignStatus = on ? "approved" : main.status === "expired" ? "expired" : main.status === "reverted" ? "cancelled" : "declined";
    if (!(await d.store.claimCampaign(c.id, "proposed", to))) return null;
    if (!on) return { to, posts: [], stopped: 0 };
    const plan = await schedulePosts(d, c, main, (await d.store.getVenue(c.venue_id)).tz);
    return { to, posts: (plan?.posts ?? []).filter((p) => p.set_id), stopped: 0 };
  }
  if (on) {
    const missing = c.plan?.posts.some((p) => p.set_id === null && p.date >= localDate(d.now, "UTC"));
    if (missing && d.now.getTime() - Date.parse(c.updated_at) > HEAL_AFTER_MS) await schedulePosts(d, c, main, (await d.store.getVenue(c.venue_id)).tz);
    return null;
  }
  if (!(await d.store.claimCampaign(c.id, "approved", "cancelled"))) return null;
  const stopped = await stopPosts(d, c);
  if (stopped > 0 && d.messenger && main.chat_ref) {
    const lang = baseLang((await d.store.findMember(main.chat_ref))?.lang ?? "bg");
    await d.messenger.send(main.chat_ref, stoppedLine(c, stopped, lang), { proactive: true });
  }
  return { to: "cancelled", posts: [], stopped };
}

export function stoppedLine(c: Pick<Campaign, "title_bg" | "title_en">, posts: number, lang: Lang): string {
  return tr(lang, `🛑 Кампанията „${c.title_bg}“ е спряна. Отменени публикации: ${posts}.`, `🛑 The campaign “${c.title_en}” is stopped. Posts cancelled: ${posts}.`);
}

/** The tick: every open campaign (one venue's on the per-webhook tick). One failure never stops the others. */
export async function settleOpenCampaigns(d: SettleDeps, venueId?: string): Promise<void> {
  for (const c of await d.store.listCampaigns({ venueId, status: ["proposed", "approved"], limit: 500 })) {
    try {
      await settleCampaign(d, c);
    } catch (e) {
      console.error(`[campaigns] settling ${c.id} failed:`, e instanceof Error ? e.name : "error");
    }
  }
}

/** Stops an approved campaign on the owner's word: what is still to come is cancelled; a live offer needs an undo of the main set. */
export async function stopCampaign(d: SettleDeps, c: Campaign): Promise<{ posts: number; live_set_id: string | null }> {
  if (!(await d.store.claimCampaign(c.id, "approved", "cancelled"))) return { posts: 0, live_set_id: null };
  const posts = await stopPosts(d, c);
  const main = c.main_set_id ? await d.store.getChangeSet(c.main_set_id).catch(() => null) : null;
  if (main?.status === "scheduled") await d.store.updateChangeSet(main.id, { status: "cancelled", decided_at: d.now.toISOString() });
  return { posts, live_set_id: main?.status === "applied" && main.changes.length > 0 ? main.id : null };
}

/** ✅ or ❌ on a campaign proposal in the chat (handleDecision has checked the tapper and that the set still waits). */
export async function decideCampaign(d: SettleDeps, cs: ChangeSet, venue: Pick<Venue, "tz">, lang: Lang, decision: "apply" | "cancel"): Promise<DecisionResult> {
  const c = copy(lang);
  const nowIso = d.now.toISOString();
  const conclude = (line: string, toast = line): DecisionResult => ({ edit: { full: `${lang === "bg" ? cs.preview_bg : cs.preview_en}\n\n${line}`, short: line }, toast });
  if (decision === "cancel") await d.store.cancelChangeSet(cs.id, nowIso);
  else if (cs.apply_at && Date.parse(cs.apply_at) > d.now.getTime()) await d.store.updateChangeSet(cs.id, { status: "scheduled", decided_at: nowIso });
  else await d.store.applyChangeSet(cs.id, nowIso);
  const campaign = await d.store.findCampaignBySet(cs.id);
  const settled = campaign ? await settleCampaign({ ...d, messenger: null }, campaign) : null;
  const status = (await d.store.getChangeSet(cs.id)).status;
  // Someone else's tap won, or the campaign moved on to a newer version.
  if (!campaign || !settled) return conclude(c.status[status]);
  if (settled.to === "declined") return conclude(tr(lang, "❌ Добре, без тази кампания. Няма да я предлагам пак тази година.", "❌ Fine, not this one. I won't bring it up again this year."), c.cancelled);
  const lines = [tr(lang, "✅ Кампанията е готова.", "✅ The campaign is set.")];
  if (cs.changes.length > 0) {
    lines.push(status === "scheduled" && cs.apply_at
      ? tr(lang, `В сайта: на ${formatDateTime(cs.apply_at, lang, venue.tz)}.`, `On the site: ${formatDateTime(cs.apply_at, lang, venue.tz)}.`)
      : tr(lang, "В сайта: от сега.", "On the site: from now."));
  }
  if (settled.posts.length > 0) lines.push(`${tr(lang, "Насрочени публикации", "Scheduled posts")}: ${settled.posts.map((p) => formatDate(p.date, lang)).join(", ")}.`);
  lines.push(tr(lang, "Ако нещо се промени, напишете „спри кампанията“. След края ще ви кажа как е минала.", 'If plans change, write "stop the campaign". When it is over I will tell you how it went.'));
  return conclude(lines.join("\n"), lines[0]);
}
