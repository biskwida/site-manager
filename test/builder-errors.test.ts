// test/builder-errors.test.ts — what an owner sees when something breaks while their site is being built in the chat, driven through
// the real Telegram webhook (handleTelegramRequest → grammY → handleInbound) with failures injected into the store.
// Why this file exists: on 2026-12-21 the first real build failed in production ("listMediaByPathPrefix: not found"), and the owner's
// four photos got no answer at all. grammY calls the bot's error handler only when it polls; on a webhook the error was logged and
// the chat stayed silent.
import type { Update } from "grammy/types";
import { describe, expect, it } from "vitest";
import { createBot, type BotDeps } from "@/src/bot/bot";
import { BUILD_TEMPLATE, chatBuildOf, PLACE_PREFIX } from "@/src/builder/flow";
import { handleTelegramRequest } from "@/src/server/telegram";
import { createDraft } from "@/src/server/wizard";
import { FakeMessenger, makeDemo } from "./helpers";
import { BOT_INFO, captureApi, photoUpdate, textUpdate } from "./tg";

const ID = 7001;
const CHAT = `tg:${ID}`;
const SECRET = "s3cret";
const ERROR_BG = "Възникна грешка. Опитайте отново.";

let n = 900_000;
const base = () => ({ message_id: n++, date: 0, chat: { id: ID, type: "private" as const, first_name: "T" }, from: { id: ID, is_bot: false, first_name: "T", language_code: "bg" } });
const documentUpdate = (mime: string, name: string): Update => ({ update_id: n++, message: { ...base(), document: { file_id: "d1", file_unique_id: "d", file_name: name, mime_type: mime } } }) as Update;
const videoUpdate = (): Update => ({ update_id: n++, message: { ...base(), video: { file_id: "v1", file_unique_id: "v", width: 640, height: 360, duration: 4 } } }) as Update;
const stickerUpdate = (): Update => ({ update_id: n++, message: { ...base(), sticker: { file_id: "s1", file_unique_id: "s", type: "regular", width: 512, height: 512, is_animated: false, is_video: false } } }) as Update;

async function setup() {
  const demo = await makeDemo();
  const { store } = demo;
  const messenger = new FakeMessenger();
  let now = new Date("2026-12-21T00:23:00.000Z");
  const d: BotDeps = {
    token: "t",
    store,
    messenger,
    baseUrl: "https://site.example",
    now: () => now,
    startRun: () => {},
    transcribe: null,
    download: async () => ({ bytes: new Uint8Array([1, 2, 3]), contentType: "image/jpeg" }),
    botInfo: BOT_INFO,
    builder: { createDraft: async (t) => (await createDraft(store, BUILD_TEMPLATE, t)).venue, startBuild: () => {}, maxPerDay: 50, askPart: false },
  };
  const bot = createBot(d);
  captureApi(bot);
  /** One update through the webhook, as Telegram delivers it. Returns the HTTP status Telegram sees. */
  const deliver = async (update: Update) =>
    (await handleTelegramRequest(new Request("http://localhost/api/telegram", { method: "POST", headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": SECRET }, body: JSON.stringify(update) }), { config: { telegramWebhookSecret: SECRET }, bot })).status;
  const say = (text: string) => deliver(textUpdate(ID, text));
  const mine = () => messenger.sent.filter((s) => s.chatRef === CHAT).map((s) => s.text);
  const last = () => mine().at(-1) ?? "";
  const chat = async () => chatBuildOf(await store.getVenue((await store.findMember(CHAT))!.venue_id));
  const venueId = async () => (await store.findMember(CHAT))!.venue_id;
  return { store, messenger, deliver, say, mine, last, chat, venueId, advance: (ms: number) => void (now = new Date(now.getTime() + ms)) };
}

/** Makes one method of the store fail `times` times, then work again. */
function failing<T extends object, K extends keyof T>(target: T, method: K, times: number, message: string) {
  const real = (target[method] as unknown as (...a: unknown[]) => unknown).bind(target);
  let left = times;
  (target as Record<K, unknown>)[method] = (...a: unknown[]) => {
    if (left-- > 0) return Promise.reject(new Error(message));
    return real(...a);
  };
}

describe("a failure while a site is being built in the chat", () => {
  it("the database fails while an answer is saved: the owner is told, nothing is half-saved, and the same answer works the next time", async () => {
    const t = await setup();
    await t.say("/new");
    await t.say("Ъгъла");
    failing(t.store, "updateVenue", 1, "connection reset");
    expect(await t.say("кафене")).toBe(200); // Telegram never retries: a retry would file the answer twice
    expect(t.last()).toBe(ERROR_BG);
    expect(await t.chat()).toMatchObject({ step: "type", answers: { type: "" } });
    t.advance(30_000);
    await t.say("кафене");
    expect(t.last()).toMatch(/^Въпрос 3 от 7:/);
    expect(await t.chat()).toMatchObject({ step: "address", answers: { type: "кафене" } });
  });

  it("the production failure of 2026-12-21: a store that throws on the photo list no longer leaves the owner in silence", async () => {
    const t = await setup();
    await t.say("/new");
    for (const a of ["Ъгъла", "кафене", "-", "-", "-", "-", "-"]) await t.say(a);
    expect((await t.chat())?.step).toBe("photos");
    failing(t.store, "listMediaByPathPrefix", 4, "listMediaByPathPrefix: not found");
    const before = t.mine().length;
    // An album of four photos, each one failing: one apology, not four, and not none.
    for (let i = 0; i < 4; i++) expect(await t.deliver(photoUpdate(ID))).toBe(200);
    expect(t.mine().slice(before)).toEqual([ERROR_BG]);
    t.advance(30_000);
    await t.deliver(photoUpdate(ID)); // the store is back: the photo is taken
    expect(t.last()).toBe("Получих снимката. Пратете още или напишете „готово“.");
    expect(await t.store.listMediaByPathPrefix(await t.venueId(), PLACE_PREFIX)).toHaveLength(1);
  });

  it("the file storage fails while a photo is saved: told once, and the next photo is kept", async () => {
    const t = await setup();
    await t.say("/new");
    for (const a of ["Ъгъла", "кафене", "-", "-", "-", "-", "-"]) await t.say(a);
    failing(t.store, "saveMedia", 1, "storage unavailable");
    await t.deliver(photoUpdate(ID));
    expect(t.last()).toBe(ERROR_BG);
    t.advance(30_000);
    await t.deliver(photoUpdate(ID));
    expect(await t.store.listMediaByPathPrefix(await t.venueId(), PLACE_PREFIX)).toHaveLength(1);
  });

  it("starting a build fails half-way: no draft is left behind that nobody can reach, and /new works again", async () => {
    const t = await setup();
    failing(t.store, "upsertMember", 1, "timeout");
    await t.say("/new");
    expect(t.last()).toBe(ERROR_BG);
    expect(await t.store.findMember(CHAT)).toBeNull();
    expect(await t.store.listVenues({ status: "draft" })).toHaveLength(0);
    t.advance(30_000);
    await t.say("/new");
    expect(t.last()).toMatch(/Въпрос 1 от 7: Как се казва заведението\?$/);
  });

  it("even the apology failing does not make the webhook fail", async () => {
    const t = await setup();
    await t.say("/new");
    failing(t.store, "updateVenue", 1, "connection reset");
    failing(t.messenger, "send", 1, "telegram is down");
    expect(await t.say("Ъгъла")).toBe(200);
  });
});

describe("what Claudia cannot open", () => {
  it("answers a PDF, a video or a sticker during a build with what works instead, and asks the open question again", async () => {
    const t = await setup();
    await t.say("/new");
    await t.say("Ъгъла");
    const told = "Този файл не мога да отворя тук. Пратете го като снимка или PDF, или го напишете с думи.\n\nВъпрос 2 от 7: Какво е заведението? Например кафене, бар, ресторант или пекарна.";
    for (const update of [documentUpdate("application/pdf", "menu.pdf"), videoUpdate(), stickerUpdate()]) {
      await t.deliver(update);
      expect(t.last()).toBe(told);
    }
    expect((await t.chat())?.step).toBe("type");
    // An image sent as a file is still a photo.
    await t.deliver(documentUpdate("image/jpeg", "terrace.jpg"));
    expect(t.last()).toMatch(/^Запазих снимката за сайта\./);
  });

  it("answers an owner of a finished site too, and a stranger gets the usual first line", async () => {
    const t = await setup();
    await t.deliver({ ...documentUpdate("application/pdf", "menu.pdf"), message: { ...documentUpdate("application/pdf", "menu.pdf").message!, chat: { id: 1001, type: "private", first_name: "O" }, from: { id: 1001, is_bot: false, first_name: "O", language_code: "bg" } } } as Update);
    expect(t.messenger.sent.at(-1)).toMatchObject({ chatRef: "tg:1001", text: "Това не мога да отворя. Пратете ми текст, снимка, PDF или гласово съобщение." });
    await t.deliver(videoUpdate());
    expect(t.last()).toMatch(/Нямате код\? Напишете \/new/);
  });
});
