// src/agent/tools.ts
import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import type { Messenger } from "../bot/messenger";
import { publicUrl } from "../bot/links";
import type { ShopifyClient } from "../destinations/shopify-client";
import type { WpApi } from "../destinations/wp-core-client";
import { isHoursChange } from "../destinations/google";
import type { GoogleConfig } from "../destinations/google-api";
import { formatGooglePeriods } from "../destinations/google-hours";
import { allergenName, allergenWarnings, suggestAllergens } from "../domain/allergens";
import { isIso, planChanges, undoChanges, type PlanContext } from "../domain/changes";
import { isSoldOut, visibleItems } from "../domain/effective";
import { baseLang, categoryName, tr, unkeep } from "../domain/format";
import { closingToday, nextOpening, todayStatus } from "../domain/hours";
import { renderPreview } from "../domain/preview";
import { bulkPrices } from "../domain/pricing";
import { cannotUndo, type ChangeOp, type ChangeSet, type ChangeSource, type Lang, type Member, type SiteState } from "../domain/types";
import type { Store } from "../store/types";
import { formatDateTime, nowText } from "../time";
import { copy } from "../bot/copy";
import { previewRefusalLine, usageLine } from "../bot/limit";
import { changeUsage, isSoldOutOnly } from "../store/usage";
import { countsTowardLimit } from "../domain/limits";
import { billingUrl, effectiveLimit, entitlement } from "../billing/entitlements";
import type { Feature } from "../billing/plans";
import { PREVIEW_CHANGE_LIMIT } from "../billing/preview";
import { BulkSchema, CancelSchema, CheckAllergensSchema, ListSchema, ProposeSchema, ScheduleSchema, UndoSchema, type ChangeInput } from "./tool-schemas";
import { menuImportTools } from "./menu-import-tools";
import type { MenuReader, RawFile } from "../menu-import/reader";
import { campaignTools } from "./campaign-tools";
import { settleCampaign } from "../campaigns/settle";
import type { CardProps } from "../visual/card";
import { boostTools, type InstagramAccess } from "./boost-tools";
import { commentTools, isCommentReplySet } from "./comment-tools";
import { socialTools } from "./social-tools";
import type { ConnectLink } from "../connect-link";
import { connectTools, shopifyConnectTools } from "./connect-tools";
import { visualTools } from "./visual-tools";
import type { LiveComments } from "../social/comments-poll";
import type { Moderator } from "../server/moderation";
import type { VisualClient } from "../visual/client";
import { shopifyTools } from "./shopify-tools";
import { wpTools } from "./wp-tools";
import { siteConnectTools, type WebsiteConnector } from "./site-connect-tools";

export interface AgentDeps {
  store: Store;
  venueId: string;
  chatRef: string;
  member: Member;
  messenger: Messenger;
  now: () => Date;
  /** Deployment URL without a trailing slash, for public links. */
  baseUrl: string;
  /** From the ✏️ Change button: the proposal the next propose_changes/schedule_changes replaces. */
  correctionFor?: string | null;
  /** How this turn arrived; recorded on the change set. Default "text". */
  source?: ChangeSource;
  /** The venue's WordPress site, when connected (Task 6 registers the wp_* tools). */
  wordpress?: WpApi | null;
  /** "Send me your link": inspects the owner's existing site and makes the WordPress approve link; registers connect_website. */
  websites?: WebsiteConnector | null;
  /** The venue's Shopify store, when connected (registers the shopify_* tools). */
  shopify?: ShopifyClient | null;
  /** Claudia's Shopify app id, for the link that switches her banner on in the theme; null/absent = no link is offered. */
  shopifyClientId?: string | null;
  /** This deployment can connect a Shopify store (shopifyAvailability): registers connect_shopify. */
  shopifyConnect?: boolean;
  /** Makes the link that connects one account (src/connect-link.ts); absent = neither connect tool is registered. */
  connectLink?: ConnectLink | null;
  /** Connected networks (socialConnections): Facebook or Instagram registers social_post; any of the three registers the comment tools. `google` absent = not connected. */
  social?: { facebook: boolean; instagram: boolean; google?: boolean } | null;
  /** Which accounts this deployment can connect by a link from the chat (socialAvailability); registers connect_social when either is true. */
  socialConnect?: { facebook: boolean; instagram: boolean } | null;
  /** Reads Instagram and Facebook comments right now (list_comments runs it first); absent = list_comments answers from the saved comments only. */
  liveComments?: LiveComments | null;
  /** The venue's Instagram account for propose_boost's follower and post numbers; absent, null or resolving null = those inputs are missing. */
  instagramInsights?: ((venueId: string) => Promise<InstagramAccess | null>) | null;
  /** Outbound HTTP for reading the owner's photo (social_post reads it for Instagram's 4:5..1.91:1 check and to make the 9:16 story picture) and for OpenStreetMap (propose_boost's surroundings); default the global fetch. */
  fetch?: typeof fetch;
  /** The picture service (photo → Instagram picture); registers make_visual when present. */
  visual?: VisualClient | null;
  /** Draws a card with words (src/visual/card.tsx) for the campaign posts; absent = the venue has no campaign tools. */
  renderCard?: ((props: CardProps) => Promise<Uint8Array>) | null;
  /** Reads a menu from a link, a QR code, a PDF or photos (src/menu-import); registers import_menu. */
  menuReader?: MenuReader | null;
  /** The PDF the owner sent with this message; it is kept for this turn only. */
  menuFile?: RawFile | null;
  /** The check of new texts before they are proposed (src/server/moderation.ts); absent = none (tests, the agent lab). */
  moderate?: Moderator;
  /** Extra lines for this turn's memory (e.g. the media ids of pictures made), so later messages can refer to them. */
  notes?: string[];
  /** Ids of the change sets this turn created (filled by the tools). One owner message may hold several tasks, so its own proposals never block each other. */
  turnSets?: Set<string>;
  /** URLs of the pictures make_visual sent to the owner's chat in this turn, so social_post does not send one again (it sends every other picture of its own proposal and records none). run.ts starts an empty set each turn. */
  sentPhotos?: Set<string>;
}

/** AgentDeps as the tools use them: makeTools gives them the turn's set of sent pictures (an empty one when the caller passes none). */
export type ToolDeps = AgentDeps & { sentPhotos: Set<string> };

/** The store as the tools see it: every change set they create is recorded in `created`. Other methods pass through, bound to the real store. */
function recordingStore(store: Store, created: Set<string>): Store {
  return new Proxy(store, {
    get(target, prop) {
      if (prop === "createChangeSet") {
        return async (...args: Parameters<Store["createChangeSet"]>) => {
          const cs = await target.createChangeSet(...args);
          created.add(cs.id);
          return cs;
        };
      }
      const v = Reflect.get(target, prop, target);
      return typeof v === "function" ? v.bind(target) : v;
    },
  });
}

const STAFF_OPS = new Set<ChangeOp["op"]>(["set_sold_out", "add_item"]);

export function requireRole(member: Member, ops: ChangeOp[]): void {
  if (member.role === "owner") return;
  for (const op of ops) {
    const ok = STAFF_OPS.has(op.op) && (op.op !== "add_item" || op.item.is_special);
    if (!ok) throw new Error(`"${op.op}" is only the owner's decision; staff may mark items sold out and add today's specials. Tell the owner to send this change.`);
  }
}

/** Model-supplied ISO instant → canonical UTC ("…Z"), so stored values compare as strings; anything invalid stays as-is for validateChange to report. */
function canonical(x: string | null): string | null {
  return x !== null && isIso(x) ? new Date(x).toISOString() : x;
}

/** Replaces "next_opening" / "closing_today" with ISO instants from the venue's hours and normalises explicit instants to UTC. */
/** The words these changes would put on the page: names, descriptions, notes, announcements and site texts. */
export function newTexts(ops: ChangeOp[]): string[] {
  const out: (string | undefined)[] = [];
  for (const o of ops) {
    if (o.op === "add_item") out.push(o.item.name_bg, o.item.name_en, o.item.desc_bg, o.item.desc_en);
    else if (o.op === "update_item") out.push(o.patch.name_bg, o.patch.name_en, o.patch.desc_bg, o.patch.desc_en);
    else if (o.op === "add_category") out.push(o.name_bg, o.name_en);
    else if (o.op === "add_holiday") out.push(o.note_bg, o.note_en);
    else if (o.op === "add_announcement" || o.op === "set_text") out.push(o.text_bg, o.text_en);
  }
  return out.filter((t): t is string => typeof t === "string" && t.trim() !== "");
}

export function resolveTokens(ops: ProposeInput["changes"], site: SiteState, now: Date): ChangeOp[] {
  const { hours, tz } = site.venue;
  const opening = () => {
    const iso = nextOpening(hours, site.holidays, now, tz);
    if (!iso) throw new Error("The venue has no opening in the next 14 days (check get_site hours/holidays); give an explicit ISO datetime for until, or null.");
    return iso;
  };
  const closing = () => {
    const iso = closingToday(hours, site.holidays, now, tz);
    if (!iso) throw new Error("The venue is not open right now, so closing_today has no value; give an explicit ISO datetime with offset for the expiry, or null.");
    return iso;
  };
  return ops.map((op): ChangeOp => {
    if (op.op === "set_sold_out") return { ...op, until: op.until === "next_opening" ? opening() : canonical(op.until) };
    if (op.op === "add_item") return { ...op, item: { ...op.item, special_expires_at: op.item.special_expires_at === "closing_today" ? closing() : canonical(op.item.special_expires_at) } };
    if (op.op === "add_announcement") return { ...op, expires_at: op.expires_at === "closing_today" ? closing() : canonical(op.expires_at) };
    return op as ChangeOp;
  });
}

/**
 * What propose takes: propose_changes' input, plus two ops that are not in ChangeInputSchema: set_comment_mode, which only the
 * set_comment_mode tool (src/agent/comment-tools.ts) sends, and add_category, which only import_menu (src/agent/menu-import-tools.ts) sends.
 */
export type ProposeInput = Omit<z.infer<typeof ProposeSchema>, "changes"> & { changes: (ChangeInput | Extract<ChangeOp, { op: "set_comment_mode" | "add_category" }>)[] };

export interface ProposeOptions {
  /** A line for the owner under the preview, made once the set has its id. */
  extra?: (setId: string) => Promise<string>;
}

/**
 * Sends a proposal's message with its buttons. A message that could not be sent (a network error, a blocked bot) would leave an
 * invisible proposal that blocks every new change in the chat until it expires 2 hours later: it is cancelled instead, and the
 * tool error tells the model to say so. Returns the message ref.
 */
export async function deliverProposal(d: Pick<AgentDeps, "store" | "messenger" | "chatRef" | "now">, setId: string, text: string, lang: Lang): Promise<string> {
  const ref = await d.messenger.sendProposal(d.chatRef, text, setId, lang);
  if (ref === null) {
    await d.store.cancelChangeSet(setId, d.now().toISOString());
    throw new Error("The proposal could not be sent to the chat, so it was dropped and nothing will change. Do not retry now; tell the owner in one short sentence that sending failed and to write it again in a moment.");
  }
  await d.store.updateChangeSet(setId, { message_ref: ref });
  return ref;
}

/** The Telegram message for a proposal: preview, optional extra line (where else it goes), optional schedule line, and the question ("save" for an ad plan). */
export function proposalText(preview: string, lang: Lang, applyAt: string | null, tz: string, opts: { save?: boolean; extra?: string } = {}): string {
  const also = opts.extra ? `\n\n${opts.extra}` : "";
  const when = applyAt ? `\n\n${tr(lang, "⏰ Ще се приложи на", "⏰ Will be applied on")} ${formatDateTime(applyAt, lang, tz)}` : "";
  // A saved ad plan (propose_boost) is saved, not applied.
  const question = opts.save ? tr(lang, "Да запазя ли плана?", "Save the plan?") : tr(lang, "Да приложа ли?", "Apply this?");
  return `${preview}${also}${when}\n\n${question}`;
}

const NEXT_STEP: Record<ChangeSet["status"], string> = {
  proposed: "it is waiting for the owner's decision.",
  scheduled: "it will be applied at apply_at; cancel_change_set stops it.",
  applied: "undo can revert it.",
  rejected: "propose again if the owner wants a different version.",
  expired: "propose it again.",
  cancelled: "propose it again.",
  reverted: "it was undone already.",
};

export function makeTools(deps: AgentDeps) {
  const turnSets = deps.turnSets ?? new Set<string>();
  const d: ToolDeps = { ...deps, turnSets, sentPhotos: deps.sentPhotos ?? new Set<string>(), store: recordingStore(deps.store, turnSets) };
  // Tools run one at a time per turn, even if the runner calls several at once. Results reach the agent without keep markers
  // (previews carry them for the chat): text it copies from a result into site content, a caption or a reply must have none.
  let queue: Promise<unknown> = Promise.resolve();
  const attempt = (fn: () => Promise<unknown>): Promise<string> => {
    const run = queue.then(async () => {
      try {
        return unkeep(JSON.stringify(await fn()));
      } catch (e) {
        return unkeep(JSON.stringify({ error: e instanceof Error ? e.message : String(e) }));
      }
    });
    queue = run;
    return run;
  };

  // Previews, buttons and fixed texts come in Bulgarian or English; another conversation language starts from English.
  const lang = baseLang(d.member.lang);
  const site = () => d.store.getSite(d.venueId);
  const ctx = (): PlanContext => ({ newId: () => crypto.randomUUID(), now: d.now().toISOString() });
  // `restore`: the set is an undo, which puts back what was there (no "written automatically" note).
  const previews = (s: SiteState, changes: ReturnType<typeof planChanges>, restore = false) => ({
    preview_bg: renderPreview(s, changes, "bg", s.venue.tz, { restore }),
    preview_en: renderPreview(s, changes, "en", s.venue.tz, { restore }),
  });
  const mine = (p: { preview_bg: string; preview_en: string }) => (lang === "bg" ? p.preview_bg : p.preview_en);

  const getSet = async (id: string): Promise<ChangeSet> => {
    try {
      const cs = await d.store.getChangeSet(id);
      if (cs.venue_id !== d.venueId) throw new Error("not this venue");
      return cs;
    } catch {
      throw new Error(`change_set_id "${id}" not found; use an id from list_changes.`);
    }
  };

  /** The sets this turn cancelled itself (not the owner's ❌): propose_boost carries such a plan's choices into the replacement. */
  const cancelledThisTurn = new Set<string>();
  /** Cancels a pending proposal (because the owner asked to change it) and concludes its message. */
  const cancelPending = async (cs: ChangeSet, mark: string) => {
    cancelledThisTurn.add(cs.id);
    await d.store.updateChangeSet(cs.id, { status: "cancelled", decided_at: d.now().toISOString() });
    if (cs.chat_ref !== null) await d.messenger.conclude(cs.chat_ref, cs.message_ref, `${mine(cs)}\n\n${mark}`, mark);
  };

  /** Proposals from earlier messages block new ones: the one the owner pressed ✏️ on is replaced, any other refuses. This message's own proposals never block. */
  const ensureNoPending = async () => {
    // Comment proposals (source "comment"), campaigns (propose_campaign replaces its own) and weekly post ideas and season packages Claudia proposed by herself (sources "idea", "season") never block a menu change and are never blocked by one.
    const waiting = (await d.store.listChangeSets(d.venueId, { status: ["proposed"], limit: 50 })).filter((cs) => cs.chat_ref === d.chatRef && cs.source !== "comment" && cs.source !== "campaign" && !turnSets.has(cs.id));
    const earlier = waiting.filter((cs) => cs.source !== "idea" && cs.source !== "season");
    // ✏️ on a post idea or a season package: the corrected version replaces it, like any other corrected proposal.
    const corrected = d.correctionFor ? waiting.find((cs) => cs.id === d.correctionFor) : undefined;
    const pending = earlier.find((cs) => cs !== corrected);
    if (!pending) {
      if (corrected) await cancelPending(corrected, tr(lang, "✏️ Заменено с ново предложение.", "✏️ Replaced by a new proposal."));
      return;
    }
    throw new Error(`A proposal from an earlier message (${pending.id}: ${lang === "bg" ? pending.summary_bg : pending.summary_en}) is already waiting for a decision. Ask the owner to tap ✅/❌ on it, or call cancel_change_set("${pending.id}") if this message clearly supersedes it.`);
  };

  /**
   * Plan and payment gate (src/billing/entitlements.ts): called before any NEW owner proposal of this feature, never for undo, a
   * scheduled set that comes due or the tick's auto reverts. Does nothing while BILLING_ENABLED is off. The refusal is a tool error
   * with the exact owner text (the paused line carries the /billing/<slug> link); nothing goes offline whatever the state.
   */
  const ensureEntitled = async (feature: Feature) => {
    const cfg = d.store.billingConfig;
    if (!cfg?.billingEnabled) return;
    const venue = await d.store.getVenue(d.venueId);
    const r = entitlement(venue, feature, d.now(), cfg);
    if (r.ok) return;
    const url = billingUrl(cfg, venue.slug);
    const c = copy(lang);
    const page = venue.site_mode === "none"; // no website: say "your page", not "your website"
    const line =
      r.reason === "paused" ? (venue.trial_ends_at !== null && venue.stripe_subscription_id === null && venue.billing_status !== "canceled" ? c.trialEndedRefusal(url, page) : c.planPausedRefusal(url, page))
      : r.reason === "past_due_expired" ? c.pastDueRefusal(url, page)
      : r.reason === "card_required" ? c.cardRequiredRefusal(url)
      : c.notInPlanRefusal(feature, venue.plan ? c.planName[venue.plan] : "", url);
    throw new Error(`Plan or billing state (${r.reason}): nothing was proposed. Do not retry, split or rephrase this request and do not offer a workaround; reply to the owner with exactly this line: "${line}" Undo still works.`);
  };

  /**
   * Change limit (src/domain/limits.ts): every proposal that would use up a change refuses here once the limit is reached, before
   * anything is created. The limit is the venue's own, else the free trial's (TRIAL_CHANGE_LIMIT over the whole trial) or its plan's
   * monthly number (src/billing/entitlements.ts effectiveLimit). Undo never calls it. The apply-time stop in the store covers the rest.
   */
  const ensureWithinLimit = async (opts: { overrideOnly?: boolean } = {}) => {
    const venue = await d.store.getVenue(d.venueId);
    const eff = effectiveLimit(venue, d.store.billingConfig, d.now());
    if (eff.limit === null) return;
    if (opts.overrideOnly && eff.kind !== "override") return; // a sold-out mark: only the venue's own limit applies
    const u = await changeUsage(d.store, venue, d.now());
    if (!u.reached || u.limit === null) return;
    if (u.kind === "preview") {
      const line = previewRefusalLine(d.store.billingConfig, venue, PREVIEW_CHANGE_LIMIT, d.now(), lang);
      throw new Error(`This site is a preview and takes no more changes (${u.used} used): nothing was proposed. Do not retry, split or rephrase this request; reply to the owner with exactly this line: "${line}" Undo still works.`);
    }
    if (u.kind === "trial" && d.store.billingConfig) {
      const line = copy(lang).trialLimitReached(u.limit, billingUrl(d.store.billingConfig, venue.slug));
      throw new Error(`Trial change limit reached (${u.used}/${u.limit} over the trial): nothing was proposed. Do not retry, split or rephrase this request; reply to the owner with exactly this line: "${line}" Undo still works.`);
    }
    const line = copy(lang).limitReached(u.limit, u.used, u.resets_on);
    throw new Error(`Monthly change limit reached (${u.used}/${u.limit} this month): nothing was proposed. Do not retry, split or rephrase this request; reply to the owner with exactly this line: "${line}" Undo still works.`);
  };

  /** The venue's Google listing destination, if it has one (any status). */
  const googleDestination = async () => (await d.store.listDestinations(d.venueId)).find((x) => x.kind === "google") ?? null;

  /**
   * A new site passes a check before it is published; its later texts pass the same one, so nobody can build an ordinary café and then
   * turn it into a phishing page. Only the new words are read, and only when there are any.
   */
  const ensurePublishable = async (name: string, ops: ChangeOp[]) => {
    const texts = newTexts(ops);
    if (!d.moderate || texts.length === 0) return;
    const verdict = await d.moderate({ name, texts });
    if (verdict.ok) return;
    console.log(`[agent] text refused for ${d.venueId} (${verdict.by}): ${verdict.reason}`);
    throw new Error("This text breaks the publishing rules (scams, asking for passwords or card details, posing as a brand, bank or authority, adult content, insults, illegal goods): nothing was proposed. Do not retry, split or rephrase it; tell the owner in one short sentence that you cannot publish this text.");
  };

  /** Shared by propose_changes and schedule_changes. */
  const propose = async (input: ProposeInput, applyAt: string | null, opts: ProposeOptions = {}) => {
    // The plan and payment gate first: a set made only of set_comment_mode rows is a comments feature, anything else is a site change.
    // Marking items sold out is always allowed (paused, trial-limited, overdue, card needed): no feature gate, and only the venue's own change_limit applies.
    const soldOutOnly = isSoldOutOnly(input.changes);
    if (!soldOutOnly) await ensureEntitled(input.changes.every((c) => c.op === "set_comment_mode") ? "comments" : "site");
    // A set made only of set_comment_mode rows never counts toward the limit (countsTowardLimit), so it is never refused here.
    if (countsTowardLimit(d.source ?? "text", input.changes)) await ensureWithinLimit({ overrideOnly: soldOutOnly });
    const s = await site();
    const ops = resolveTokens(input.changes, s, d.now());
    requireRole(d.member, ops);
    const changes = planChanges(s, ops, ctx());
    const p = previews(s, changes);
    await ensurePublishable(s.venue.name, ops);
    const instant = applyAt === null && ops.every((o) => o.op === "set_sold_out");
    if (!instant) await ensureNoPending();
    const cs = await d.store.createChangeSet({
      venue_id: d.venueId, chat_ref: d.chatRef, summary_bg: input.summary_bg, summary_en: input.summary_en, ...p,
      source: d.source ?? "text", status: "proposed", apply_at: applyAt, changes,
    });
    if (instant) {
      if ((await d.store.applyChangeSet(cs.id, d.now().toISOString())) === "limited") {
        // Another apply used up the last change since the check above; the store cancelled this set.
        await ensureWithinLimit({ overrideOnly: soldOutOnly }); // throws with the owner's line
        throw new Error("Monthly change limit reached: nothing was applied. Do not retry.");
      }
      const usage = await usageLine(d.store, d.venueId, d.now(), lang);
      await d.messenger.send(d.chatRef, `✅ ${mine(p).replace(/^• /gm, "")}${usage ? `\n${usage}` : ""}`);
      const first = ops[0] as Extract<ChangeOp, { op: "set_sold_out" }>;
      return { change_set_id: cs.id, status: "applied", preview: mine(p), sold_out_until: first.until };
    }
    // Hours and holidays also go to a connected Google listing after ✅ (src/destinations/google.ts); the owner sees that here.
    const toGoogle = changes.some(isHoursChange) && (await googleDestination())?.status === "connected";
    const google = toGoogle ? tr(lang, "Отива и в: Google профил", "Also goes to: Google listing") : undefined;
    const extra = [google, await opts.extra?.(cs.id)].filter(Boolean).join("\n\n") || undefined;
    await deliverProposal(d, cs.id, proposalText(mine(p), lang, applyAt, s.venue.tz, { extra }), lang);
    return { change_set_id: cs.id, status: "proposed", preview: mine(p), apply_at: applyAt, next: "The owner decides with the buttons. Reply with at most one short sentence, or nothing." };
  };

  const getSite = betaZodTool({
    name: "get_site",
    description: "The venue's texts, hours, today's status, holidays, announcements, theme, images, the current time with its UTC offset, the member's language and role, any pending proposal, and the connected destinations (a Google listing: connected, and while hours_conflict Google's own hours in google_hours). Call this first when the request touches anything but the menu.",
    inputSchema: z.object({}),
    run: () =>
      attempt(async () => {
        const s = await site();
        const now = d.now();
        const pending = await d.store.findProposed(d.venueId, d.chatRef);
        const google = await googleDestination();
        const gc = (google?.config ?? {}) as Partial<GoogleConfig>;
        const conflict = gc.hours_conflict === true && Array.isArray(gc.google_hours);
        return {
          venue: {
            name: s.venue.name, slug: s.venue.slug, tz: s.venue.tz, default_lang: s.venue.default_lang,
            tagline_bg: s.venue.tagline_bg, tagline_en: s.venue.tagline_en, about_bg: s.venue.about_bg, about_en: s.venue.about_en,
            address: s.venue.address, phone: s.venue.phone, maps_url: s.venue.maps_url, instagram: s.venue.instagram,
            theme: { ...s.venue.theme, background: s.venue.theme.background ?? null }, has_cover: s.venue.cover_media_id !== null, has_logo: s.venue.logo_media_id !== null,
          },
          texts: Object.fromEntries(s.texts.map((t) => [t.key, { bg: t.text_bg, en: t.text_en }])),
          hours: s.venue.hours,
          today: todayStatus(s.venue.hours, s.holidays, now, s.venue.tz),
          holidays: s.holidays.map((h) => ({ id: h.id, date: h.date, note_bg: h.note_bg, note_en: h.note_en })),
          announcements: s.announcements.map((a) => ({ id: a.id, text_bg: a.text_bg, text_en: a.text_en, expires_at: a.expires_at })),
          gallery_count: s.media.filter((m) => m.is_gallery).length,
          media_ids: s.media.map((m) => m.id),
          now: nowText(now, s.venue.tz),
          now_iso: now.toISOString(),
          owner_lang: d.member.lang, // the owner's own language ("de"), the one the agent writes in; `lang` is only the base of the fixed texts
          member_role: d.member.role,
          public_url: publicUrl(d.baseUrl, s.venue.slug),
          pending_proposal: pending ? { id: pending.id, summary: lang === "bg" ? pending.summary_bg : pending.summary_en, apply_at: pending.apply_at } : null,
          destinations: google
            ? [{ kind: "google" as const, title: gc.title ?? "", connected: google.status === "connected", ...(conflict ? { hours_conflict: true as const, google_hours: formatGooglePeriods(gc.google_hours!, "en") } : {}) }]
            : [],
        };
      }),
  });

  const getMenu = betaZodTool({
    name: "get_menu",
    description: "Categories and active items with ids, names in both languages, prices, sold-out and special state, allergens and whether they have a photo. Use the ids in propose_changes.",
    inputSchema: z.object({}),
    run: () =>
      attempt(async () => {
        const s = await site();
        const nowMs = d.now().getTime();
        const items = s.items.filter((i) => i.active);
        return {
          categories: s.categories.filter((c) => c.active).sort((a, b) => a.position - b.position).map((c) => ({
            id: c.id, name_bg: c.name_bg, name_en: c.name_en,
            items: items.filter((i) => i.category_id === c.id).sort((a, b) => a.position - b.position).map((i) => ({
              id: i.id, name_bg: i.name_bg, name_en: i.name_en, desc_bg: i.desc_bg, desc_en: i.desc_en, price_eur: i.price_eur,
              allergens: i.allergens, sold_out: isSoldOut(i, nowMs), sold_out_until: i.sold_out_until,
              is_special: i.is_special, special_expires_at: i.special_expires_at, has_image: i.image_media_id !== null,
            })),
          })),
          visible_count: visibleItems(items, nowMs).length,
        };
      }),
  });

  const proposeChanges = betaZodTool({
    name: "propose_changes",
    description: "Validate a list of changes, snapshot before/after, and send the owner a preview with ✅ Apply / ✏️ Change / ❌ Cancel buttons. Sets made only of set_sold_out apply at once (they are undoable). Returns the preview text; do not repeat it.",
    inputSchema: ProposeSchema,
    run: (input) => attempt(() => propose(input, null)),
  });

  const cancelChangeSet = betaZodTool({
    name: "cancel_change_set",
    description: "Cancel a proposed or scheduled change set (for example when the owner's new message supersedes a pending proposal).",
    inputSchema: CancelSchema,
    run: (input) =>
      attempt(async () => {
        const cs = await getSet(input.change_set_id);
        // A comment proposal went to every owner and holds comment rows: only ❌ on it (or Ignore in the dashboard) concludes all of them.
        if (isCommentReplySet(cs)) {
          const say = tr(lang, "„Натиснете ❌ на предложението в чата или „Пропусни“ в картата „Коментари“ в таблото.“", "“Tap ❌ on the proposal in the chat, or Ignore in the dashboard's Comments card.”");
          throw new Error(`Change set ${cs.id} is a comment reply proposal; cancel_change_set does not cancel those, and no tool ignores a comment. Tell the owner in one short sentence: ${say}`);
        }
        if (cs.status !== "proposed" && cs.status !== "scheduled") throw new Error(`Change set is "${cs.status}"; only proposed or scheduled sets can be cancelled.`);
        // Staff may withdraw only what their own chat proposed: an owner's proposal or scheduled change (a holiday, a price from Monday) is the owner's to cancel.
        if (d.member.role !== "owner" && cs.chat_ref !== d.chatRef) throw new Error("Only the owner can cancel a change someone else proposed or scheduled; tell the staff member to ask the owner.");
        await cancelPending(cs, tr(lang, "❌ Отказано.", "❌ Cancelled."));
        // The site part of a campaign: the campaign goes with it, scheduled posts included.
        const campaign = cs.source === "campaign" ? await d.store.findCampaignBySet(cs.id) : null;
        if (campaign) await settleCampaign({ store: d.store, messenger: d.messenger, now: d.now() }, campaign);
        return { change_set_id: cs.id, status: "cancelled" };
      }),
  });

  const listChanges = betaZodTool({
    name: "list_changes",
    description: "Recent change sets for this venue, newest first, with status and whether undo can revert them.",
    inputSchema: ListSchema,
    run: (input) =>
      attempt(async () => {
        const sets = await d.store.listChangeSets(d.venueId, { limit: input.limit });
        return {
          change_sets: sets.map((cs) => ({
            id: cs.id, status: cs.status, source: cs.source, summary_bg: cs.summary_bg, summary_en: cs.summary_en,
            created_at: cs.created_at, applied_at: cs.applied_at, apply_at: cs.apply_at, undoable: cs.status === "applied" && !cannotUndo(cs.changes),
            next: NEXT_STEP[cs.status],
          })),
        };
      }),
  });

  // Task 11 appends schedule_changes, propose_bulk_price_change, check_allergens, undo here.
  const kit: ToolKit = { attempt, site, ctx, previews, mine, propose, getSet, ensureNoPending, ensureWithinLimit, ensureEntitled, cancelledThisTurn, lang };
  return [getSite, getMenu, proposeChanges, cancelChangeSet, listChanges, ...extraTools(d, kit), ...wpTools(d, kit), ...siteConnectTools(d, kit), ...shopifyTools(d, kit), ...socialTools(d, kit), ...connectTools(d, kit), ...shopifyConnectTools(d, kit), ...commentTools(d, kit), ...visualTools(d, kit), ...boostTools(d, kit), ...campaignTools(d, kit), ...menuImportTools(d, kit)];
}

/** What the shared helpers of makeTools expose to the second group of tools. */
export interface ToolKit {
  attempt: (fn: () => Promise<unknown>) => Promise<string>;
  site: () => Promise<SiteState>;
  ctx: () => PlanContext;
  previews: (s: SiteState, changes: ReturnType<typeof planChanges>, restore?: boolean) => { preview_bg: string; preview_en: string };
  mine: (p: { preview_bg: string; preview_en: string }) => string;
  propose: (input: ProposeInput, applyAt: string | null, opts?: ProposeOptions) => Promise<unknown>;
  getSet: (id: string) => Promise<ChangeSet>;
  ensureNoPending: () => Promise<void>;
  /** Throws the owner's limit line when the venue's monthly change limit is reached; call before creating any non-undo set. */
  ensureWithinLimit: (opts?: { overrideOnly?: boolean }) => Promise<void>;
  /** Throws the owner's plan/payment line when the venue may not use this feature now (not in its plan, trial over, plan paused, payment overdue); a no-op while billing is off. Call before any new owner proposal, not for undo. */
  ensureEntitled: (feature: Feature) => Promise<void>;
  /** Ids of the sets this turn cancelled itself (per makeTools call); an owner's ❌ in an earlier turn is not in it. */
  cancelledThisTurn: ReadonlySet<string>;
  lang: Lang;
}
const ISO_WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/i;

function extraTools(d: AgentDeps, k: ToolKit) {
  const scheduleChanges = betaZodTool({
    name: "schedule_changes",
    description: "Like propose_changes, but the set is applied at apply_at (ISO 8601 with offset, in the future) after the owner approves. The owner gets a reminder 24 h before. Use for holidays, seasonal prices, announcements that start later.",
    inputSchema: ScheduleSchema,
    run: (input) =>
      k.attempt(async () => {
        if (!ISO_WITH_OFFSET.test(input.apply_at) || Number.isNaN(Date.parse(input.apply_at))) throw new Error("apply_at must be an ISO 8601 datetime with offset, e.g. 2026-12-24T08:00:00+02:00.");
        const applyAt = new Date(input.apply_at).toISOString();
        if (Date.parse(applyAt) <= d.now().getTime()) throw new Error("apply_at must be in the future; for an immediate change use propose_changes.");
        return k.propose(input, applyAt);
      }),
  });

  const bulk = betaZodTool({
    name: "propose_bulk_price_change",
    description: "Change many prices at once by a percentage or a fixed amount, with rounding. The tool does the arithmetic and sends the owner a table preview. Filter by category_id and/or name_contains; no filter = every active item.",
    inputSchema: BulkSchema,
    run: (input) =>
      k.attempt(async () => {
        const s = await k.site();
        const needle = input.name_contains?.toLowerCase();
        const cat = input.category_id ? s.categories.find((c) => c.id === input.category_id) : undefined;
        if (input.category_id && !cat) throw new Error(`category_id "${input.category_id}" not found; use an id from get_menu.`);
        const targets = s.items.filter((i) => i.active && !i.is_special && (!cat || i.category_id === cat.id) && (!needle || i.name_bg.toLowerCase().includes(needle) || i.name_en.toLowerCase().includes(needle)));
        if (targets.length === 0) throw new Error("No active items match that filter; check get_menu.");
        const rows = bulkPrices(targets, { percent: input.percent, delta_eur: input.delta_eur, rounding: input.rounding });
        const changed = rows.filter((r) => r.new_eur !== r.old_eur);
        if (changed.length === 0) throw new Error("Every price would stay the same after rounding; choose a finer rounding or a bigger change.");
        const amount = input.percent !== undefined ? `${input.percent > 0 ? "+" : ""}${input.percent} %` : `${(input.delta_eur as number) > 0 ? "+" : ""}${(input.delta_eur as number).toFixed(2)} €`;
        const scope = cat ? { bg: ` (${categoryName(cat, "bg")})`, en: ` (${categoryName(cat, "en")})` } : needle ? { bg: ` („${input.name_contains}“)`, en: ` (“${input.name_contains}”)` } : { bg: "", en: "" };
        const round = input.rounding === "none" ? { bg: "", en: "" } : { bg: `, закръглени до ${input.rounding} €`, en: `, rounded to €${input.rounding}` };
        const summary_bg = input.summary_bg ?? `Цени ${amount}${scope.bg}${round.bg}`;
        const summary_en = input.summary_en ?? `Prices ${amount}${scope.en}${round.en}`;
        const result = (await k.propose({ summary_bg, summary_en, changes: changed.map((r) => ({ op: "set_price" as const, item_id: r.item_id, price_eur: r.new_eur })) }, null)) as Record<string, unknown>;
        // Only the rows that became changes: the model has nothing to say about prices that stay the same.
        return { ...result, rows: changed };
      }),
  });

  const checkAllergens = betaZodTool({
    name: "check_allergens",
    description: "Keyword check of a dish name/description against the 14 EU allergens. Returns suggested codes and warnings for suggested-but-undeclared ones. Call it before add_item or a rename; mention warnings in your reply.",
    inputSchema: CheckAllergensSchema,
    run: (input) =>
      k.attempt(async () => {
        const text = `${input.name} ${input.desc ?? ""}`;
        const warnings = allergenWarnings(input.declared, text).map((w) => ({ ...w, name_bg: allergenName(w.code, "bg"), name_en: allergenName(w.code, "en") }));
        return { suggested: suggestAllergens(text), warnings, ok: warnings.length === 0, note: "Keyword-based and advisory: mention the warnings in the preview and let the owner decide." };
      }),
  });

  const undo = betaZodTool({
    name: "undo",
    description: 'Propose reverting an applied change set ("last" = the most recent applied one that was not automatic and not itself an undo, so "undo, undo" goes back two steps; to redo an undone change, pass the undo set\'s id from list_changes). The owner approves with the buttons; the inverse is applied as a new set.',
    inputSchema: UndoSchema,
    run: (input) =>
      k.attempt(async () => {
        if (d.member.role !== "owner") throw new Error("undo is only the owner's decision; tell the owner.");
        let target: ChangeSet | undefined;
        if (input.change_set_id === "last") {
          // listChangeSets orders by created_at; a scheduled set lands long after its creation, so rank by when it was applied.
          const appliedAt = (cs: ChangeSet) => cs.applied_at ?? cs.created_at;
          target = (await d.store.listChangeSets(d.venueId, { status: ["applied"], limit: 50 }))
            // An undo set is never "the last change": "undo, undo" goes back two steps instead of redoing the first undo.
            .filter((cs) => cs.source !== "auto" && cs.source !== "undo")
            .sort((a, b) => appliedAt(b).localeCompare(appliedAt(a)))[0];
          if (!target) throw new Error("Nothing to undo: no applied change set yet.");
        } else {
          target = await k.getSet(input.change_set_id);
          if (target.status !== "applied") throw new Error(`Change set is "${target.status}"; only applied sets can be undone. ${NEXT_STEP[target.status]}`);
        }
        if (cannotUndo(target.changes)) throw new Error("This change marked an order as shipped and Shopify has already told the customer, so it cannot be undone. Say so in one sentence; the owner can cancel the fulfillment on the order's page in the Shopify admin.");
        await k.ensureNoPending();
        const s = await k.site();
        // Preview against the current state, so a reverted price reads "3,20 € → 2,90 €".
        const changes = undoChanges(s, target.changes);
        const p = k.previews(s, changes, true);
        const cs = await d.store.createChangeSet({
          venue_id: d.venueId, chat_ref: d.chatRef, summary_bg: `Отмяна: ${target.summary_bg}`, summary_en: `Undo: ${target.summary_en}`, ...p,
          source: "undo", status: "proposed", undoes_id: target.id, changes,
        });
        await deliverProposal(d, cs.id, proposalText(k.mine(p), k.lang, null, s.venue.tz), k.lang);
        return { change_set_id: cs.id, status: "proposed", undoes: target.id, preview: k.mine(p), next: "The owner decides with the buttons." };
      }),
  });

  return [scheduleChanges, bulk, checkAllergens, undo];
}
