// src/bot/inbound.ts
// Channel-agnostic owner messages. Telegram (bot.ts) and the Meta webhook (server/meta.ts) both translate into InboundMessage and call handleInbound.
import { followsAgentReply, holdPhoto } from "../agent/memory";
import { PDF_ATTACHED, PHOTO_NO_CAPTION, VIDEO_NO_CAPTION } from "../agent/prompt";
import type { ImageInput } from "../agent/run";
import { channelOf, isMetaChannel, maskRef, type Channel } from "../channels/ref";
import { BUILD_CODE, chatBuildOf, handleBuilderMessage, isNewCommand, remindBuilder, startBuilder } from "../builder/flow";
import { builderCopy } from "../builder/copy";
import { baseLang, countLatinWords, countWords, detectScriptLang, isLatinText, isMarkerlessCyrillic, keep } from "../domain/format";
import type { ChatLang, Member, Venue } from "../domain/types";
import { billingUrl } from "../billing/entitlements";
import { isPreview, PREVIEW_CHANGE_LIMIT, previewDaysLeft, previewOver } from "../billing/preview";
import { handleDecision, parseCallback } from "./approvals";
import type { BotDeps } from "./bot";
import { copy } from "./copy";
import { goLiveLine } from "./limit";
import { dashboardLink, publicUrl } from "./links";
import { imageMediaType, isHeic, MAX_IMAGE_BYTES, MAX_PDF_BYTES, MAX_VIDEO_BYTES, videoMediaType } from "./media";
import { sniffFile } from "../menu-import/collect";
import { memberViews, openInviteViews } from "./members";
import { audioContentType } from "./voice";

export interface InboundMedia {
  download: () => Promise<{ bytes: Uint8Array; contentType: string; name?: string }>;
}
export interface InboundMessage {
  chatRef: string;
  /**
   * "file": a document that may be a PDF (Messenger does not say what a file is before it is downloaded). "other": something Claudia
   * cannot open (a spreadsheet, a sticker, a location); the sender is told what works instead.
   */
  kind: "text" | "voice" | "photo" | "video" | "file" | "button" | "other";
  /** Body, caption, or button data ("cs:apply:<id>"). */
  text?: string;
  /** Telegram's language_code as a conversation language ("pt-BR" → "pt", bot.ts); absent on Meta. */
  langHint?: ChatLang;
  media?: InboundMedia;
  /** The message a button belongs to / the inbound id (WhatsApp typing). */
  messageRef?: string;
  /** A Telegram message forwarded from elsewhere (`forward_origin`): not the owner's words, so it never switches the language. Meta and WhatsApp have no such flag in our adapters. */
  forwarded?: boolean;
  /** m.me / ig.me ?ref=, wa.me ?text= */
  referralCode?: string;
  /** Telegram: the owner edited an earlier text message; `text` is its new wording. */
  edited?: boolean;
  /** Platform message id, for dedupe. */
  eventId?: string;
}

const CODE = /^[A-Z0-9-]{8,}$/;
/** Addresses a message carries. They are not the owner's language: "https://my-open-cafe.bg" would count "my" and "open" as English. */
const LINKS = /https?:\/\/\S+|www\.\S+/gi;
const withoutLinks = (text: string) => text.replace(LINKS, " ");
/** Words a text needs before the classifier is asked about it; shorter text (a dish name, "ok", "make it a story") goes by its letters. */
const CLASSIFY_MIN_WORDS = 4;
/** Words a voice transcript needs before it can switch the language: on a silent or noisy clip Whisper invents short phrases ("Thank you.", "Продолжение следует…") in any language. */
const VOICE_LANG_MIN_WORDS = 4;
/**
 * The languages a voice note can switch to, and the words each needs. Over background music Whisper invents whole sentences in other
 * languages and labels them so (seen live 2026-10-17: "Hello everyone, welcome to my channel." as Javanese, a Korean YouTube intro as
 * Korean), so any other language switches only by typed words. English needs four words ("Thank you." over silence); Bulgarian, the
 * owners' language, three ("Колко струва капучиното?" must bring an owner back; "Продолжение следует" over silence must not). The transcript itself still reaches the agent.
 */
const VOICE_SWITCH_MIN_WORDS: Record<string, number> = { bg: 3, en: VOICE_LANG_MIN_WORDS };

/**
 * Whether the classifier, not the letters, names the language of these words (links removed):
 * - Latin-only text of four words or more: German or Dutch can hold two of the English words ("Ich will den Preis in der Karte
 *   ändern"), so the English word list cannot decide it;
 * - Cyrillic without a marker letter, of four words or more in any script, from a member stored in a language other than
 *   Bulgarian: Bulgarian has no letter Russian lacks, so a Bulgarian owner stored as ru (a Russian Telegram) could never get
 *   back to bg by the letters. A member stored as bg is never asked about: their marker-less Cyrillic stays Bulgarian.
 */
function asksClassifier(prose: string, current: ChatLang): boolean {
  if (isLatinText(prose)) return countLatinWords(prose) >= CLASSIFY_MIN_WORDS;
  return current !== "bg" && isMarkerlessCyrillic(prose) && countWords(prose) >= CLASSIFY_MIN_WORDS;
}

/**
 * The language of the owner's own words (a message, a photo caption, a command word), not counting links. When asksClassifier
 * says so, the classifier names it (one small-model call that reads the first 300 characters, src/bot/lang-classify.ts), English
 * included. Without its answer ("unknown", a failure, a timeout, no classifier) and for everything else the letters decide
 * (detectScriptLang with the stored language: the English word list for Latin text, and marker-less Cyrillic keeps a ru, uk,
 * be, mk or sr member's language). null keeps the stored language. A failing classifier never costs the message.
 */
async function languageOf(d: BotDeps, text: string, current: ChatLang): Promise<ChatLang | null> {
  const prose = withoutLinks(text).trim();
  const byLetters = detectScriptLang(prose, current);
  if (!d.classifyLang || !asksClassifier(prose, current)) return byLetters;
  try {
    return (await d.classifyLang(prose)) ?? byLetters;
  } catch (e) {
    console.error(`[bot] language classifier failed: ${e instanceof Error ? e.name : "error"}`); // never the owner's words
    return byLetters;
  }
}
/**
 * Cost guard for agent turns (each is a model call of up to 30 tool steps, and voice notes are transcribed first): per chat per
 * hour and per venue per day. Generous for a real owner (a busy day is a few dozen messages); it stops a looping client, a
 * leaked chat or a stuck forwarder from running up the bill. The notice is sent at most once an hour per chat.
 */
export const TURNS_PER_CHAT_PER_HOUR = 40;
export const TURNS_PER_VENUE_PER_DAY = 250;
const HOUR_MS = 3_600_000;
/** Invite-code attempts per chat per hour (a real owner needs one or two). */
export const CODE_TRIES_PER_HOUR = 10;

/** true = the turn may run. A failing rate-limit store never costs the owner's message. */
export async function turnAllowed(d: BotDeps, member: Member): Promise<boolean> {
  const nowIso = d.now().toISOString();
  try {
    const ok =
      (await d.store.bumpRateLimit(`turns:chat:${member.chat_ref}`, HOUR_MS, TURNS_PER_CHAT_PER_HOUR, nowIso)) &&
      (await d.store.bumpRateLimit(`turns:venue:${member.venue_id}`, 24 * HOUR_MS, TURNS_PER_VENUE_PER_DAY, nowIso));
    if (ok) return true;
    console.warn(`[bot] turn limit reached for ${maskRef(member.chat_ref)} (venue ${member.venue_id})`);
    if (await d.store.bumpRateLimit(`turns:notice:${member.chat_ref}`, HOUR_MS, 1, nowIso)) await d.messenger.send(member.chat_ref, copy(baseLang(member.lang)).tooManyTurns);
    return false;
  } catch (e) {
    console.error(`[bot] turn limit check failed: ${e instanceof Error ? e.message : String(e)}`);
    return true;
  }
}

const COMMANDS = new Set(["lang", "help", "menu", "undo", "connect", "members", "live"]);
/** Command words for Meta channels, where there is no command menu. No word for undo: a plain "отмени" may be meant for a proposal, not the last applied change; "/undo" or asking the agent ("върни последната промяна") still works. */
const WORDS: [RegExp, string][] = [
  [/^(menu|меню)$/i, "/menu"],
  [/^(help|помощ)$/i, "/help"],
  [/^(language|език)\s+(bg|en)$/i, "/lang $2"],
];

/** Slash commands pass through; on Meta channels command words ("меню", "language en", …) become their slash form; anything else is null. On Telegram plain words stay text for the agent. */
export function normalizeCommand(text: string, channel: Channel): string | null {
  const t = text.trim();
  if (t.startsWith("/")) return t;
  if (!isMetaChannel(channel)) return null;
  for (const [re, cmd] of WORDS) {
    const m = re.exec(t);
    if (m) return cmd.replace("$2", (m[2] ?? "").toLowerCase());
  }
  return null;
}

/** "/lang@site_manager_bot en" → { name: "lang", arg: "en" }; the arg is the whole rest ("/connect <url> <code>"). */
function splitCommand(cmd: string): { name: string; arg: string } {
  const m = /^\/(\S*)(?:\s+([\s\S]*))?$/.exec(cmd.trim());
  const head = m?.[1] ?? "";
  return { name: head.replace(/@\w+$/, "").toLowerCase(), arg: (m?.[2] ?? "").trim() };
}

/** "/start CODE" → CODE, "/start" → "", a bare code from a non-member → itself, otherwise null. */
function startCode(text: string, isMember: boolean): string | null {
  const m = /^\/start(?:@\w+)?(?:\s+([\s\S]*))?$/i.exec(text);
  if (m) return (m[1] ?? "").trim().toUpperCase();
  const bare = text.trim().toUpperCase();
  return !isMember && CODE.test(bare) ? bare : null;
}

export async function handleInbound(d: BotDeps, m: InboundMessage): Promise<void> {
  const channel: Channel = channelOf(m.chatRef);
  const now = d.now();
  await touch(d, m.chatRef, now);
  const member = await d.store.findMember(m.chatRef);
  const text = (m.text ?? "").trim();
  const say = (t: string) => d.messenger.send(m.chatRef, t);

  if (m.edited) {
    await handleEdited(d, member, m, text);
    return;
  }

  if (m.kind === "button") {
    const parsed = parseCallback(text);
    if (!parsed) return;
    const r = await handleDecision({ store: d.store, messenger: d.messenger, now: d.now }, m.chatRef, parsed.decision, parsed.setId);
    // Telegram edits the proposal and removes the buttons; Meta sends the short status. Best-effort, never throws.
    if (r.edit) await d.messenger.conclude(m.chatRef, m.messageRef ?? null, r.edit.full, r.edit.short);
    if (r.reply) await say(r.reply);
    return;
  }

  // Linking: /start <code>, a referral code, or a bare code from someone not yet linked.
  // A linked member who reopens the deep link and writes something is talking to the agent; the stale referral is ignored.
  const referral = m.referralCode !== undefined && !(member && text) ? m.referralCode : undefined;
  const code = referral !== undefined ? referral.trim().toUpperCase() : m.kind === "text" ? startCode(text, member !== null) : null;
  // A linked sender keeps the language they chat in (a second venue's code must not reset it to the Telegram UI language). Otherwise
  // Telegram tells us the language (any: "pt"); on Meta the letters do (never the classifier: this may be a stranger) and other
  // prose is English. A code, a link or nothing says nothing: Bulgarian.
  const prose = withoutLinks(text);
  const uiLang: ChatLang = member?.lang ?? m.langHint ?? detectScriptLang(prose) ?? (code === null && /\p{L}/u.test(prose) ? "en" : "bg");

  // A site built in the chat (src/builder/flow.ts). While its questions are open, every message of that chat is an answer and never
  // reaches the agent; only a real code ("/start <code>" from us) still goes to linking below. A chat with no venue starts a build
  // with t.me/<bot>?start=NEW (the QR) or /new.
  const building = d.builder && member?.role === "owner" ? await openBuild(d, member) : null;
  if (d.builder) {
    if (member && building && (code === null || code === "" || code === BUILD_CODE)) {
      await handleBuilderMessage(d, m, member, building);
      return;
    }
    if (!member && (code === BUILD_CODE || (m.kind === "text" && isNewCommand(text)))) {
      await startBuilder(d, m, uiLang);
      return;
    }
  }

  if (code !== null) {
    // A code is tried first, even from a linked chat: the owner may be setting up another venue (the demo phone, a second
    // café). redeemInvite moves the chat to the code's venue. Only without a usable code does a linked chat get welcome-back.
    // Codes are random and expire, but nothing stopped a chat from guessing: 10 tries an hour, then a pause. A failing limit store never blocks linking.
    if (code && !(await d.store.bumpRateLimit(`invite:try:${m.chatRef}`, HOUR_MS, CODE_TRIES_PER_HOUR, now.toISOString()).catch(() => true))) {
      await say(copy(baseLang(uiLang)).tooManyCodes);
      return;
    }
    const linked = code ? await d.store.redeemInvite(code, m.chatRef, uiLang, now.toISOString()) : null;
    if (!linked) {
      // A bad code from a chat that is building its site: the code is refused and the open question is asked again.
      if (member && building) await remindBuilder(d, member, building, copy(baseLang(uiLang)).badCode);
      else if (member) await welcomeBack(d, member);
      else await say(code ? copy(baseLang(uiLang)).badCode : noAccess(d, uiLang, channel));
      return;
    }
    // An owner tapping a staff code for their own venue must not demote themselves (the code is still used up).
    if (member && member.venue_id === linked.venue_id && member.role === "owner" && linked.role !== "owner") {
      Object.assign(linked, await d.store.upsertMember({ venue_id: member.venue_id, chat_ref: m.chatRef, role: "owner", lang: member.lang }));
    }
    await touch(d, m.chatRef, now);
    await welcome(d, linked, member);
    return;
  }

  if (!member) {
    const cmd = m.kind === "text" ? normalizeCommand(text, channel) : null;
    if (cmd && !COMMANDS.has(splitCommand(cmd).name)) return; // unknown command: silent, as before
    await say(noAccess(d, uiLang, channel));
    return;
  }

  if (m.kind === "text") {
    if (!text) {
      await welcomeBack(d, member); // opened the chat (Get Started) with nothing to say
      return;
    }
    const cmd = normalizeCommand(text, channel);
    if (cmd) {
      // A command word ("помощ", "menu") is the owner's words and shows a language like any message. A slash command shows none
      // (/connect's arguments are a link and a code), and a language word ("език en") sets the language it names.
      const commandWord = !text.startsWith("/") && splitCommand(cmd).name !== "lang";
      await runCommand(d, commandWord ? await followWords(d, member, text, m) : member, channel, cmd);
      return;
    }
    // The owner's language, saved before the run so that what Claudia sends on its own later follows it.
    const speaker = await followWords(d, member, text, m);
    if (!(await turnAllowed(d, speaker))) return;
    // Start first: a failed acknowledgement must not lose the message.
    d.startRun({ venueId: member.venue_id, chatRef: member.chat_ref, member: speaker, text, source: "text", replyTo: m.messageRef });
    await d.messenger.typing(m.chatRef, m.messageRef);
    return;
  }
  if (m.kind === "photo") {
    await handlePhoto(d, member, m);
    return;
  }
  if (m.kind === "file") {
    await handleFile(d, member, m);
    return;
  }
  if (m.kind === "video") {
    await handleVideo(d, member, m);
    return;
  }
  if (m.kind === "voice") await handleVoice(d, member, m);
  if (m.kind === "other") await say(copy(baseLang(member.lang)).unsupported);
}

/** What the agent reads for an edited message: the new wording, said to replace the earlier one (a pending proposal is corrected, rule 7). */
export const EDITED_PREFIX = "(The owner edited an earlier message; it now reads:) ";

/**
 * An edited message used to get silence. A member's edited text goes to the agent as a correction of what they wrote; a chat that
 * is still building its site is asked to send it again (the builder reads new messages only). Strangers, commands and empty
 * edits stay silent.
 */
async function handleEdited(d: BotDeps, member: Member | null, m: InboundMessage, text: string): Promise<void> {
  if (!member || m.kind !== "text" || !text || text.startsWith("/")) return;
  if (d.builder && member.role === "owner" && (await openBuild(d, member))) {
    await d.messenger.send(m.chatRef, copy(baseLang(member.lang)).editedResend);
    return;
  }
  const speaker = await followWords(d, member, text, m);
  if (!(await turnAllowed(d, speaker))) return;
  d.startRun({ venueId: member.venue_id, chatRef: member.chat_ref, member: speaker, text: `${EDITED_PREFIX}${text}`, source: "text", replyTo: m.messageRef });
  await d.messenger.typing(m.chatRef, m.messageRef);
}

/** The venue of a site this chat is still building (src/builder), or null: every other member's venue is live, or a draft the wizard owns. */
async function openBuild(d: BotDeps, member: Member): Promise<Venue | null> {
  try {
    const venue = await d.store.getVenue(member.venue_id);
    return chatBuildOf(venue) ? venue : null;
  } catch (e) {
    console.error(`[bot] venue lookup failed for ${maskRef(member.chat_ref)}: ${e instanceof Error ? e.message : String(e)}`);
    return null; // the message goes on as for any member
  }
}

/** What a chat with no venue is told: to send its code, and, when sites can be built in the chat, how to start one. */
function noAccess(d: BotDeps, uiLang: ChatLang, channel: Channel): string {
  const lang = baseLang(uiLang);
  return d.builder ? `${copy(lang).noAccess(channel)}\n\n${builderCopy(lang).startHint}` : copy(lang).noAccess(channel);
}

/** Records the owner's last message for Meta's 24-hour window. Best-effort: a failure costs at most a skipped reminder, never the message. */
async function touch(d: BotDeps, chatRef: string, now: Date) {
  try {
    await d.store.touchMember(chatRef, now.toISOString());
  } catch (e) {
    console.error(`[bot] touchMember failed for ${maskRef(chatRef)}: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/**
 * The member's stored language is the language of their last message that showed one: when `detected` is a language other than
 * the stored one, it is saved and the member comes back with it, so the run and everything Claudia sends on its own (reminders,
 * digests, proposals; they read the stored language) follow. null (a price, an emoji, a caption-less photo) changes nothing and
 * costs no store call. Best-effort like touch(): a failed save is logged and never loses the message, the turn still runs in the
 * language just written.
 */
export async function followLanguage(d: BotDeps, member: Member, detected: ChatLang | null): Promise<Member> {
  if (detected === null || detected === member.lang) return member;
  try {
    await d.store.setMemberLang(member.venue_id, member.chat_ref, detected);
  } catch (e) {
    console.error(`[bot] setMemberLang failed for ${maskRef(member.chat_ref)}: ${e instanceof Error ? e.message : String(e)}`);
  }
  return { ...member, lang: detected };
}

/** followLanguage for the words of an inbound message, except a forwarded one: the owner did not write those, so it says nothing about their language (and the classifier is not asked). */
async function followWords(d: BotDeps, member: Member, text: string, m: InboundMessage): Promise<Member> {
  return m.forwarded ? member : followLanguage(d, member, await languageOf(d, text, member.lang));
}

/** /live from the owner of a preview: a standing deletion warning is withdrawn (the message itself already marks the venue as in use). */
async function keepPreview(d: BotDeps, venue: Venue): Promise<void> {
  if (venue.preview_delete_warned_at !== null) await d.store.updateVenue(venue.id, { preview_delete_warned_at: null });
}

/**
 * The owner's dashboard link: the account dashboard when the venue has an owner account (`account`: the copy then says "log in with
 * your email"), else the key link. A failing owner-account lookup falls back to the key link, so the legacy path never breaks.
 */
async function ownerDashboardLink(d: BotDeps, venue: Venue): Promise<{ url: string; account: boolean }> {
  const account = await d.store.hasOwnerAccount(venue.id).catch(() => false);
  return { url: dashboardLink(d.baseUrl, venue, account ? "" : await d.store.getAdminToken(venue.id), account), account };
}

/** `previous` is the chat's membership before the redeem (null for a new chat). The venue's name is kept: a translation leaves it as written. */
async function welcome(d: BotDeps, member: Member, previous: Member | null) {
  const venue = await d.store.getVenue(member.venue_id);
  const c = copy(baseLang(member.lang));
  if (previous && previous.venue_id !== member.venue_id) await d.messenger.send(member.chat_ref, c.switched(keep(venue.name)));
  // An own site (built and hosted elsewhere, reads our feed) is the site the owner and staff know.
  const site = venue.site_mode === "own" && venue.site_url ? venue.site_url : publicUrl(d.baseUrl, venue.slug);
  if (member.role === "owner") {
    const { url: admin, account } = await ownerDashboardLink(d, venue);
    // No website at all (social media only): the welcome talks about their Instagram, not a site.
    if (venue.site_mode === "none") await d.messenger.send(member.chat_ref, c.welcomeSocial(keep(venue.name), admin, channelOf(member.chat_ref), account));
    else await d.messenger.send(member.chat_ref, c.welcome(keep(venue.name), admin, site, channelOf(member.chat_ref), account));
    if (venue.site_mode === "own" && venue.site_url) await d.messenger.send(member.chat_ref, c.ownSite(venue.site_url));
    // A preview from the web form (src/billing/preview.ts): the first the owner's chat hears of its end.
    if (isPreview(venue) && !previewOver(venue, d.now())) await d.messenger.send(member.chat_ref, builderCopy(baseLang(member.lang)).previewNote(previewDaysLeft(venue, d.now()) ?? 0, PREVIEW_CHANGE_LIMIT, goLiveLine(d.store.billingConfig, venue.slug, baseLang(member.lang))));
    if (d.onOwnerJoined) {
      // The first owner join is the human check that publishes the site; startDeploy ignores venues that already have one
      // and venues with their own site or none (nothing to publish, so no "being published" line either).
      if (venue.site_mode === "claudia" && venue.status === "live" && venue.deploy === null && venue.preview_since === null) await d.messenger.send(member.chat_ref, c.publishing);
      try {
        d.onOwnerJoined(venue.id);
      } catch (e) {
        console.error("[bot] onOwnerJoined failed:", e instanceof Error ? e.message : e);
      }
    }
  } else await d.messenger.send(member.chat_ref, c.welcomeStaff(keep(venue.name), site, venue.site_mode === "none")); // none: the hosted page is their simple page, labelled "Your page" on purpose (not a website)
}

async function welcomeBack(d: BotDeps, member: Member) {
  const venue = await d.store.getVenue(member.venue_id);
  const c = copy(baseLang(member.lang));
  if (member.role === "owner") {
    const { url, account } = await ownerDashboardLink(d, venue);
    await d.messenger.send(member.chat_ref, c.welcomeBack(keep(venue.name), url, account));
  } else await d.messenger.send(member.chat_ref, c.welcomeStaff(keep(venue.name), publicUrl(d.baseUrl, venue.slug), venue.site_mode === "none"));
}

async function runCommand(d: BotDeps, member: Member, channel: Channel, cmd: string) {
  const { name, arg } = splitCommand(cmd);
  const lang = baseLang(member.lang);
  const c = copy(lang);
  switch (name) {
    case "lang": {
      const l = (arg.split(/\s+/)[0] ?? "").toLowerCase();
      if (l !== "bg" && l !== "en") {
        await d.messenger.send(member.chat_ref, c.langUsage(channel));
        return;
      }
      await d.store.setMemberLang(member.venue_id, member.chat_ref, l);
      await d.messenger.send(member.chat_ref, copy(l).langSet);
      return;
    }
    case "help":
      await d.messenger.send(member.chat_ref, c.help(channel));
      return;
    case "menu": {
      const venue = await d.store.getVenue(member.venue_id);
      const link = member.role === "owner" ? await ownerDashboardLink(d, venue) : null;
      // An own-site venue is linked as is: its site may not have a /menu path. Hosted venues get site and menu.
      const hosted = publicUrl(d.baseUrl, venue.slug);
      await d.messenger.send(member.chat_ref, venue.site_mode === "own" && venue.site_url ? c.menu(venue.site_url, null, link?.url ?? null, false, link?.account) : c.menu(hosted, `${hosted}/menu`, link?.url ?? null, venue.site_mode === "none", link?.account)); // none: "Your page", intended: its hosted page is not a website
      return;
    }
    case "connect": {
      // The arguments are a link and a code: no language to detect, none saved. The reply is in the owner's stored language.
      if (member.role !== "owner") {
        await d.messenger.send(member.chat_ref, c.connectOwnerOnly);
        return;
      }
      const [siteUrl, code] = arg.split(/\s+/);
      if (siteUrl && !code) {
        // "/connect my-cafe.com" without a plugin code: Claudia looks at the site and offers the easiest way in (connect_website).
        d.startRun({ venueId: member.venue_id, chatRef: member.chat_ref, member, text: `Connect my existing website: ${siteUrl}`, source: "text" });
        await d.messenger.typing(member.chat_ref);
        return;
      }
      if (!siteUrl) {
        await d.messenger.send(member.chat_ref, c.connectUsage);
        return;
      }
      if (!d.connect) {
        await d.messenger.send(member.chat_ref, c.connectUnavailable);
        return;
      }
      const r = await d.connect(member.venue_id, siteUrl, code);
      await d.messenger.send(member.chat_ref, r.ok ? c.connectOk(keep(String(r.site.name ?? "")), String(r.destination.config.site_url)) : c.connectFailed(lang === "bg" ? r.reason.bg : r.reason.en));
      return;
    }
    case "members": {
      // Owner-only and read-only: removing access stays with the operator scripts (member:remove, invite:cancel).
      if (member.role !== "owner") {
        await d.messenger.send(member.chat_ref, c.membersOwnerOnly);
        return;
      }
      const venue = await d.store.getVenue(member.venue_id);
      const [members, invites] = await Promise.all([d.store.listMembers(venue.id), d.store.listInvites(venue.id, d.now().toISOString())]);
      await d.messenger.send(member.chat_ref, c.members(keep(venue.name), memberViews(members, lang, venue.tz, member.chat_ref), openInviteViews(invites, lang, venue.tz)));
      return;
    }
    case "undo":
      if (!(await turnAllowed(d, member))) return;
      d.startRun({ venueId: member.venue_id, chatRef: member.chat_ref, member, text: "Undo the last change.", source: "text" });
      await d.messenger.typing(member.chat_ref);
      return;
    case "live": {
      // Preview until paid (src/billing/preview.ts): how the owner of a preview site puts it live, or asks for it.
      const venue = await d.store.getVenue(member.venue_id);
      if (venue.site_mode !== "claudia") {
        await d.messenger.send(member.chat_ref, c.liveNoSite);
        return;
      }
      if (!isPreview(venue)) {
        await d.messenger.send(member.chat_ref, c.liveAlready(publicUrl(d.baseUrl, venue.slug)));
        return;
      }
      if (member.role !== "owner") {
        await d.messenger.send(member.chat_ref, c.liveOwnerOnly);
        return;
      }
      // The owner wants the site: a warning that it will be deleted no longer stands (src/billing/preview-delete.ts).
      await keepPreview(d, venue).catch((e) => console.error("[bot] keepPreview failed:", e instanceof Error ? e.message : e));
      const billing = d.store.billingConfig;
      if (billing?.billingEnabled) {
        await d.messenger.send(member.chat_ref, c.goLivePlan(billingUrl(billing, venue.slug)));
        return;
      }
      // Billing is off: nobody can pay yet, so the operator is told (once a day per venue) and puts the site live by hand.
      if (await d.store.bumpRateLimit(`preview:ask:${venue.id}`, 24 * 3_600_000, 1, d.now().toISOString())) {
        console.log(`[preview] ${venue.slug} asks to go live`);
        try {
          d.onLiveAsked?.(venue);
        } catch (e) {
          console.error("[bot] onLiveAsked failed:", e instanceof Error ? e.message : e);
        }
      }
      await d.messenger.send(member.chat_ref, c.liveAsked);
      return;
    }
    case "new": {
      // A chat manages one venue: a new site cannot be started from one that already has a venue. Silent while the builder is off, like any unknown command.
      if (!d.builder) return;
      const venue = await d.store.getVenue(member.venue_id);
      await d.messenger.send(member.chat_ref, builderCopy(lang).alreadyLinked(keep(venue.name)));
      return;
    }
    default:
      return; // unknown command: silent, as before
  }
}

async function handlePhoto(d: BotDeps, stored: Member, m: InboundMessage) {
  const caption = (m.text ?? "").trim();
  // The caption is the owner's words: its language is saved first, so even the download error below comes in it. No caption, no change.
  const member = await followWords(d, stored, caption, m);
  const c = copy(baseLang(member.lang));
  let bytes: Uint8Array;
  let media_type: ImageInput["media_type"] | null;
  try {
    if (!m.media) throw new Error("no media");
    const dl = await m.media.download();
    // Checked here too: Meta downloads do not go through downloadTelegramFile.
    if (dl.bytes.byteLength > MAX_IMAGE_BYTES) throw new Error(`file too large (${dl.bytes.byteLength} bytes)`);
    if (isHeic(dl.contentType, dl.name ?? "")) {
      await d.messenger.send(member.chat_ref, c.photoHeic);
      return;
    }
    bytes = dl.bytes;
    media_type = imageMediaType(dl.contentType, dl.name ?? "");
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error(`[bot] image download failed: ${msg}`);
    await d.messenger.send(member.chat_ref, /too large/.test(msg) ? c.photoTooBig : c.photoFailed);
    return;
  }
  if (!media_type) {
    await d.messenger.send(member.chat_ref, c.photoFailed);
    return;
  }
  const media = await d.store.saveMedia(member.venue_id, bytes, media_type);
  const image = { data: Buffer.from(bytes).toString("base64"), media_type };
  if (!caption) {
    // Right after the agent's reply ("send me the photo") the photo is part of that conversation: the agent sees it now and goes
    // on, or asks. Otherwise there are no instructions yet: hold it for the owner's next message (often a voice note).
    // Either way it is held first, so the rest of an album joins it instead of starting turns or questions of its own.
    const follows = await followsAgentReply(d.store, member.venue_id, member.chat_ref, d.now());
    if (!(await holdPhoto(d.store, member.venue_id, member.chat_ref, media.id, follows ? "" : c.photoWaiting, d.now()))) return;
    if (!follows) {
      await d.messenger.send(member.chat_ref, c.photoWaiting);
      return;
    }
  }
  if (!(await turnAllowed(d, member))) return;
  d.startRun({ venueId: member.venue_id, chatRef: member.chat_ref, member, text: caption || PHOTO_NO_CAPTION, source: "photo", image, mediaId: media.id, replyTo: m.messageRef });
  await d.messenger.typing(member.chat_ref, m.messageRef);
}

/**
 * A video (2026-12-17): stored as venue media (MP4 or MOV, at most MAX_VIDEO_BYTES) and handed to the agent by its media_id, for a
 * Reel or a video story through social_post. Claude cannot watch it, so the turn carries no image; a video without a caption
 * still starts a turn ("(video, no caption)"), and the agent asks what to do with it.
 */
/** A PDF, almost always the menu: it goes to the agent with this message only and is stored nowhere. Any other file is refused as before. */
async function handleFile(d: BotDeps, stored: Member, m: InboundMessage) {
  const caption = (m.text ?? "").trim();
  const member = await followWords(d, stored, caption, m);
  const c = copy(baseLang(member.lang));
  let bytes: Uint8Array;
  try {
    if (!m.media) throw new Error("no media");
    bytes = (await m.media.download()).bytes;
    if (bytes.byteLength > MAX_PDF_BYTES) throw new Error(`file too large (${bytes.byteLength} bytes)`);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error(`[bot] file download failed: ${msg}`);
    await d.messenger.send(member.chat_ref, /too large/.test(msg) ? c.fileTooBig : c.fileFailed);
    return;
  }
  const type = sniffFile(bytes);
  if (type !== "application/pdf") {
    await d.messenger.send(member.chat_ref, c.unsupported);
    return;
  }
  if (!(await turnAllowed(d, member))) return;
  d.startRun({ venueId: member.venue_id, chatRef: member.chat_ref, member, text: `${PDF_ATTACHED} ${caption}`.trim(), source: "text", file: { type, bytes }, replyTo: m.messageRef });
  await d.messenger.typing(member.chat_ref, m.messageRef);
}
async function handleVideo(d: BotDeps, stored: Member, m: InboundMessage) {
  const caption = (m.text ?? "").trim();
  const member = await followWords(d, stored, caption, m);
  const c = copy(baseLang(member.lang));
  let bytes: Uint8Array;
  let type: "video/mp4" | "video/quicktime" | null;
  try {
    if (!m.media) throw new Error("no media");
    const dl = await m.media.download();
    if (dl.bytes.byteLength > MAX_VIDEO_BYTES) throw new Error(`file too large (${dl.bytes.byteLength} bytes)`);
    bytes = dl.bytes;
    type = videoMediaType(dl.contentType, dl.name ?? "");
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error(`[bot] video download failed: ${msg}`);
    await d.messenger.send(member.chat_ref, /too large/.test(msg) ? c.videoTooBig : c.videoFailed);
    return;
  }
  if (!type) {
    await d.messenger.send(member.chat_ref, c.videoUnsupported);
    return;
  }
  const media = await d.store.saveMedia(member.venue_id, bytes, type);
  d.startRun({ venueId: member.venue_id, chatRef: member.chat_ref, member, text: caption || VIDEO_NO_CAPTION, source: "video", mediaId: media.id, replyTo: m.messageRef });
  await d.messenger.typing(member.chat_ref, m.messageRef);
}

async function handleVoice(d: BotDeps, member: Member, m: InboundMessage) {
  const c = copy(baseLang(member.lang));
  if (!d.transcribe) {
    await d.messenger.send(member.chat_ref, c.voiceUnavailable);
    return;
  }
  if (!(await turnAllowed(d, member))) return; // before the transcription, which costs too
  let text: string;
  let spoken: ChatLang | null;
  try {
    if (!m.media) throw new Error("no media");
    const dl = await m.media.download();
    // The stored language goes in as it is: the transcriber places a Russian-family label by it, and never forces it on the speech.
    const said = await d.transcribe(dl.bytes, member.lang, audioContentType(dl.contentType, dl.name));
    text = said.text.trim();
    spoken = said.lang;
  } catch (e) {
    console.error(`[bot] voice failed: ${e instanceof Error ? e.message : String(e)}`);
    await d.messenger.send(member.chat_ref, c.voiceFailed);
    return;
  }
  if (!text) {
    await d.messenger.send(member.chat_ref, c.voiceFailed);
    return;
  }
  // The language is the transcriber's (Whisper's label, placed by the member's stored language), but only Bulgarian (3+ words) and
  // English (4+ words) switch it; anything else keeps the stored one (VOICE_SWITCH_MIN_WORDS). A transcript never goes to the classifier.
  const needs = spoken === null ? undefined : VOICE_SWITCH_MIN_WORDS[spoken];
  const speaker = await followLanguage(d, member, needs !== undefined && countWords(text) >= needs ? spoken : null);
  d.startRun({ venueId: member.venue_id, chatRef: member.chat_ref, member: speaker, text, source: "voice", replyTo: m.messageRef });
  // The transcript is the owner's own words: quoted as heard in any language (kept).
  await d.messenger.send(member.chat_ref, copy(baseLang(speaker.lang)).heard(keep(text)));
}
