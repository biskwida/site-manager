// src/bot/bot.ts
import type { NotifyOps } from "../ops/notify";
import { Bot, type Context } from "grammy";
import type { UserFromGetMe } from "grammy/types";
import type { ImageInput } from "../agent/run";
import type { Sorter } from "../builder/sort";
import { makeRef } from "../channels/ref";
import { languageName } from "../domain/format";
import { isChatLang, type ChatLang, type Member, type Venue } from "../domain/types";
import type { ConnectResult } from "../destinations/connect";
import type { MenuInput, RawFile } from "../menu-import/reader";
import type { Store } from "../store/types";
import { copy, langFromCode } from "./copy";
import { handleInbound, type InboundMedia } from "./inbound";
import { MAX_PDF_BYTES, MAX_VIDEO_BYTES } from "./media";
import type { LangClassifier } from "./lang-classify";
import type { Messenger } from "./messenger";
import type { Transcriber } from "./voice";

export interface RunRequest {
  venueId: string;
  chatRef: string;
  member: Member;
  text: string;
  source: "text" | "voice" | "photo" | "video";
  image?: ImageInput;
  mediaId?: string;
  /** A PDF that came with the message (the menu, src/agent/menu-import-tools.ts). */
  file?: RawFile;
  /** The owner's inbound message id, for channels whose typing indicator needs it (WhatsApp). */
  replyTo?: string;
}

/** Building a site in the chat (src/builder): what the bot needs from the server to start a build and to finish it. */
export interface BuilderHooks {
  /** A new draft venue for the site this chat is about to build (the wizard's createDraft with the builder's design). */
  createDraft: (now: Date) => Promise<Venue>;
  /** Schedules the build once the answers are in (after() on Vercel, a floating promise in dev-bot). Must not throw. */
  startBuild: (venueId: string, chatRef: string) => void;
  /**
   * Reads a menu the owner already has (a link, a QR code, a PDF) while the questions go on, and tells them when it is in
   * (src/builder/menu-read.ts). Deferred like startBuild; must not throw. Absent (no API key) = such a message is answered as before.
   */
  readMenu?: (venueId: string, chatRef: string, input: MenuInput) => void;
  /** The link in the QR code on a photo, or null; free. Absent like readMenu. */
  menuLink?: (file: RawFile) => Promise<string | null>;
  /** New sites per day, every chat and the web wizard together (MAX_SITES_PER_DAY). */
  maxPerDay: number;
  /** Tells the operator when the day's new sites fill up (src/server/new-sites.ts). */
  notifyOps?: NotifyOps;
  /** Ask "a website, social media or both" before the questions. Off = every build is a website. */
  askPart: boolean;
  /**
   * Files an owner's message under the questions it really answers (src/builder/sort.ts), so answers given out of order, several at
   * once, or as a correction of an earlier one land in the right place. Absent (no API key) = each message answers the open question.
   */
  sort?: Sorter;
}

export interface BotDeps {
  token: string;
  store: Store;
  messenger: Messenger;
  baseUrl: string;
  now: () => Date;
  /** Schedules the agent turn (after() on Vercel, a floating promise in dev-bot). Must not throw. */
  startRun: (r: RunRequest) => void;
  /** null when STT is not configured. */
  transcribe: Transcriber | null;
  /**
   * Names the language of the owner's words when their letters cannot (src/bot/lang-classify.ts, asked from src/bot/inbound.ts): Latin
   * text of four words or more, and Cyrillic without a marker letter of four words or more from a member not stored as Bulgarian.
   * Absent or null = never asked. (src/server/deps.ts gives the same classifier to the reply drafts, which ask it about a customer's
   * comment: src/social/comments-draft.ts.)
   */
  classifyLang?: LangClassifier | null;
  /** Downloads a Telegram file by file_path; the URL (with the bot token) stays inside. */
  download: (filePath: string, maxBytes?: number) => Promise<{ bytes: Uint8Array; contentType: string }>;
  /** Tests pass this to skip getMe. */
  botInfo?: UserFromGetMe;
  /** Connects the venue to its WordPress site (src/destinations/connect.ts); undefined = the feature is off. */
  connect?: (venueId: string, siteUrl: string, code: string) => Promise<ConnectResult>;
  /** Called after a successful owner redeem; deps wire it to startDeploy (which is a no-op when a site already exists). Must not throw. */
  onOwnerJoined?: (venueId: string) => void;
  /**
   * Building a site in the chat (CHAT_BUILDER_ENABLED): a chat with no venue that opens t.me/<bot>?start=NEW or writes /new answers a
   * few questions and gets a site (src/builder/flow.ts). undefined = off: such a chat gets the no-access line, as before.
   */
  builder?: BuilderHooks;
  /**
   * The owner of a PREVIEW site wrote /live while billing is off (src/billing/preview.ts): nobody can pay yet, so the operator puts the
   * site live by hand (`npm run venue:set -- --slug <slug> --preview off`). Deps wire this to a note for the operator. At most once a
   * day per venue. Must not throw. Absent = only the log line.
   */
  onLiveAsked?: (venue: Venue) => void;
}

export { adminUrl, INVITE_TTL_MS, publicUrl } from "./links";

/** Telegram's language_code ("pt-BR", "zh-hans", "en") as a conversation language: its two-letter language, lower case ("pt"); English when it has none ("fil" has no two-letter code). */
export function telegramLang(code?: string): ChatLang {
  const lang = (code ?? "").trim().toLowerCase().split(/[-_]/)[0];
  return isChatLang(lang) && languageName(lang) !== lang ? lang : "en"; // a code that names no language ("xx") is English, as for the classifier and Whisper
}

export function createBot(d: BotDeps): Bot {
  const bot = new Bot(d.token, d.botInfo ? { botInfo: d.botInfo } : undefined);
  // Translates Bot API updates into InboundMessage; every behaviour lives in handleInbound.
  const ref = (ctx: Context) => makeRef("tg", ctx.chat!.id);
  const hint = (ctx: Context) => telegramLang(ctx.from?.language_code);
  const tgMedia = (ctx: Context, fileId: string, maxBytes?: number): InboundMedia => ({
    download: async () => {
      const file = await ctx.api.getFile(fileId);
      if (!file.file_path) throw new Error("no file_path");
      const dl = await d.download(file.file_path, maxBytes);
      return { ...dl, name: file.file_path };
    },
  });

  const forwarded = (ctx: Context) => ctx.message?.forward_origin !== undefined;

  // The same update delivered twice (Telegram retries after a slow or failed answer) runs once. A failing store lets it through.
  bot.use(async (ctx, next) => {
    const first = await d.store.bumpRateLimit(`tg:upd:${ctx.update.update_id}`, 2 * 24 * 3_600_000, 1, d.now().toISOString()).catch(() => true);
    if (first) await next();
  });
  bot.on("edited_message:text", (ctx) => handleInbound(d, { chatRef: ref(ctx), kind: "text", text: ctx.editedMessage.text, langHint: hint(ctx), edited: true, messageRef: String(ctx.editedMessage.message_id) }));
  bot.on("message:text", (ctx) => handleInbound(d, { chatRef: ref(ctx), kind: "text", text: ctx.message.text, langHint: hint(ctx), forwarded: forwarded(ctx), messageRef: String(ctx.message.message_id) }));
  bot.on("message:photo", (ctx) => handleInbound(d, { chatRef: ref(ctx), kind: "photo", text: ctx.message.caption, langHint: hint(ctx), forwarded: forwarded(ctx), media: tgMedia(ctx, ctx.message.photo.at(-1)!.file_id) }));
  // Videos (Reels and stories): Telegram lets a bot download at most 20 MB; a bigger one is refused before any download.
  const tgVideo = (ctx: Context, fileId: string, size: number | undefined) => {
    if (size !== undefined && size > MAX_VIDEO_BYTES) return { download: async () => Promise.reject(new Error(`file too large (${size} bytes)`)) } as InboundMedia;
    return tgMedia(ctx, fileId, MAX_VIDEO_BYTES);
  };
  bot.on("message:video", (ctx) => handleInbound(d, { chatRef: ref(ctx), kind: "video", text: ctx.message.caption, langHint: hint(ctx), forwarded: forwarded(ctx), media: tgVideo(ctx, ctx.message.video.file_id, ctx.message.video.file_size) }));
  bot.on("message:document", async (ctx) => {
    const doc = ctx.message.document;
    if (doc.mime_type?.startsWith("video/")) {
      await handleInbound(d, { chatRef: ref(ctx), kind: "video", text: ctx.message.caption, langHint: hint(ctx), forwarded: forwarded(ctx), media: tgVideo(ctx, doc.file_id, doc.file_size) });
      return;
    }
    if (doc.mime_type === "application/pdf" || /\.pdf$/i.test(doc.file_name ?? "")) {
      const media: InboundMedia = doc.file_size !== undefined && doc.file_size > MAX_PDF_BYTES ? { download: async () => Promise.reject(new Error(`file too large (${doc.file_size} bytes)`)) } : tgMedia(ctx, doc.file_id, MAX_PDF_BYTES);
      await handleInbound(d, { chatRef: ref(ctx), kind: "file", text: ctx.message.caption, langHint: hint(ctx), forwarded: forwarded(ctx), media });
      return;
    }
    if (!doc.mime_type?.startsWith("image/")) {
      await handleInbound(d, { chatRef: ref(ctx), kind: "other", langHint: hint(ctx) }); // a spreadsheet, a Word file: answered, never silence
      return;
    }
    await handleInbound(d, { chatRef: ref(ctx), kind: "photo", text: ctx.message.caption, langHint: hint(ctx), forwarded: forwarded(ctx), media: tgMedia(ctx, doc.file_id) });
  });
  bot.on("message:voice", (ctx) => handleInbound(d, { chatRef: ref(ctx), kind: "voice", langHint: hint(ctx), media: tgMedia(ctx, ctx.message.voice.file_id) }));
  bot.on("message:audio", (ctx) => handleInbound(d, { chatRef: ref(ctx), kind: "voice", langHint: hint(ctx), media: tgMedia(ctx, ctx.message.audio.file_id) }));
  // What Claudia cannot open still gets an answer: silence reads as a broken bot.
  bot.on(["message:video_note", "message:animation", "message:sticker", "message:location", "message:contact"], (ctx) => handleInbound(d, { chatRef: ref(ctx), kind: "other", langHint: hint(ctx) }));
  bot.on("callback_query:data", async (ctx) => {
    await ctx.answerCallbackQuery().catch(() => undefined); // stop the client's spinner first
    if (ctx.chat === undefined) return;
    const messageId = ctx.callbackQuery.message?.message_id;
    await handleInbound(d, { chatRef: ref(ctx), kind: "button", text: ctx.callbackQuery.data, langHint: hint(ctx), messageRef: messageId !== undefined ? String(messageId) : undefined });
  });

  // grammY calls this by itself only when polling; on the webhook src/server/telegram.ts calls it, so the owner is never left in silence.
  bot.catch(async (err) => {
    console.error("bot error:", err.error instanceof Error ? err.error.message : err.error);
    const lang = langFromCode(err.ctx.from?.language_code);
    if (!err.ctx.chat) return;
    const chatRef = makeRef("tg", err.ctx.chat.id);
    // One line per chat in a while: an album of ten photos that all fail is one apology, not ten. A store that is down still gets one.
    const first = await d.store.bumpRateLimit(`bot:error:${chatRef}`, 20_000, 1, d.now().toISOString()).catch(() => true);
    // Through the messenger like every other line to an owner (translated for a member in another language); it never throws.
    if (first) await d.messenger.send(chatRef, copy(lang).error);
  });
  return bot;
}
