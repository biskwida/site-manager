// src/builder/flow.ts
// A site built in the chat: an owner who has no venue yet opens t.me/<bot>?start=NEW (the QR) or writes /new, answers seven short
// questions, and Claudia creates the site (src/builder/build.ts). While the questions are open the chat is the owner of a DRAFT venue
// whose wizard draft carries the chat state (WizardDraft.chat), so nothing is public, an abandoned build is cleaned up with the other
// drafts (src/tick.ts, 48 hours) and the normal agent never sees these messages. Called from src/bot/inbound.ts.
import type { BotDeps } from "../bot/bot";
import { copy } from "../bot/copy";
import type { InboundMessage } from "../bot/inbound";
import { imageMediaType, MAX_IMAGE_BYTES } from "../bot/media";
import { audioContentType } from "../bot/voice";
import { channelOf, isMetaChannel, maskRef } from "../channels/ref";
import { baseLang, countWords, detectScriptLang, keep } from "../domain/format";
import type { ChatLang, Lang, Member, TemplateId, Venue } from "../domain/types";
import { extensionFor } from "../store/types";
import { CHAT_ANSWER_MAX, CHAT_MENU_MAX, type ChatBuild, type ChatBuildStep, type WizardDraft } from "../wizard/schema";
import { cleanName, isDone, isSkip, parsePart } from "./answers";
import { builderCopy, questionText } from "./copy";

/** The one design a chat-built site gets (Coffique's look); the owner can switch it in the dashboard afterwards. */
export const BUILD_TEMPLATE: TemplateId = "crema";
/** The word after /start that begins a build: t.me/<bot>?start=NEW, and the same word as an m.me / ig.me referral. */
export const BUILD_CODE = "NEW";
/** Where the photos of a build are stored under the venue's media folder, so the build finds them by what they are. */
export const MENU_PREFIX = "build/menu/";
export const PLACE_PREFIX = "build/place/";
export const MAX_MENU_PHOTOS = 6;
export const MAX_PLACE_PHOTOS = 10;
/** A build that has not finished after this long is taken for dead: the owner's next message starts it again. */
export const BUILD_STALE_MS = 4 * 60_000;
/** Builds one chat may start per day (a cancelled or abandoned one counts). */
export const STARTS_PER_CHAT_PER_DAY = 3;
/** One "got the photo" line per album, not per photo. */
const PHOTO_ACK_MS = 20_000;
const DAY_MS = 24 * 3_600_000;
/** Shared with the web wizard (src/server/wizard.ts rateLimitKeys): one daily cap on new sites, however they are started. */
const NEW_SITES_KEY = "new:global";
const STEPS: readonly ChatBuildStep[] = ["name", "type", "address", "hours", "contact", "special", "menu", "photos"];

/** The chat state when this venue is a site still being built in a chat; null for every other venue. */
export function chatBuildOf(venue: Pick<Venue, "status" | "wizard_draft">): ChatBuild | null {
  return venue.status === "draft" && venue.wizard_draft?.chat ? venue.wizard_draft.chat : null;
}

/** "/new" (also "/new@bot"). */
export function isNewCommand(text: string): boolean {
  return /^\/new(?:@\w+)?$/i.test(text.trim());
}

async function saveChat(d: BotDeps, venue: Venue, chat: ChatBuild, patch: Partial<WizardDraft> = {}): Promise<Venue> {
  return d.store.updateVenue(venue.id, { wizard_draft: { ...(venue.wizard_draft as WizardDraft), ...patch, chat } });
}

function question(lang: Lang, chat: ChatBuild): string {
  return questionText(lang, chat.step, chat.part === "social");
}

/**
 * A stranger asked for a new site: a draft venue, this chat as its owner, and the first question. Limited per chat and per day
 * (with the web wizard's daily cap); over a limit the stranger is told and nothing is created.
 */
export async function startBuilder(d: BotDeps, m: InboundMessage, uiLang: ChatLang): Promise<void> {
  const b = d.builder;
  if (!b) return;
  const lang = baseLang(uiLang);
  const c = builderCopy(lang);
  const now = d.now();
  const nowIso = now.toISOString();
  if (!(await d.store.bumpRateLimit(`build:chat:${m.chatRef}`, DAY_MS, STARTS_PER_CHAT_PER_DAY, nowIso))) {
    await d.messenger.send(m.chatRef, c.tooMany);
    return;
  }
  if (!(await d.store.bumpRateLimit(NEW_SITES_KEY, DAY_MS, b.maxPerDay, nowIso))) {
    console.error("[builder] the daily cap on new sites is reached");
    await d.messenger.send(m.chatRef, c.busy);
    return;
  }
  const venue = await b.createDraft(now);
  const chat: ChatBuild = { chat_ref: m.chatRef, step: b.askPart ? "part" : "name", part: "site", answers: { type: "", address: "", hours: "", contact: "", special: "", menu: "" }, attempt: 0, building_at: null };
  try {
    await saveChat(d, venue, chat, { default_lang: lang });
    await d.store.upsertMember({ venue_id: venue.id, chat_ref: m.chatRef, role: "owner", lang: uiLang, last_seen_at: nowIso });
  } catch (e) {
    await d.store.deleteVenue(venue.id, { withStorage: true }).catch(() => {}); // never leave a draft nobody can reach
    throw e;
  }
  console.log(`[builder] started for ${maskRef(m.chatRef)}`);
  await d.messenger.send(m.chatRef, b.askPart ? `${c.introPart}\n\n${c.part}` : `${c.intro} ${c.skipHint}\n\n${question(lang, chat)}`);
}

/** The open question again, after a line that says why ("let's carry on", "that works once the site is ready"). */
export async function remindBuilder(d: BotDeps, member: Member, venue: Venue, lead?: string): Promise<void> {
  const chat = chatBuildOf(venue);
  if (!chat) return;
  const lang = baseLang(member.lang);
  await d.messenger.send(member.chat_ref, `${lead ?? builderCopy(lang).resumed}\n\n${question(lang, chat)}`);
}

/** "/cancel@bot now" → "cancel"; null for anything that is not a slash command. */
function commandName(text: string): string | null {
  const m = /^\/([A-Za-z_]+)(?:@\w+)?(?:\s|$)/.exec(text.trim());
  return m ? m[1].toLowerCase() : null;
}

/**
 * A message from a chat whose site is still being built: a command, a photo for the menu or the gallery, or the answer to the open
 * question (typed or spoken). Never starts an agent run.
 */
export async function handleBuilderMessage(d: BotDeps, m: InboundMessage, stored: Member, venue: Venue): Promise<void> {
  const chat = chatBuildOf(venue);
  if (!chat || !d.builder) return;
  const channel = channelOf(m.chatRef);
  let member = stored;
  const say = (t: string) => d.messenger.send(m.chatRef, t);
  let text = (m.text ?? "").trim();

  if (m.kind === "text" && text) {
    const cmd = commandName(text);
    const cancelWord = isMetaChannel(channel) && /^(cancel|отказ|откажи)$/i.test(text);
    if (cmd === "cancel" || cancelWord) {
      await d.store.deleteVenue(venue.id, { withStorage: true });
      console.log(`[builder] cancelled by ${maskRef(m.chatRef)}`);
      await say(builderCopy(baseLang(member.lang)).cancelled(channel));
      return;
    }
    if (cmd === "lang") {
      const l = (text.split(/\s+/)[1] ?? "").toLowerCase();
      if (l !== "bg" && l !== "en") {
        await say(copy(baseLang(member.lang)).langUsage(channel));
        return;
      }
      await d.store.setMemberLang(member.venue_id, member.chat_ref, l);
      await say(`${copy(l).langSet}\n\n${question(l, chat)}`);
      return;
    }
    if (cmd === "help") {
      await remindBuilder(d, member, venue, builderCopy(baseLang(member.lang)).help(channel));
      return;
    }
    if (cmd === "start" || cmd === "new") {
      await remindBuilder(d, member, venue);
      return;
    }
    // "/skip" and "/done" are answers; any other command belongs to a finished site.
    if (cmd && cmd !== "skip" && cmd !== "done") {
      await remindBuilder(d, member, venue, builderCopy(baseLang(member.lang)).later);
      return;
    }
  }

  if (chat.step === "building") {
    const alive = chat.building_at !== null && d.now().getTime() - Date.parse(chat.building_at) < BUILD_STALE_MS;
    if (alive) await say(builderCopy(baseLang(member.lang)).stillBuilding);
    else await beginBuild(d, member, venue, chat); // the build died (a crashed function): the owner's message starts it again
    return;
  }

  if (m.kind === "photo") {
    await takePhoto(d, m, member, venue, chat);
    return;
  }

  if (m.kind === "voice") {
    const c = copy(baseLang(member.lang));
    if (!d.transcribe) {
      await say(builderCopy(baseLang(member.lang)).textPlease);
      return;
    }
    try {
      if (!m.media) throw new Error("no media");
      const dl = await m.media.download();
      text = (await d.transcribe(dl.bytes, member.lang, audioContentType(dl.contentType, dl.name))).text.trim();
    } catch (e) {
      console.error(`[builder] voice failed: ${e instanceof Error ? e.message : String(e)}`);
      text = "";
    }
    if (!text) {
      await say(c.voiceFailed);
      return;
    }
    await say(c.heard(keep(text))); // the owner's own words, quoted as heard
  }

  if (!text) {
    await remindBuilder(d, member, venue);
    return;
  }

  // The owner's language follows a real sentence (three words or more), never a name: "The Coffee House" is a Bulgarian café too.
  if (chat.step !== "name" && !m.forwarded && countWords(text) >= 3) {
    const shown = detectScriptLang(text, member.lang);
    if (shown !== null && shown !== member.lang) {
      await d.store.setMemberLang(member.venue_id, member.chat_ref, shown).catch((e) => console.error(`[builder] setMemberLang failed: ${e instanceof Error ? e.message : String(e)}`));
      member = { ...member, lang: shown };
    }
  }
  await answer(d, member, venue, chat, text);
}

/** The typed or spoken answer to the open question: stored as written, and the next question is asked. */
async function answer(d: BotDeps, member: Member, venue: Venue, chat: ChatBuild, text: string): Promise<void> {
  const lang = baseLang(member.lang);
  const c = builderCopy(lang);
  const say = (t: string) => d.messenger.send(member.chat_ref, t);
  const ask = async (next: ChatBuild, patch: Partial<WizardDraft> = {}, lead = "") => {
    await saveChat(d, venue, next, patch);
    await say(`${lead ? `${lead}\n\n` : ""}${question(lang, next)}`);
  };
  const after = (step: ChatBuildStep): ChatBuildStep => STEPS[STEPS.indexOf(step) + 1] ?? "photos";

  switch (chat.step) {
    case "part": {
      const part = parsePart(text);
      if (!part) {
        await say(c.partUnclear);
        return;
      }
      const next: ChatBuild = { ...chat, part, step: "name" };
      await ask(next, {}, part === "social" ? "" : c.skipHint);
      return;
    }
    case "name": {
      const name = cleanName(text);
      if (!name) {
        await say(c.nameBad);
        return;
      }
      if (chat.part === "social") {
        // Social media only: the name is all we need. No website is built; the venue is created right away.
        await beginBuild(d, member, await saveChat(d, venue, chat, { name }), chat);
        return;
      }
      await ask({ ...chat, step: "type" }, { name }, c.niceName(keep(name)));
      return;
    }
    case "type":
    case "address":
    case "hours":
    case "contact":
    case "special": {
      const value = isSkip(text) ? "" : text.slice(0, CHAT_ANSWER_MAX);
      await ask({ ...chat, step: after(chat.step), answers: { ...chat.answers, [chat.step]: value } });
      return;
    }
    case "menu": {
      // "готово" after the menu photos, "пропусни" for no menu, anything else is the menu typed out.
      const typed = isDone(text) || isSkip(text) ? chat.answers.menu : `${chat.answers.menu}\n${text}`.trim().slice(0, CHAT_MENU_MAX);
      await ask({ ...chat, step: "photos", answers: { ...chat.answers, menu: typed } });
      return;
    }
    case "photos": {
      if (isDone(text) || isSkip(text)) await beginBuild(d, member, venue, chat);
      else await say(c.photosWaiting);
      return;
    }
    default:
      return;
  }
}

/** A photo while the menu or the photos of the place are asked for: stored under the build's folder. At any other question it waits for its turn. */
async function takePhoto(d: BotDeps, m: InboundMessage, member: Member, venue: Venue, chat: ChatBuild): Promise<void> {
  const lang = baseLang(member.lang);
  const c = builderCopy(lang);
  const say = (t: string) => d.messenger.send(m.chatRef, t);
  if (chat.step !== "menu" && chat.step !== "photos") {
    await remindBuilder(d, member, venue, c.photoLater);
    return;
  }
  const menu = chat.step === "menu";
  const prefix = menu ? MENU_PREFIX : PLACE_PREFIX;
  const nowIso = d.now().toISOString();
  // One line per album: the photos of an album arrive as separate messages within a second or two.
  const once = () => d.store.bumpRateLimit(`build:ack:${venue.id}:${chat.step}`, PHOTO_ACK_MS, 1, nowIso);
  if ((await d.store.listMediaByPathPrefix(venue.id, prefix)).length >= (menu ? MAX_MENU_PHOTOS : MAX_PLACE_PHOTOS)) {
    if (await once()) await say(c.photosFull);
    return;
  }
  let bytes: Uint8Array;
  let mediaType: ReturnType<typeof imageMediaType>;
  try {
    if (!m.media) throw new Error("no media");
    const dl = await m.media.download();
    if (dl.bytes.byteLength > MAX_IMAGE_BYTES) throw new Error(`file too large (${dl.bytes.byteLength} bytes)`);
    bytes = dl.bytes;
    mediaType = imageMediaType(dl.contentType, dl.name ?? "");
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error(`[builder] image download failed: ${msg}`);
    await say(/too large/.test(msg) ? copy(lang).photoTooBig : copy(lang).photoFailed);
    return;
  }
  if (!mediaType) {
    await say(copy(lang).photoFailed);
    return;
  }
  await d.store.saveMedia(venue.id, bytes, mediaType, { name: `${prefix}${crypto.randomUUID()}.${extensionFor(mediaType)}` });
  // A caption that says "done" ends the question like the word alone; any other caption is not an answer.
  if (isDone((m.text ?? "").trim())) {
    await answer(d, member, venue, chat, "done");
    return;
  }
  if (await once()) await say(menu ? c.menuPhotoGot : c.placePhotoGot);
}

/**
 * The answers are in: the build is claimed (each attempt has its own number, so two "done" messages or a repeated webhook never build
 * twice) and scheduled. The owner hears from src/builder/build.ts when the site is there, or when it failed and can be tried again.
 */
async function beginBuild(d: BotDeps, member: Member, venue: Venue, chat: ChatBuild): Promise<void> {
  const b = d.builder;
  if (!b) return;
  const c = builderCopy(baseLang(member.lang));
  const nowIso = d.now().toISOString();
  const attempt = chat.attempt + 1;
  if (!(await d.store.bumpRateLimit(`build:run:${venue.id}:${attempt}`, DAY_MS, 1, nowIso))) {
    await d.messenger.send(member.chat_ref, c.stillBuilding);
    return;
  }
  await saveChat(d, venue, { ...chat, step: "building", attempt, building_at: nowIso });
  // Start first: a failed acknowledgement must not lose the build.
  b.startBuild(venue.id, member.chat_ref);
  if (chat.part !== "social") await d.messenger.send(member.chat_ref, c.building);
  await d.messenger.typing(member.chat_ref);
}
