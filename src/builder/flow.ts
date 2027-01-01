// src/builder/flow.ts
// A site built in the chat: an owner who has no venue yet opens t.me/<bot>?start=NEW (the QR) or writes /new, answers seven short
// questions, and Claudia creates the site (src/builder/build.ts). While the questions are open the chat is the owner of a DRAFT venue
// whose wizard draft carries the chat state (WizardDraft.chat), so nothing is public, an abandoned build is cleaned up with the other
// drafts (src/tick.ts, 48 hours) and the normal agent never sees these messages. Called from src/bot/inbound.ts.
import type { BotDeps } from "../bot/bot";
import { copy } from "../bot/copy";
import { privacyUrl } from "../bot/links";
import type { InboundMessage } from "../bot/inbound";
import { imageMediaType, MAX_IMAGE_BYTES } from "../bot/media";
import { audioContentType } from "../bot/voice";
import { channelOf, isMetaChannel, maskRef } from "../channels/ref";
import { confirmSibling } from "../bot/sibling-lang";
import { baseLang, countWords, detectScriptLang, keep } from "../domain/format";
import type { ChatLang, Lang, Member, TemplateId, Venue } from "../domain/types";
import { extensionFor } from "../store/types";
import { CHAT_ANSWER_MAX, CHAT_MENU_MAX, CHAT_PHOTO_NOTE_MAX, CHAT_PHOTO_NOTES_MAX, type ChatBuild, type ChatBuildStep, type WizardDraft } from "../wizard/schema";
import { cleanName, findSiteUrl, isBlankAnswer, isDishCaption, isDone, isSkip, looksLikeMenu, parsePart, parsePartChange, wantsNewSite, wantsOwnSite } from "./answers";
import { builderCopy, hasExampleContact, isOwnQuestion, notedLine, questionText } from "./copy";
import { takeSiteStart } from "../server/new-sites";
import { fileSorted, SORT_MAX_CHARS, type SortedAnswer, type Sorted, type SortField, type SortInput } from "./sort";
import { cleanTown, namesTown, withTown } from "./town";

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
/** Builds one chat may start per day (a cancelled or abandoned one counts, so an owner who starts over a few times is not shut out). */
export const STARTS_PER_CHAT_PER_DAY = 3;
/** One "got the photo" line per album, not per photo. */
const PHOTO_ACK_MS = 20_000;
const DAY_MS = 24 * 3_600_000;
const STEPS: readonly ChatBuildStep[] = ["name", "type", "address", "hours", "contact", "special", "menu", "photos"];
/** Messages of one build that are sorted by the model (src/builder/sort.ts); past that they are filed under the open question. */
export const SORTS_PER_BUILD = 40;

/** The chat state when this venue is a site still being built in a chat; null for every other venue. */
export function chatBuildOf(venue: Pick<Venue, "status" | "wizard_draft">): ChatBuild | null {
  return venue.status === "draft" && venue.wizard_draft?.chat ? venue.wizard_draft.chat : null;
}

/** "/new" (also "/new@bot"). */
export function isNewCommand(text: string): boolean {
  return /^\/new(?:@\w+)?$/i.test(text.trim());
}

/** Social media only, or a website the owner already has: nothing is built, and the name is the only question of the list that is asked. */
const nameOnly = (chat: ChatBuild) => chat.part === "social" || chat.part === "own";

async function saveChat(d: BotDeps, venue: Venue, chat: ChatBuild, patch: Partial<WizardDraft> = {}): Promise<Venue> {
  return d.store.updateVenue(venue.id, { wizard_draft: { ...(venue.wizard_draft as WizardDraft), ...patch, chat } });
}

function question(lang: Lang, chat: ChatBuild): string {
  if (chat.ask_town === "open") return builderCopy(lang).whichTown;
  return questionText(lang, chat.step, nameOnly(chat), chat.answers.menu.trim() !== "");
}

/**
 * An address is in and it does not say which town it is in ("ул. Шипка 12"): the town is asked for, once per build, before the next
 * question. A site that shows a street without its town is of no use to a guest, and the map link goes nowhere.
 */
function townDue(chat: ChatBuild): boolean {
  const address = chat.answers.address.trim();
  return !nameOnly(chat) && chat.ask_town === undefined && chat.step !== "building" && address !== "" && !namesTown(address);
}

/**
 * The question to ask after `step`: the next one in order that has no answer yet. A question the owner answered early, in a message
 * about something else, is not asked again. The menu and the photos are always asked: they take several messages and end with "done".
 */
export function nextOpen(step: ChatBuildStep, answers: ChatBuild["answers"]): ChatBuildStep {
  for (const s of STEPS.slice(STEPS.indexOf(step) + 1)) {
    if (s === "menu" || s === "photos" || !answers[s as SortedAnswer].trim()) return s;
  }
  return "photos";
}

/**
 * Where the owner's message belongs, by the model (src/builder/sort.ts). null = not sorted, and the message is the answer to the open
 * question: no sorter (no API key), a message too long to be anything but one answer, the build's allowance used up, a failed call.
 */
async function sortMessage(d: BotDeps, venue: Venue, chat: ChatBuild, text: string): Promise<Sorted | null> {
  const sort = d.builder?.sort;
  if (!sort || text.length > SORT_MAX_CHARS) return null;
  if (!(await d.store.bumpRateLimit(`build:sort:${venue.id}`, DAY_MS, SORTS_PER_BUILD, d.now().toISOString()))) return null;
  await d.messenger.typing(chat.chat_ref).catch(() => {});
  return sort(sortInput(venue, chat, text)).catch(() => null);
}

function sortInput(venue: Venue, chat: ChatBuild, text: string): SortInput {
  return { step: chat.step, name: (venue.wizard_draft as WizardDraft).name, answers: chat.answers, text };
}

/**
 * A stranger asked for a new site: a draft venue, this chat as its owner, and the first question. Limited per chat and per day
 * (the chat's share of the daily cap, src/server/new-sites.ts); over a limit the stranger is told and nothing is created.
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
  if (!(await takeSiteStart({ store: d.store, notifyOps: b.notifyOps }, "chat", b.maxPerDay, nowIso))) {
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
  const privacy = c.privacy(privacyUrl(d.baseUrl, lang));
  await d.messenger.send(m.chatRef, b.askPart ? `${c.introPart}\n\n${privacy}\n\n${c.part}` : `${c.intro} ${c.skipHint}\n\n${privacy}\n\n${question(lang, chat)}`);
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
    // "/connect <address>" is how an owner asks for it once there is a venue: here it means the same.
    const connects = cmd === "connect" && findSiteUrl(text) !== null;
    if (cmd && cmd !== "skip" && cmd !== "done" && !connects) {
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
  if (m.kind === "other" || (m.kind === "video" && !text)) {
    // A PDF of the menu, a video, a location pin: nothing here can open it, and the owner is told what works instead.
    await remindBuilder(d, member, venue, builderCopy(baseLang(member.lang)).fileUnsupported);
    return;
  }

  if (m.kind === "voice") {
    const c = copy(baseLang(member.lang));
    if (!d.transcribe) {
      console.error("[builder] voice note refused: STT_API_KEY is not set");
      await say(builderCopy(baseLang(member.lang)).textPlease);
      return;
    }
    try {
      if (!m.media) throw new Error("no media");
      const dl = await m.media.download();
      text = (await d.transcribe(dl.bytes, member.lang, audioContentType(dl.contentType, dl.name))).text.trim();
      if (!text) console.error("[builder] voice failed: empty transcript");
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

  // The owner's language follows a real sentence (three words or more), never a name ("The Coffee House" is a Bulgarian café too)
  // and never a list of dishes: an English owner's menu with prices in "лв" is still English.
  if (chat.step !== "name" && !m.forwarded && countWords(text.replace(/\S+\.\S+/g, " ")) >= 3 && !looksLikeMenu(text)) {
    const shown = await confirmSibling(text, member.lang, detectScriptLang(text, member.lang), d.classifyLang);
    if (shown !== null && shown !== member.lang) {
      await d.store.setMemberLang(member.venue_id, member.chat_ref, shown).catch((e) => console.error(`[builder] setMemberLang failed: ${e instanceof Error ? e.message : String(e)}`));
      member = { ...member, lang: shown };
    }
  }
  await answer(d, member, venue, chat, text);
}

/**
 * The typed or spoken words of an owner whose site is being built. They are filed under the question they answer, which is not always
 * the open one: a correction of an earlier answer, an answer to a later question, or several answers at once (src/builder/sort.ts).
 * Then the next question that has no answer yet is asked. When the message was about something else, or was no answer at all (a
 * question back, an emoji, Claudia's own question or example), the open question is asked once more with a line that says why;
 * after that the builder moves on rather than go round in circles. Without a sorter the message is the answer to the open question.
 */
async function answer(d: BotDeps, member: Member, venueAtStart: Venue, chatAtStart: ChatBuild, text: string): Promise<void> {
  // The helpers below read these two, so that they follow the fresh state taken after the (slow) sorter call.
  let venue = venueAtStart;
  let chat = chatAtStart;
  const lang = baseLang(member.lang);
  const c = builderCopy(lang);
  const say = (t: string) => d.messenger.send(member.chat_ref, t);
  /**
   * Stores the chat state (and the draft's fields) and asks the question that is open in it. When the address is in without its
   * town, the town is asked for first (townDue): the question that was due is asked after the owner's reply.
   */
  const ask = async (due: ChatBuild, patch: Partial<WizardDraft> = {}, lead = "") => {
    const next: ChatBuild = townDue(due) ? { ...due, ask_town: "open" } : due;
    await saveChat(d, venue, next, patch);
    // Photos that arrived before they were asked for were kept (takePhoto): the owner is told how many there are.
    const arriving = next.ask_town !== "open" && next.step === "photos" && (chat.step !== "photos" || chat.ask_town === "open");
    const early = arriving ? (await d.store.listMediaByPathPrefix(venue.id, PLACE_PREFIX)).length : 0;
    const head = [lead, early > 0 ? c.photosHave(early) : ""].filter(Boolean).join(" ");
    await say(`${head ? `${head}\n\n` : ""}${question(lang, next)}`);
  };
  /** The chat state with these answers, at the next question that has none (the count of unanswered tries starts again). */
  const advance = (answers: ChatBuild["answers"]): ChatBuild => {
    const next: ChatBuild = { ...chat, answers, step: nextOpen(chat.step, answers) };
    delete next.misses;
    return next;
  };
  /** The same question once more: the message was about something else. */
  const again = (answers: ChatBuild["answers"]): ChatBuild => ({ ...chat, answers, misses: (chat.misses ?? 0) + 1 });
  const askedTwice = () => (chat.misses ?? 0) >= 1;
  /** The chat state at the same question, with these answers and the count of unanswered tries cleared. */
  const stay = (answers: ChatBuild["answers"]): ChatBuild => {
    const next: ChatBuild = { ...chat, answers };
    delete next.misses;
    return next;
  };
  const addToMenu = (menu: string) => `${menu}\n${text}`.trim().slice(0, CHAT_MENU_MAX);
  /**
   * The message was no answer: the open question once more, after a line that says why. The second time in a row the builder moves
   * on with nothing stored, except at the name (a site needs one) and at the menu and the photos (they end with "done").
   */
  const notAnAnswer = async (why: string) => {
    const mustStay = chat.step === "name" || chat.step === "menu" || chat.step === "photos";
    if (!mustStay && askedTwice()) {
      await ask(advance(chat.answers));
      return;
    }
    await saveChat(d, venue, again(chat.answers));
    await say(`${why}\n\n${question(lang, chat)}`);
  };

  /** The website the owner already has: its address first, then the name (when it is not known yet), then it is connected. */
  const own = async (url: string | null, lead = "") => {
    const next: ChatBuild = { ...stay(chat.answers), part: "own", ...(url ? { site_url: url } : {}) };
    delete next.ask_town;
    if (!next.site_url) {
      await ask({ ...next, step: "link" }, {}, lead);
      return;
    }
    if ((venue.wizard_draft as WizardDraft).name.trim()) await beginBuild(d, member, venue, next);
    else await ask({ ...next, step: "name" }, {}, c.linkGot(keep(next.site_url)));
  };
  // "Connect my WordPress site: https://…" is heard at every question, not only at the first one.
  if (chat.step !== "building" && chat.step !== "link" && !isOwnQuestion(text) && wantsOwnSite(text, chat.step === "name")) {
    await own(findSiteUrl(text), c.partSet.own);
    return;
  }
  if (chat.step === "link") {
    const url = findSiteUrl(text);
    if (url) {
      await own(url);
      return;
    }
    // No website after all ("1", "a new website, please"): the questions of that choice.
    const part = wantsNewSite(text) ? "site" : parsePartChange(text);
    if (part && part !== "own") {
      const named = (venue.wizard_draft as WizardDraft).name.trim() !== "";
      const next: ChatBuild = { ...stay(chat.answers), part, step: named && part !== "social" ? nextOpen("name", chat.answers) : "name" };
      delete next.site_url;
      await ask(next, {}, part === "social" ? c.partSet.social : `${c.partSet[part]} ${c.skipHint}`);
      return;
    }
    await say(c.linkBad);
    return;
  }
  if (chat.step === "part") {
    const part = parsePart(text);
    if (!part) {
      await say(c.partUnclear);
      return;
    }
    if (part === "own") {
      await own(findSiteUrl(text));
      return;
    }
    await ask({ ...chat, part, step: "name" }, {}, part === "social" ? "" : c.skipHint);
    return;
  }
  if (chat.step === "building") return;

  // "Which town is the address in?" was asked: these words are the town. Asked once: whatever comes back, the builder goes on.
  if (chat.ask_town === "open") {
    const closed: ChatBuild = { ...chat, ask_town: "done" };
    if (isDone(text) || isSkip(text) || isOwnQuestion(text) || isBlankAnswer(text)) {
      await ask(closed);
      return;
    }
    if (/[?？]\s*$/.test(text)) {
      await ask(closed, {}, c.askLater);
      return;
    }
    const town = cleanTown(text);
    if (town) {
      await ask({ ...closed, answers: { ...chat.answers, address: withTown(chat.answers.address, town, CHAT_ANSWER_MAX) } }, {}, notedLine(lang, ["address"]));
      return;
    }
    // Longer than a town's name: it is handled like any other message, under the question that was due.
    venue = await saveChat(d, venue, closed);
    chat = closed;
  }

  /** The name is in: social media only, or a website to connect, needs nothing more (the venue is created right away); a website goes on to the next question. */
  const named = async (name: string, answers: ChatBuild["answers"], others: SortField[]) => {
    if (nameOnly(chat)) {
      await beginBuild(d, member, await saveChat(d, venue, chat, { name }), chat);
      return;
    }
    await ask(advance(answers), { name }, [c.niceName(keep(name)), ...(others.length ? [notedLine(lang, others)] : [])].join(" "));
  };
  /** No sorting: the message is the answer to the open question, as written. */
  const plain = async () => {
    // Without the model, a question mark at the end is the one sign of a question back ("why do you need my phone?").
    if (chat.step !== "name" && chat.step !== "photos" && /[?？]\s*$/.test(text)) {
      await notAnAnswer(c.askLater);
      return;
    }
    switch (chat.step) {
      case "name": {
        const name = cleanName(text);
        if (name) await named(name, chat.answers, []);
        else await say(c.nameBad);
        return;
      }
      case "menu":
        // The menu takes as many messages as the owner needs: it ends with "done".
        await saveChat(d, venue, stay({ ...chat.answers, menu: addToMenu(chat.answers.menu) }));
        await say(c.menuGot);
        return;
      case "photos":
        await say(c.photosWaiting);
        return;
      default:
        await ask(advance({ ...chat.answers, [chat.step]: text.slice(0, CHAT_ANSWER_MAX) }));
    }
  };

  // A change of mind about website / social media, written where the name is asked ("actually I want both", "2").
  if (chat.step === "name" && d.builder?.askPart) {
    const part = parsePartChange(text);
    if (part && part !== chat.part) {
      await ask({ ...stay(chat.answers), part }, {}, c.partSet[part]);
      return;
    }
  }

  // The fixed words: "готово" after the menu or the photos of the place, "пропусни" for a question with no answer.
  const fixedWord = isDone(text) || isSkip(text);
  if (chat.step === "photos" && fixedWord) {
    await beginBuild(d, member, venue, chat);
    return;
  }
  if (chat.step === "name" && fixedWord) {
    await say(c.nameBad); // "ok" and "skip" are not names, and a site needs one
    return;
  }
  if (fixedWord) {
    await ask(advance(chat.answers)); // an answer that arrived early stays; "done" at a question in the middle skips it too
    return;
  }
  // Never an answer: Claudia's own question sent back (copied, quoted or forwarded), an emoji or a single letter, her own example.
  if (isOwnQuestion(text) || isBlankAnswer(text)) {
    if (chat.step === "name") await say(c.nameBad);
    else await notAnAnswer(c.unclear);
    return;
  }
  if (hasExampleContact(text)) {
    await notAnAnswer(c.exampleOnly);
    return;
  }

  // Dishes with prices while the menu or the photos are asked for are the menu: nothing to sort.
  if ((chat.step === "menu" || chat.step === "photos") && looksLikeMenu(text)) {
    await saveChat(d, venue, stay({ ...chat.answers, menu: addToMenu(chat.answers.menu) }));
    await say(chat.step === "menu" ? c.menuGot : `${notedLine(lang, ["menu"])}\n\n${c.photosWaiting}`);
    return;
  }

  const sorted = await sortMessage(d, venue, chat, text);
  if (!sorted) {
    await plain();
    return;
  }
  // The model took a moment: another message of this chat may have been handled meanwhile. The verdict is applied to the state as
  // it is now, so that message's answers are not overwritten.
  const asked = chat.step;
  const fresh = await d.store.getVenue(venue.id).catch(() => null);
  const freshChat = fresh ? chatBuildOf(fresh) : null;
  if (!fresh || !freshChat) return; // cancelled or finished meanwhile
  venue = fresh;
  chat = freshChat;
  if (chat.step === "building") {
    await say(c.stillBuilding);
    return;
  }

  const filed = fileSorted(sortInput(venue, chat, text), sorted);
  const { changed, answers } = filed;
  const patch: Partial<WizardDraft> = filed.name !== null ? { name: filed.name } : {};
  if (chat.step !== asked) {
    // The open question changed while the model was thinking: what the message said is kept, and nothing is asked twice.
    if (changed.length === 0) return;
    await saveChat(d, venue, { ...chat, answers }, patch);
    await say(notedLine(lang, changed));
    return;
  }
  /** What the message said beyond the open question: the owner is told it was noted. */
  const others = changed.filter((f) => f !== chat.step);
  const note = others.length ? notedLine(lang, others) : "";
  if (sorted.is_question && changed.length === 0 && !sorted.answers_open_question && !sorted.nothing_for_open_question) {
    await notAnAnswer(c.askLater);
    return;
  }

  switch (chat.step) {
    case "name": {
      if (filed.name !== null) {
        await named(filed.name, answers, others);
        return;
      }
      // No name in the message. Asked twice with nothing filed: the words are taken as the name, as they were before sorting.
      if (changed.length === 0 && askedTwice()) {
        const name = cleanName(text);
        if (name) await named(name, chat.answers, []);
        else await say(c.nameBad);
        return;
      }
      if (note) await ask(again(answers), {}, note);
      else {
        await saveChat(d, venue, again(answers));
        await say(c.nameBad);
      }
      return;
    }
    case "photos": {
      // Typed words while the photos are open: a correction is kept, and the photos are still what we wait for.
      if (changed.length > 0) await saveChat(d, venue, { ...chat, answers }, patch);
      await say(changed.length > 0 ? `${notedLine(lang, changed)}\n\n${c.photosWaiting}` : c.photosWaiting);
      return;
    }
    case "menu": {
      const gotMenu = changed.includes("menu");
      if (sorted.nothing_for_open_question && !gotMenu) {
        await ask(advance(answers), patch, note); // "we have no menu yet"
        return;
      }
      // Words the model calls the menu without listing dishes are kept as typed. The menu stays open until "done".
      const keepWords = !gotMenu && sorted.answers_open_question;
      if (gotMenu || keepWords) {
        await saveChat(d, venue, stay(keepWords ? { ...answers, menu: addToMenu(answers.menu) } : answers), patch);
        await say([note, c.menuGot].filter(Boolean).join(" "));
        return;
      }
      if (changed.length > 0) {
        await saveChat(d, venue, { ...chat, answers }, patch);
        await say(`${note}\n\n${question(lang, chat)}`);
        return;
      }
      await notAnAnswer(c.unclear);
      return;
    }
    default: {
      const step = chat.step as SortedAnswer;
      if (changed.includes(step) || sorted.answers_open_question || sorted.nothing_for_open_question) {
        // An answer the model saw but did not hand back is kept as the owner wrote it.
        const keepWords = !answers[step].trim() && !sorted.nothing_for_open_question;
        await ask(advance(keepWords ? { ...answers, [step]: text.slice(0, CHAT_ANSWER_MAX) } : answers), patch, note);
        return;
      }
      if (changed.length > 0) {
        // About something else: noted, and the open question once more. The second time the builder moves on.
        await ask(askedTwice() ? advance(answers) : again(answers), patch, note);
        return;
      }
      if (askedTwice()) {
        // Twice the model could not place the words: they are kept where they were asked, as written (the model that writes the
        // site reads all answers together and leaves out what is not one).
        await ask(advance({ ...answers, [step]: text.slice(0, CHAT_ANSWER_MAX) }), patch);
        return;
      }
      await notAnAnswer(c.unclear);
    }
  }
}

/**
 * A photo from an owner whose site is being built. While the menu is asked for it is a photo for the menu: a written menu to read,
 * or a picture of a dish, which the build puts on that dish (src/builder/dish-photos.ts). While the photos are asked for it is a
 * photo of the place. A photo that arrives earlier is kept too, so nobody has to send it twice: a menu photo when its caption says
 * so, otherwise a photo of the place. All are stored under the build's folder.
 */
async function takePhoto(d: BotDeps, m: InboundMessage, member: Member, venue: Venue, chat: ChatBuild): Promise<void> {
  const lang = baseLang(member.lang);
  const c = builderCopy(lang);
  const say = (t: string) => d.messenger.send(m.chatRef, t);
  const caption = (m.text ?? "").trim();
  // Before the owner chose website or social media, and for social media alone or a website to connect, there is no site to keep a photo for.
  if (chat.step === "part" || nameOnly(chat)) {
    await remindBuilder(d, member, venue);
    return;
  }
  const early = chat.step !== "menu" && chat.step !== "photos";
  const menu = early ? /меню|menu/iu.test(caption) : chat.step === "menu";
  const prefix = menu ? MENU_PREFIX : PLACE_PREFIX;
  const nowIso = d.now().toISOString();
  // One line per album: the photos of an album arrive as separate messages within a second or two.
  const once = () => d.store.bumpRateLimit(`build:ack:${venue.id}:${chat.step}`, PHOTO_ACK_MS, 1, nowIso);
  if ((await d.store.listMediaByPathPrefix(venue.id, prefix)).length >= (menu ? MAX_MENU_PHOTOS : MAX_PLACE_PHOTOS)) {
    if (await once()) await say(early ? `${c.photosEnough}\n\n${question(lang, chat)}` : c.photosFull);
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
  const saved = await d.store.saveMedia(venue.id, bytes, mediaType, { name: `${prefix}${crypto.randomUUID()}.${extensionFor(mediaType)}` });
  if (early) {
    if (await once()) await say(`${menu ? c.menuPhotoKept : c.photoKept}\n\n${question(lang, chat)}`);
    return;
  }
  // A caption that says "done" ends the question like the word alone.
  if (isDone(caption)) {
    await answer(d, member, venue, chat, "done");
    return;
  }
  // Any other words with a photo sent for the menu: many owners send a picture of the dish itself and write what it is ("нашата
  // сьомга", "Сьомга 20"). The words are kept with the photo, so the build knows which dish it shows (src/builder/dish-photos.ts),
  // and a dish with its price is added to the menu like typed text. The state is read again first: the download took a moment.
  if (menu && caption) {
    const fresh = await d.store.getVenue(venue.id).catch(() => null);
    const open = fresh ? chatBuildOf(fresh) : null;
    if (fresh && open && open.step !== "building") {
      const dish = open.step === "menu" && isDishCaption(caption);
      const notes = Object.entries({ ...(open.photo_notes ?? {}), [saved.id]: caption.slice(0, CHAT_PHOTO_NOTE_MAX) }).slice(-CHAT_PHOTO_NOTES_MAX);
      const noted: ChatBuild = { ...open, photo_notes: Object.fromEntries(notes) };
      if (dish) {
        noted.answers = { ...open.answers, menu: `${open.answers.menu}\n${caption}`.trim().slice(0, CHAT_MENU_MAX) };
        delete noted.misses;
      }
      const kept = await saveChat(d, fresh, noted).catch((e) => {
        console.error(`[builder] photo note not saved: ${e instanceof Error ? e.message : String(e)}`);
        return null;
      });
      if (kept && dish) {
        await say(c.menuGot);
        return;
      }
    }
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
  if (chat.part !== "social") await d.messenger.send(member.chat_ref, chat.part === "own" ? c.checkingSite : c.building);
  await d.messenger.typing(member.chat_ref);
}
