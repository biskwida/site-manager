// test/builder-flow.test.ts — a site built in the chat, end to end on the memory store: the questions (src/builder/flow.ts through
// handleInbound) and the build that publishes the answers (src/builder/build.ts).
import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import type { BotDeps, RunRequest } from "@/src/bot/bot";
import { handleInbound, type InboundMessage } from "@/src/bot/inbound";
import { parseMetaWebhook } from "@/src/channels/meta/parse";
import { buildSite, tidyMenu, type BuildDeps } from "@/src/builder/build";
import type { ComposeOutput } from "@/src/builder/compose";
import { builderCopy } from "@/src/builder/copy";
import { BUILD_STALE_MS, BUILD_TEMPLATE, chatBuildOf, MAX_PLACE_PHOTOS, MENU_PREFIX, PLACE_PREFIX, STARTS_PER_CHAT_PER_DAY } from "@/src/builder/flow";
import { WEEKDAYS, type Venue } from "@/src/domain/types";
import { createDraft } from "@/src/server/wizard";
import { AI_GLOBAL_PER_DAY, aiRateLimitKeys } from "@/src/server/wizard-ai";
import { DEFAULT_HOURS } from "@/src/store/types";
import { cleanupDrafts, DRAFT_TTL_MS } from "@/src/tick";
import type { ExtractResult } from "@/src/wizard/extract";
import { FakeMessenger, makeDemo } from "./helpers";

const T0 = new Date("2026-12-21T09:00:00.000Z");
const CHAT = "tg:7001";
const BASE = "https://site.example";

type Reply = { stop_reason: string; content: unknown[] } | Error;
/** Answers each tool's call with its scripted reply (by the name of the one tool in the request). */
function fakeClient(replies: Record<string, Reply>) {
  const calls: { tool: string; params: Record<string, unknown> }[] = [];
  const client = {
    beta: {
      messages: {
        create: async (params: Record<string, unknown>) => {
          const tool = (params.tools as { name: string }[])[0].name;
          calls.push({ tool, params });
          const reply = replies[tool];
          if (!reply || reply instanceof Error) throw reply ?? new Error(`no reply for ${tool}`);
          return reply;
        },
      },
    },
  };
  return { client: client as unknown as Anthropic, calls };
}
const toolUse = (name: string, input: unknown): Reply => ({ stop_reason: "tool_use", content: [{ type: "tool_use", id: "tu_1", name, input }] });

interface Opts {
  moderate?: BuildDeps["moderate"];
  client?: Anthropic | null;
  askPart?: boolean;
  builder?: boolean;
  maxPerDay?: number;
  transcribe?: BotDeps["transcribe"];
  instagramConnect?: boolean;
}
async function setup(o: Opts = {}) {
  const demo = await makeDemo();
  const { store } = demo;
  const runs: RunRequest[] = [];
  const messenger = new FakeMessenger();
  let now = T0;
  const clock = { now: () => now, advance: (ms: number) => void (now = new Date(now.getTime() + ms)) };
  const bd: BuildDeps = { store, messenger, client: o.client ?? null, model: "claude-haiku-5-5", baseUrl: BASE, now: clock.now, moderate: o.moderate, instagramConnect: o.instagramConnect ? (id) => `${BASE}/connect/${id}` : undefined };
  const builds: Promise<void>[] = [];
  /** `hold`: builds are queued and only run by settle(), to look at the chat while a build is "running". */
  const d: BotDeps = {
    token: "t",
    store,
    messenger,
    baseUrl: BASE,
    now: clock.now,
    startRun: (r) => runs.push(r),
    transcribe: o.transcribe ?? null,
    download: async () => ({ bytes: new Uint8Array([1]), contentType: "image/jpeg" }),
    builder: o.builder === false ? undefined : { createDraft: async (t) => (await createDraft(store, BUILD_TEMPLATE, t)).venue, startBuild: (venueId, chatRef) => void queued.push([venueId, chatRef]), maxPerDay: o.maxPerDay ?? 50, askPart: o.askPart ?? false },
  };
  const queued: [string, string][] = [];
  const settle = async () => {
    while (queued.length) builds.push(buildSite(bd, ...(queued.shift() as [string, string])));
    await Promise.all(builds);
  };
  const say = (text: string, over: Partial<InboundMessage> = {}) => handleInbound(d, { chatRef: CHAT, kind: "text", text, langHint: "bg", ...over });
  const photo = (caption?: string, over: Partial<InboundMessage> = {}) =>
    handleInbound(d, { chatRef: CHAT, kind: "photo", text: caption, langHint: "bg", media: { download: async () => ({ bytes: new Uint8Array([1, 2, 3]), contentType: "image/jpeg", name: "p.jpg" }) }, ...over });
  const last = () => messenger.sent.filter((s) => s.chatRef === CHAT).at(-1)?.text ?? "";
  const mine = () => messenger.sent.filter((s) => s.chatRef === CHAT).map((s) => s.text);
  const venueOf = async (chatRef = CHAT): Promise<Venue> => store.getVenue((await store.findMember(chatRef))!.venue_id);
  return { ...demo, d, bd, runs, messenger, clock, queued, settle, say, photo, last, mine, venueOf };
}
type Ctx = Awaited<ReturnType<typeof setup>>;

/** Answers every question up to the photos, which are left open. */
async function answerAll(t: Ctx, name = "Кафене Ъгъла") {
  await t.say("/start NEW");
  await t.say(name);
  await t.say("кафене");
  await t.say("ул. Раковски 5, София");
  await t.say("пон-пет 8-18, събота 9-14, неделя почивен ден");
  await t.say("0887 654 321, @ugula.cafe");
  await t.say("Домашни сладкиши, тишина и най-доброто капучино в квартала.");
  await t.say("Кафе:\nКапучино 3,20\nЕспресо 2,50");
  await t.say("готово"); // the menu takes as many messages as the owner needs
}

describe("starting a build", () => {
  it("answers t.me/<bot>?start=NEW from a chat with no venue with the first question, on a draft nobody can see", async () => {
    const t = await setup();
    await t.say("/start NEW");
    expect(t.mine()).toHaveLength(1);
    expect(t.last()).toMatch(/^Здравейте! Аз съм Claudia, асистент с изкуствен интелект\./);
    expect(t.last()).toMatch(/Въпрос 1 от 7: Как се казва заведението\?$/);
    const venue = await t.venueOf();
    expect(venue).toMatchObject({ status: "draft", template: BUILD_TEMPLATE, name: "" });
    expect(venue.slug).toMatch(/^draft-/);
    expect(chatBuildOf(venue)).toMatchObject({ chat_ref: CHAT, step: "name", part: "site", attempt: 0 });
    expect(await t.store.findMember(CHAT)).toMatchObject({ role: "owner", lang: "bg", last_seen_at: T0.toISOString() });
    expect(t.runs).toHaveLength(0);
  });
  it("starts with /new too, and in English for an English Telegram", async () => {
    const t = await setup();
    await t.say("/new", { langHint: "en" });
    expect(t.last()).toMatch(/^Hello! I'm Claudia, an AI assistant\./);
    expect(t.last()).toMatch(/Question 1 of 7: What is the venue called\?$/);
    expect((await t.venueOf()).wizard_draft).toMatchObject({ default_lang: "en" });
  });
  it("starts from a Messenger referral", async () => {
    const t = await setup();
    await handleInbound(t.d, { chatRef: "fb:900", kind: "text", text: "", referralCode: "new" });
    expect(t.messenger.sent.at(-1)).toMatchObject({ chatRef: "fb:900" });
    expect(t.messenger.sent.at(-1)?.text).toMatch(/Въпрос 1 от 7/);
  });
  it("is off without the switch: a stranger gets the no-access line as before, and /new is silent", async () => {
    const t = await setup({ builder: false });
    await t.say("/start NEW");
    expect(t.last()).toBe("Кодът е невалиден, изтекъл или вече използван. Поискайте нов от нас.");
    await t.say("/new");
    expect(t.mine()).toHaveLength(1);
    await t.say("здравейте");
    expect(t.last()).toBe("Този бот управлява сайта на конкретно заведение. Изпратете /start <код> с кода, който получихте от нас.");
    expect(await t.store.findMember(CHAT)).toBeNull();
  });
  it("tells a stranger how to start when the builder is on", async () => {
    const t = await setup();
    await t.say("здравейте");
    expect(t.last()).toBe("Този бот управлява сайта на конкретно заведение. Изпратете /start <код> с кода, който получихте от нас.\n\nНямате код? Напишете /new: ще направим сайт на вашето заведение тук, в чата, или ще свържем сайта, който вече имате.");
    expect(await t.store.findMember(CHAT)).toBeNull();
  });
  it("does not start a second venue from a chat that already manages one", async () => {
    const t = await setup();
    await handleInbound(t.d, { chatRef: "tg:1001", kind: "text", text: "/new" });
    expect(t.messenger.sent.at(-1)?.text).toBe("Този чат вече управлява Кафене „Ъгъла“. Нов сайт се започва от друг профил.");
    await handleInbound(t.d, { chatRef: "tg:1001", kind: "text", text: "/start NEW" });
    expect(t.messenger.sent.at(-1)?.text).toMatch(/^Вече сте свързани с Кафене „Ъгъла“/);
    expect((await t.store.findMember("tg:1001"))?.venue_id).toBe(t.venue.id);
    expect(await t.store.listVenues({ status: "draft" })).toHaveLength(0);
  });
  it("limits the builds one chat starts per day, and all chats together", async () => {
    const t = await setup();
    for (let i = 0; i < STARTS_PER_CHAT_PER_DAY; i++) {
      await t.say("/new");
      expect(t.last()).toMatch(/Въпрос 1 от 7/);
      await t.say("/cancel");
    }
    await t.say("/new");
    expect(t.last()).toBe("Днес от този чат вече са започнати няколко сайта. Опитайте пак утре.");
    expect(await t.store.findMember(CHAT)).toBeNull();
    t.clock.advance(24 * 3_600_000 + 1);
    await t.say("/new");
    expect(t.last()).toMatch(/Въпрос 1 от 7/);

    const capped = await setup({ maxPerDay: 1 });
    await capped.say("/new");
    await handleInbound(capped.d, { chatRef: "tg:7002", kind: "text", text: "/new", langHint: "bg" });
    expect(capped.messenger.sent.at(-1)).toMatchObject({ chatRef: "tg:7002", text: "В момента не мога да започна нов сайт. Опитайте пак утре." });
    expect(await capped.store.findMember("tg:7002")).toBeNull();
  });
});

describe("the questions", () => {
  it("asks the seven questions in order and keeps each answer as written", async () => {
    const t = await setup();
    await t.say("/start NEW");
    await t.say("Кафене Ъгъла");
    expect(t.last()).toBe("Приятно ми е, Кафене Ъгъла!\n\nВъпрос 2 от 7: Какво е заведението? Например кафене, бар, ресторант или пекарна.");
    expect(t.messenger.raw.at(-1)).toContain("⟦Кафене Ъгъла⟧"); // the name stays as written in any language
    await t.say("кафене");
    expect(t.last()).toMatch(/^Въпрос 3 от 7: Какъв е адресът\?/);
    await t.say("ул. Раковски 5, София");
    expect(t.last()).toMatch(/^Въпрос 4 от 7: Какво е работното време\?/);
    await t.say("пон-пет 8-18");
    expect(t.last()).toMatch(/^Въпрос 5 от 7: Телефон за връзка и Instagram/);
    await t.say("0887 654 321");
    expect(t.last()).toMatch(/^Въпрос 6 от 7: С какво е специално мястото\?/);
    await t.say("пропусни");
    expect(t.last()).toMatch(/^Въпрос 7 от 7: Менюто\./);
    await t.say("Капучино 3,20");
    expect(t.last()).toBe("Записах ястията. Допишете още, пратете снимки на менюто или на ястията, или напишете „готово“."); // the menu stays open
    await t.say("Еспресо 2,50");
    expect(chatBuildOf(await t.venueOf())).toMatchObject({ step: "menu", answers: { menu: "Капучино 3,20\nЕспресо 2,50" } });
    await t.say("Лате 3.80\nЧай 2");
    await t.say("готово");
    expect(t.last()).toMatch(/^Последно: снимки на мястото\./);
    await t.say("Айрян 1,50"); // a dish remembered while the photos are asked for is still added
    expect(t.last()).toBe("Записах ястията.\n\nПратете снимки или напишете „готово“.");
    const venue = await t.venueOf();
    expect(venue.status).toBe("draft");
    expect(venue.wizard_draft?.name).toBe("Кафене Ъгъла");
    expect(chatBuildOf(venue)).toMatchObject({ step: "photos", answers: { type: "кафене", address: "ул. Раковски 5, София", hours: "пон-пет 8-18", contact: "0887 654 321", special: "", menu: "Капучино 3,20\nЕспресо 2,50\nЛате 3.80\nЧай 2\nАйрян 1,50" } });
    expect(t.runs).toHaveLength(0); // the agent never sees the answers
    expect(t.queued).toHaveLength(0);
  });
  it("asks for the name again until it is one", async () => {
    const t = await setup();
    await t.say("/new");
    for (const bad of ["?", "a", "x".repeat(81)]) {
      await t.say(bad);
      expect(t.last()).toBe("Трябва ми името на заведението, от 2 до 80 знака. Как се казва?");
    }
    expect(chatBuildOf(await t.venueOf())?.step).toBe("name");
    await t.say("COFFIQUE"); // eight capital letters look like one of our codes; from this chat they are the name
    expect(t.last()).toMatch(/^Приятно ми е, COFFIQUE!/);
  });
  it("takes a spoken answer, and asks for text when voice is off", async () => {
    const heard = await setup({ transcribe: async () => ({ text: " ул. Раковски 5, София ", lang: "bg" }) });
    await heard.say("/new");
    await heard.say("Ъгъла");
    await heard.say("кафене");
    await handleInbound(heard.d, { chatRef: CHAT, kind: "voice", langHint: "bg", media: { download: async () => ({ bytes: new Uint8Array([1]), contentType: "audio/ogg" }) } });
    expect(heard.mine().slice(-2)).toEqual(["🎤 Чух: „ул. Раковски 5, София“", expect.stringMatching(/^Въпрос 4 от 7/)]);
    expect(chatBuildOf(await heard.venueOf())?.answers.address).toBe("ул. Раковски 5, София");
    expect(heard.runs).toHaveLength(0);

    const mute = await setup();
    await mute.say("/new");
    await handleInbound(mute.d, { chatRef: CHAT, kind: "voice", langHint: "bg", media: { download: async () => ({ bytes: new Uint8Array([1]), contentType: "audio/ogg" }) } });
    expect(mute.last()).toBe("Гласовите съобщения не са включени тук. Моля, напишете отговора.");
    expect(chatBuildOf(await mute.venueOf())?.step).toBe("name");
  });
  it("follows the owner's language from a sentence, never from the name", async () => {
    const t = await setup();
    await t.say("/new", { langHint: "en" });
    await t.say("Кафене при Мария"); // a name says nothing about the language
    expect(t.last()).toMatch(/^Nice to meet you, Кафене при Мария!\n\nQuestion 2 of 7/);
    await t.say("Малко семейно кафене в центъра");
    expect(t.last()).toMatch(/^Въпрос 3 от 7/);
    expect((await t.store.findMember(CHAT))?.lang).toBe("bg");
  });
  it("does not switch an English owner to Bulgarian for a menu with prices in лв", async () => {
    const t = await setup();
    await t.say("/new", { langHint: "en" });
    for (const a of ["Urban", "skip", "skip", "skip", "skip", "skip"]) await t.say(a, { langHint: "en" });
    await t.say("Margherita 30cm 12.50\nDiavola 32 cm - 14 лв", { langHint: "en" });
    expect(t.last()).toBe("Noted the dishes. Type more, send photos of the menu or of the dishes, or write “done”.");
    expect((await t.store.findMember(CHAT))?.lang).toBe("en");
  });
  it("keeps a photo that arrives before the photos are asked for, so nobody sends it twice", async () => {
    const t = await setup();
    await t.say("/new");
    await t.say("Ъгъла");
    await Promise.all([t.photo(), t.photo()]); // an album: one line for both
    const q2 = "Въпрос 2 от 7: Какво е заведението? Например кафене, бар, ресторант или пекарна.";
    expect(t.mine().filter((x) => x === `Запазих снимката за сайта.\n\n${q2}`)).toHaveLength(1);
    await t.say("кафене");
    await t.photo("това е менюто ни"); // the caption says what it is
    expect(t.last()).toMatch(/^Запазих снимката на менюто\.\n\nВъпрос 3 от 7/);
    const id = (await t.venueOf()).id;
    expect(await t.store.listMediaByPathPrefix(id, PLACE_PREFIX)).toHaveLength(2);
    expect(await t.store.listMediaByPathPrefix(id, MENU_PREFIX)).toHaveLength(1);
    expect(chatBuildOf(await t.venueOf())?.step).toBe("address"); // a photo is not an answer
    for (let i = 0; i < 5; i++) await t.say("пропусни");
    expect(t.last()).toMatch(/^Вече имам 2 снимки от вас\.\n\nПоследно: снимки на мястото\./);
    await t.say("готово");
    await t.settle();
    const venue = await t.venueOf();
    expect(venue.status).toBe("live");
    expect(venue.cover_media_id).not.toBeNull(); // the early photos are on the site
  });
  it("does not keep a photo before the owner chose a website, or for social media alone", async () => {
    const t = await setup({ askPart: true });
    await t.say("/new");
    await t.photo();
    expect(t.last()).toMatch(/^Продължаваме оттам, докъдето стигнахме\.\n\nЗа какво да ви помагам\?/);
    await t.say("2");
    await t.photo();
    expect(t.last()).toBe("Продължаваме оттам, докъдето стигнахме.\n\nКак се казва бизнесът ви?");
    expect((await t.store.getSite((await t.venueOf()).id)).media).toHaveLength(0);
  });
  it("answers a file it cannot open (a PDF of the menu, a video) instead of staying silent", async () => {
    const t = await setup();
    await t.say("/new");
    await t.say("Ъгъла");
    await handleInbound(t.d, { chatRef: CHAT, kind: "other", langHint: "bg" });
    expect(t.last()).toBe("Този файл не мога да отворя тук. Пратете го като снимка или го напишете с думи.\n\nВъпрос 2 от 7: Какво е заведението? Например кафене, бар, ресторант или пекарна.");
    expect(chatBuildOf(await t.venueOf())?.step).toBe("type");
  });
  it("stores menu photos and place photos apart, and answers an album once", async () => {
    const t = await setup();
    await answerAll(t);
    const id = (await t.venueOf()).id;
    // The menu question was answered with text above; open another build to send menu photos.
    expect(await t.store.listMediaByPathPrefix(id, MENU_PREFIX)).toHaveLength(0);
    await Promise.all([t.photo(), t.photo(), t.photo()]);
    expect(await t.store.listMediaByPathPrefix(id, PLACE_PREFIX)).toHaveLength(3);
    expect(t.mine().filter((x) => x === "Получих снимката. Пратете още или напишете „готово“.")).toHaveLength(1);
    t.clock.advance(60_000);
    await t.photo();
    expect(t.mine().filter((x) => x === "Получих снимката. Пратете още или напишете „готово“.")).toHaveLength(2);
    for (let i = 0; i < MAX_PLACE_PHOTOS; i++) await t.photo();
    expect(await t.store.listMediaByPathPrefix(id, PLACE_PREFIX)).toHaveLength(MAX_PLACE_PHOTOS); // no more than the site shows
    await t.say("какво сега?");
    expect(t.last()).toBe("Пратете снимки или напишете „готово“.");

    const m = await setup();
    await m.say("/new");
    for (const a of ["Ъгъла", "кафене", "-", "-", "-", "-"]) await m.say(a);
    await m.photo();
    expect(m.last()).toBe("Получих снимката за менюто. Пратете още или напишете „готово“.");
    await m.photo("готово"); // a caption that says done ends the question
    const mid = (await m.venueOf()).id;
    expect(await m.store.listMediaByPathPrefix(mid, MENU_PREFIX)).toHaveLength(2);
    expect(m.last()).toMatch(/^Последно: снимки на мястото\./);
  });
  it("refuses a photo over 5 MB and one that is not an image", async () => {
    const t = await setup();
    await answerAll(t);
    await t.photo(undefined, { media: { download: async () => ({ bytes: new Uint8Array(5 * 1024 * 1024 + 1), contentType: "image/jpeg" }) } });
    expect(t.last()).toMatch(/^Снимката е над 5 MB/);
    await t.photo(undefined, { media: { download: async () => ({ bytes: new Uint8Array([1]), contentType: "application/pdf", name: "menu.pdf" }) } });
    expect(t.last()).toBe("Не успях да изтегля снимката. Опитайте отново.");
    expect(await t.store.listMediaByPathPrefix((await t.venueOf()).id, PLACE_PREFIX)).toHaveLength(0);
  });
});

describe("the town of an address", () => {
  const TOWN_Q = "В кой град или село е адресът?";
  const Q4 = "Въпрос 4 от 7: Какво е работното време? Например „пон-пет 8-18, събота 9-14, неделя почивен ден“.";
  /** Up to the address question, which is left open. */
  async function toAddress(t: Ctx) {
    await t.say("/start NEW");
    await t.say("Кафене Ъгъла");
    await t.say("кафене");
  }

  it("asks which town when the address names none, once, and adds the reply to the address", async () => {
    const t = await setup();
    await toAddress(t);
    await t.say("ул. Шипка 12");
    expect(t.last()).toBe(TOWN_Q);
    expect(chatBuildOf(await t.venueOf())).toMatchObject({ step: "hours", ask_town: "open", answers: { address: "ул. Шипка 12", hours: "" } });
    await t.say("в София");
    expect(t.last()).toBe(`Записах адреса.\n\n${Q4}`);
    expect(chatBuildOf(await t.venueOf())).toMatchObject({ step: "hours", ask_town: "done", answers: { address: "ул. Шипка 12, София", hours: "" } });
    // The site is published with the whole address.
    for (const a of ["пон-пет 8-18", "0887 654 321", "пропусни", "готово", "готово"]) await t.say(a);
    await t.settle();
    expect(await t.venueOf()).toMatchObject({ status: "live", address: "ул. Шипка 12, София" });
  });

  it("does not ask when the address names its town", async () => {
    const t = await setup();
    await toAddress(t);
    await t.say("ул. Раковски 5, София");
    expect(t.last()).toBe(Q4);
    expect(chatBuildOf(await t.venueOf())?.ask_town).toBeUndefined();
  });

  it("does not ask when the address was skipped", async () => {
    const t = await setup();
    await toAddress(t);
    await t.say("пропусни");
    expect(t.last()).toBe(Q4);
    expect(t.mine()).not.toContain(TOWN_Q);
  });

  it("goes on without a town for “skip”, an emoji, its own question sent back or a question, and never asks twice", async () => {
    for (const [reply, lead] of [["пропусни", ""], ["🤷", ""], [TOWN_Q, ""], ["защо ви е градът?", "На въпроси отговарям, щом сайтът е готов; сега само събирам отговорите за него. Ако нямате отговор, напишете „пропусни“.\n\n"]] as const) {
      const t = await setup();
      await toAddress(t);
      await t.say("ул. Шипка 12");
      expect(t.last(), reply).toBe(TOWN_Q);
      await t.say(reply);
      expect(t.last(), reply).toBe(`${lead}${Q4}`);
      expect(chatBuildOf(await t.venueOf()), reply).toMatchObject({ step: "hours", ask_town: "done", answers: { address: "ул. Шипка 12" } });
      await t.say("пон-пет 8-18");
      expect(t.last(), reply).toMatch(/^Въпрос 5 от 7/);
      expect(t.mine().filter((x) => x.includes(TOWN_Q)), reply).toHaveLength(1);
    }
  });

  it("takes a reply that is longer than a town's name as the answer to the question that was due", async () => {
    const t = await setup();
    await toAddress(t);
    await t.say("ул. Шипка 12");
    const long = "работим всеки ден от осем сутринта до шест вечерта, а в неделя почиваме, освен по празници";
    await t.say(long);
    expect(t.last()).toMatch(/^Въпрос 5 от 7/);
    expect(chatBuildOf(await t.venueOf())).toMatchObject({ step: "contact", ask_town: "done", answers: { address: "ул. Шипка 12", hours: long } });
  });

  it("brings the town question back after a photo or a command, and keeps the photo", async () => {
    const t = await setup();
    await toAddress(t);
    await t.say("ул. Шипка 12");
    await t.photo();
    expect(t.last()).toBe(`Запазих снимката за сайта.\n\n${TOWN_Q}`);
    await t.say("/start");
    expect(t.last()).toBe(`Продължаваме оттам, докъдето стигнахме.\n\n${TOWN_Q}`);
    await t.say("Пловдив");
    expect(t.last()).toBe(`Записах адреса.\n\n${Q4}`);
    expect(chatBuildOf(await t.venueOf())?.answers.address).toBe("ул. Шипка 12, Пловдив");
  });

  it("asks in English too, and takes a whole address as the new one", async () => {
    const t = await setup();
    await t.say("/new", { langHint: "en" });
    await t.say("Corner Cafe", { langHint: "en" });
    await t.say("cafe", { langHint: "en" });
    await t.say("12 Shipka St", { langHint: "en" });
    expect(t.last()).toBe("Which town or city is the address in?");
    await t.say("12 Shipka Street, Sofia", { langHint: "en" });
    expect(t.last()).toMatch(/^Noted: the address\.\n\nQuestion 4 of 7:/);
    expect(chatBuildOf(await t.venueOf())?.answers.address).toBe("12 Shipka Street, Sofia");
  });
});

describe("a build on Messenger", () => {
  it("takes an answer with a link in it: Messenger sends the link with a preview card", async () => {
    // The first Messenger build (2026-12-21) froze at the question about the phone and Instagram: the owner pasted her Instagram
    // link, the message arrived with a "fallback" attachment, and the whole message was dropped without a reply.
    const t = await setup();
    const FB = "fb:9001";
    const fetchUrl = async () => ({ bytes: new Uint8Array([1]), contentType: "image/jpeg" });
    const event = (mid: string, message: Record<string, unknown>) => ({ object: "page", entry: [{ id: "PAGE1", time: 1, messaging: [{ sender: { id: "9001" }, recipient: { id: "PAGE1" }, timestamp: 1, message: { mid, ...message } }] }] });
    const receive = async (mid: string, message: Record<string, unknown>) => {
      for (const m of parseMetaWebhook(event(mid, message), { waDownload: fetchUrl, fetchUrl })) await handleInbound(t.d, m);
    };
    const last = () => t.messenger.sent.filter((s) => s.chatRef === FB).at(-1)?.text ?? "";
    for (const [i, text] of ["/new", "Кафене Ъгъла", "кафене", "ул. Раковски 5, София", "пон-пет 8-18"].entries()) await receive(`m${i}`, { text });
    expect(last()).toMatch(/^Въпрос 5 от 7: Телефон за връзка и Instagram/);
    const link = "0887 654 321, https://www.instagram.com/ugula.cafe";
    await receive("m9", { text: link, attachments: [{ type: "fallback", payload: { url: "https://l.facebook.com/l.php?u=https%3A%2F%2Fwww.instagram.com%2Fugula.cafe", title: "Кафене Ъгъла" } }] });
    expect(last()).toMatch(/^Въпрос 6 от 7: С какво е специално мястото\?/); // answered, and the next question is asked
    expect(chatBuildOf(await t.venueOf(FB))).toMatchObject({ step: "special", answers: { contact: link } });
    // A file Claudia cannot open gets an answer too, and the question stays open.
    await receive("m10", { attachments: [{ type: "file", payload: { url: "https://cdn/menu.pdf" } }] });
    expect(last()).toMatch(/^Този файл не мога да отворя тук\.[^\n]*\n\nВъпрос 6 от 7/);
  });
});

describe("commands while building", () => {
  it("/cancel deletes what was started; the chat is a stranger again", async () => {
    const t = await setup();
    await answerAll(t);
    await t.photo();
    const id = (await t.venueOf()).id;
    await t.say("/cancel");
    expect(t.last()).toBe("Изтрих започнатото. Когато решите, /new започва отначало.");
    expect(await t.store.findMember(CHAT)).toBeNull();
    await expect(t.store.getVenue(id)).rejects.toThrow();
    expect([...t.store.files.keys()].filter((k) => k.startsWith(`${id}/`))).toHaveLength(0);
  });
  it("/help, /start and other commands bring the open question back", async () => {
    const t = await setup();
    await t.say("/new");
    await t.say("Ъгъла");
    const q2 = "Въпрос 2 от 7: Какво е заведението? Например кафене, бар, ресторант или пекарна.";
    await t.say("/help");
    expect(t.last()).toMatch(/^Правим сайта на вашето заведение с няколко въпроса\./);
    expect(t.last().endsWith(q2)).toBe(true);
    await t.say("/start");
    expect(t.last()).toBe(`Продължаваме оттам, докъдето стигнахме.\n\n${q2}`);
    await t.say("/start NEW");
    expect(t.last()).toBe(`Продължаваме оттам, докъдето стигнахме.\n\n${q2}`);
    await t.say("/menu");
    expect(t.last()).toBe(`Това ще работи, щом сайтът е готов. Нека първо го довършим.\n\n${q2}`);
    await t.say("/skip"); // an answer, not a command
    expect(t.last()).toMatch(/^Въпрос 3 от 7/);
    expect(t.runs).toHaveLength(0);
    expect(await t.store.listVenues({ status: "draft" })).toHaveLength(1);
  });
  it("/lang changes the language of the questions", async () => {
    const t = await setup();
    await t.say("/new");
    await t.say("/lang en");
    expect(t.last()).toBe("Language set to English.\n\nQuestion 1 of 7: What is the venue called?");
    expect((await t.store.findMember(CHAT))?.lang).toBe("en");
    await t.say("/lang xx");
    expect(t.last()).toBe("Use /lang bg or /lang en.");
  });
  it("still links the chat with a real code, and refuses a bad one without losing the question", async () => {
    const t = await setup();
    await t.say("/new");
    await t.say("/start BADCODE12");
    expect(t.last()).toBe("Кодът е невалиден, изтекъл или вече използван. Поискайте нов от нас.\n\nВъпрос 1 от 7: Как се казва заведението?");
    const code = await t.store.createInvite(t.venue.id, "owner", "2026-12-22T00:00:00.000Z");
    await t.say(`/start ${code}`);
    expect((await t.store.findMember(CHAT))?.venue_id).toBe(t.venue.id);
    expect(t.mine().some((x) => /^Свързахте се като собственик на Кафене „Ъгъла“/.test(x))).toBe(true);
  });
});

describe("the build", () => {
  it("publishes the answers as a live site in the builder's design, at an address from the name", async () => {
    const t = await setup();
    await answerAll(t);
    await t.photo();
    await t.photo();
    await t.photo();
    const draft = await t.venueOf();
    await t.say("готово");
    expect(t.last()).toBe("Благодаря! Правя сайта. Отнема около минута.");
    expect(chatBuildOf(await t.venueOf())).toMatchObject({ step: "building", attempt: 1, building_at: T0.toISOString() });
    await t.settle();

    const venue = await t.store.getVenue(draft.id);
    expect(venue).toMatchObject({
      status: "live", created_via: "chat", template: "crema", site_mode: "claudia", wizard_draft: null, slug: "kafene-agala", name: "Кафене Ъгъла", business_type: "cafe",
      address: "ул. Раковски 5, София", phone: "0887 654 321", instagram: "ugula.cafe", default_lang: "bg", tz: "Europe/Sofia",
    });
    expect(venue.hours).toEqual({ ...Object.fromEntries(WEEKDAYS.map((w) => [w, { open: "08:00", close: "18:00" }])), sat: { open: "09:00", close: "14:00" }, sun: null });
    expect(venue.about_bg).toBe("Домашни сладкиши, тишина и най-доброто капучино в квартала.");
    expect(venue.about_en).toBe(venue.about_bg); // without a model the owner's words stand in both languages
    const site = await t.store.getSite(venue.id);
    expect(site.categories.map((c) => c.name_bg)).toEqual(["Кафе"]);
    expect(site.items.map((i) => [i.name_bg, i.price_eur])).toEqual([["Капучино", 3.2], ["Еспресо", 2.5]]);
    const place = await t.store.listMediaByPathPrefix(venue.id, PLACE_PREFIX);
    expect(venue.cover_media_id).toBe(place[0].id); // the first photo is the cover
    expect(site.media.filter((m) => m.is_gallery).map((m) => m.id).sort()).toEqual([place[1].id, place[2].id].sort());
    // The owner is already in the chat: no code is made, and the chat owns the live venue.
    expect(await t.store.findOpenInvite(venue.id, "owner", T0.toISOString())).toBeNull();
    expect(await t.store.findMember(CHAT)).toMatchObject({ venue_id: venue.id, role: "owner" });

    const ready = t.last();
    expect(ready).toMatch(/^Готово! Сайтът на Кафене Ъгъла е тук:\nhttps:\/\/site\.example\/kafene-agala\n\n/);
    expect(ready).not.toContain("Какво още липсва"); // everything was given
    expect(ready).toContain("Оттук нататък просто ми пишете какво да променя");
    // What the owner can do next, with words to copy: a price, a new dish, an offer, a promotion, a photo.
    for (const example of ["• „Капучиното става 3,20“ (нова цена)", "• „Добави сандвич с кашкавал за 4,50“ (ново ястие)", "(оферта за деня)", "20% отстъпка на тортите до неделя“ (промоция)", "• или пратете снимка"]) expect(ready, example).toContain(example);
    expect(builderCopy("en").next("fb")).toBe(
      "From now on just tell me what to change. For example:\n• “Cappuccino is 3.20 now” (a new price)\n• “Add a cheese sandwich for 4.50” (a new dish)\n• “Today's special: chicken soup for 4.20” (an offer for the day)\n• “Put up a notice: 20% off all cakes until Sunday” (a promotion)\n• “The banitsa is sold out” or “We're closed on 24 December”\n• or send a photo and say where it goes\nI show you the change and you put it live with ✅.",
    );
    expect(builderCopy("en").next("tg")).toMatch(/put it live with ✅; \/undo reverts the last one\.$/);
    expect(ready).toContain(`Табло (пазете линка, той е вашият ключ): ${BASE}/admin/kafene-agala?key=${await t.store.getAdminToken(venue.id)}`);
    expect(t.messenger.raw.at(-1)).toContain("⟦Кафене Ъгъла⟧");

    // From here on the chat is an ordinary owner chat: the next message goes to the agent.
    await t.say("Капучиното става 3,50");
    expect(t.runs).toHaveLength(1);
    expect(t.runs[0]).toMatchObject({ venueId: venue.id, chatRef: CHAT, text: "Капучиното става 3,50" });
  });
  it("publishes with everything skipped, and says what is missing", async () => {
    const t = await setup();
    await t.say("/new");
    await t.say("Ъгъла");
    for (let i = 0; i < 6; i++) await t.say("пропусни");
    expect(t.last()).toMatch(/^Последно: снимки на мястото\./);
    await t.say("пропусни");
    await t.settle();
    const venue = await t.venueOf();
    // The demo venue already has the address "agala": this one gets the next free one.
    expect(venue).toMatchObject({ status: "live", slug: "agala-2", name: "Ъгъла", address: "", phone: "", about_bg: "", cover_media_id: null });
    expect(venue.hours).toEqual(DEFAULT_HOURS);
    expect((await t.store.getSite(venue.id)).items).toHaveLength(0);
    const ready = t.last();
    expect(ready).toContain("Какво още липсва:\n• Работното време е примерно.");
    for (const line of ["• Менюто е празно.", "• Няма снимки.", "• Няма адрес.", "• Няма телефон.", "• Текстовете са кратки."]) expect(ready, line).toContain(line);
    expect(ready).not.toContain("Не успях да прочета");
  });
  it("lets Claude write the texts and read the menu photos when there is a key", async () => {
    const hours = Object.fromEntries(WEEKDAYS.map((w) => [w, { closed: false, open: "08:00", close: "20:00" }])) as ComposeOutput["hours"];
    const composed: ComposeOutput = {
      business_type: "cafe", address: "ул. Раковски 5, София", phone: "0887 654 321", instagram: "ugula.cafe", hours_given: true, hours,
      tagline_bg: "Кафе и тишина на ъгъла", tagline_en: "Coffee and quiet on the corner", about_bg: "Малко квартално кафене.", about_en: "A small neighbourhood café.",
      welcome_bg: "Добре дошли!", welcome_en: "Welcome!", footer_note_bg: "Приемаме карти.", footer_note_en: "Cards accepted.",
      menu: [{ name_bg: "Кафе", name_en: "Coffee", items: [{ name_bg: "Капучино", name_en: "Cappuccino", desc_bg: "", desc_en: "", price_eur: 3.2, currency_seen: "EUR", allergens: [7] }] }],
    };
    const read: ExtractResult = {
      categories: [
        { name_bg: "Кафе", name_en: "Coffee", items: [{ name_bg: "Еспресо", name_en: "Espresso", desc_bg: "", desc_en: "", price_eur: 5, currency_seen: "BGN", allergens: [] }] },
        { name_bg: "Закуски", name_en: "Breakfast", items: [{ name_bg: "Баница", name_en: "Banitsa", desc_bg: "", desc_en: "", price_eur: 0, currency_seen: "unknown", allergens: [] }, { name_bg: "Кроасан", name_en: "Croissant", desc_bg: "", desc_en: "", price_eur: 2.8, currency_seen: "EUR", allergens: [1] }] },
      ],
      notes_bg: "",
      notes_en: "",
    };
    const fake = fakeClient({ compose_site: toolUse("compose_site", composed), extract_menu: toolUse("extract_menu", read) });
    const t = await setup({ client: fake.client });
    await t.say("/new");
    for (const a of ["Кафене Мария", "кафене", "ул. Раковски 5, София", "всеки ден 8-20", "0887 654 321 @ugula.cafe", "Тихо квартално място."]) await t.say(a);
    await t.photo();
    await t.photo();
    await t.say("готово");
    await t.say("пропусни");
    await t.settle();

    // The third call asks what each photo shows (a dish, the place, a written menu); it has no reply here, so nothing is placed.
    expect(fake.calls.map((c) => c.tool)).toEqual(["compose_site", "extract_menu", "place_photos"]);
    const images = (fake.calls[1].params.messages as { content: { type: string; source?: { media_type: string; data: string } }[] }[])[0].content.filter((b) => b.type === "image");
    expect(images).toHaveLength(2);
    expect(images[0].source).toEqual({ type: "base64", media_type: "image/jpeg", data: Buffer.from([1, 2, 3]).toString("base64") });

    const venue = await t.venueOf();
    expect(venue).toMatchObject({ status: "live", slug: "kafene-mariya", tagline_bg: "Кафе и тишина на ъгъла", tagline_en: "Coffee and quiet on the corner", about_en: "A small neighbourhood café." });
    const site = await t.store.getSite(venue.id);
    expect(site.texts.find((x) => x.key === "welcome")).toMatchObject({ text_bg: "Добре дошли!", text_en: "Welcome!" });
    // The typed dishes and the ones read from the photos, under the same section when the names match; the dish without a price is left out.
    expect(site.categories.map((c) => c.name_en)).toEqual(["Coffee", "Breakfast"]);
    expect(site.items.map((i) => [i.name_en, i.price_eur])).toEqual([["Cappuccino", 3.2], ["Espresso", 2.56], ["Croissant", 2.8]]);
    expect(t.last()).toContain("• Пропуснах ястията без цена.");
    expect(t.last()).toContain("• Няма снимки.");
    expect(t.last()).not.toContain("Менюто е празно");
    expect(site.items.every((i) => i.image_media_id === null)).toBe(true);
    expect(t.last()).not.toContain("Сложих");
    // Three paid calls from the server's daily allowance.
    expect(await t.store.bumpRateLimit(aiRateLimitKeys(venue.id).global, 24 * 3_600_000, 4, T0.toISOString())).toBe(true);
    expect(await t.store.bumpRateLimit(aiRateLimitKeys(venue.id).global, 24 * 3_600_000, 4, T0.toISOString())).toBe(false);
  });
  it("publishes nothing when the words in a menu photo break the rules, though the answers were fine", async () => {
    const trap: ExtractResult = { categories: [{ name_bg: "Награди", name_en: "Prizes", items: [{ name_bg: "Въведете картата си", name_en: "Enter your card number", desc_bg: "", desc_en: "", price_eur: 1, currency_seen: "EUR", allergens: [] }] }], notes_bg: "", notes_en: "" };
    const fake = fakeClient({ extract_menu: toolUse("extract_menu", trap) });
    const t = await setup({ client: fake.client, moderate: async (c) => (c.texts.join(" ").includes("Enter your card number") ? { ok: false, by: "model", reason: "scam: x" } : { ok: true }) });
    await t.say("/new");
    for (const a of ["Ъгъла", "ресторант", "-", "-", "-", "-"]) await t.say(a);
    await t.photo();
    await t.say("готово");
    await t.say("пропусни");
    await t.settle();
    expect(t.last()).toContain("Не можем да публикуваме този сайт");
    expect(await t.venueOf()).toMatchObject({ status: "draft" });
    expect(chatBuildOf(await t.venueOf())?.step).toBe("name");
  });
  it("puts a photo of a dish sent while the menu was asked for on that dish, and shows the other pictures with the photos of the place", async () => {
    const nothingRead: ExtractResult = { categories: [], notes_bg: "", notes_en: "" };
    const shows = { photos: [{ photo: 1, shows: "dish", dish: 2 }, { photo: 2, shows: "menu", dish: 0 }, { photo: 3, shows: "dish", dish: 0 }, { photo: 4, shows: "place", dish: 0 }] };
    const fake = fakeClient({ extract_menu: toolUse("extract_menu", nothingRead), place_photos: toolUse("place_photos", shows) }); // compose_site throws: the rules write the site
    const t = await setup({ client: fake.client });
    await t.say("/new");
    for (const a of ["Ъгъла", "ресторант", "-", "-", "-", "-"]) await t.say(a);
    await t.say("Вода 3\nСьомга 20");
    await t.photo("нашата сьомга"); // the dish itself, with the owner's words
    expect(t.last()).toBe("Получих снимката за менюто. Пратете още или напишете „готово“.");
    await t.photo(); // a page of the written menu
    await t.photo(); // a dessert that is not on the menu
    await t.photo(); // the terrace, sent early
    const draft = await t.venueOf();
    const [salmon, , dessert, terrace] = await t.store.listMediaByPathPrefix(draft.id, MENU_PREFIX);
    expect(chatBuildOf(draft)?.photo_notes).toEqual({ [salmon.id]: "нашата сьомга" });
    await t.say("готово");
    await t.say("пропусни"); // no photos of the place
    await t.settle();

    // The model saw the four photos in order, the owner's words with the first, and the dishes by number.
    const asked = fake.calls.find((c) => c.tool === "place_photos")!;
    const content = (asked.params.messages as { content: { type: string; text?: string }[] }[])[0].content;
    expect(content.filter((b) => b.type === "image")).toHaveLength(4);
    expect(content[0].text).toBe('Photo 1. The owner wrote with it: "нашата сьомга":');
    expect(content[2].text).toBe("Photo 2:");
    expect(content.at(-1)?.text).toContain("1. Вода");
    expect(content.at(-1)?.text).toContain("2. Сьомга");

    const venue = await t.venueOf();
    const site = await t.store.getSite(venue.id);
    expect(site.items.map((i) => [i.name_bg, i.image_media_id])).toEqual([["Вода", null], ["Сьомга", salmon.id]]);
    // The dessert and the terrace are shown (first = cover); the written menu is not.
    expect(venue.cover_media_id).toBe(dessert.id);
    expect(site.media.filter((m) => m.is_gallery).map((m) => m.id)).toEqual([terrace.id]);
    const ready = t.last();
    expect(ready).toContain("Сложих снимката ви на „Сьомга“.");
    expect(ready).not.toContain("Няма снимки");
    expect(ready).not.toContain("Не успях да прочета");
  });
  it("adds a dish written with its price under a photo to the menu, and keeps the photos of the place first", async () => {
    const shows = { photos: [{ photo: 1, shows: "dish", dish: 1 }, { photo: 2, shows: "dish", dish: 1 }] }; // the same dish twice: the first keeps it
    const fake = fakeClient({ extract_menu: { stop_reason: "refusal", content: [] }, place_photos: toolUse("place_photos", shows) });
    const t = await setup({ client: fake.client });
    await t.say("/new");
    for (const a of ["Ъгъла", "ресторант", "-", "-", "-", "-"]) await t.say(a);
    await t.photo("Сьомга 20");
    expect(t.last()).toBe("Записах ястията. Допишете още, пратете снимки на менюто или на ястията, или напишете „готово“.");
    expect(chatBuildOf(await t.venueOf())).toMatchObject({ step: "menu", answers: { menu: "Сьомга 20" } });
    await t.photo();
    await t.say("готово");
    await t.photo(); // a photo of the place
    await t.say("готово");
    await t.settle();
    const venue = await t.venueOf();
    const site = await t.store.getSite(venue.id);
    const [first, second] = await t.store.listMediaByPathPrefix(venue.id, MENU_PREFIX);
    const [room] = await t.store.listMediaByPathPrefix(venue.id, PLACE_PREFIX);
    expect(site.items.map((i) => [i.name_bg, i.price_eur, i.image_media_id])).toEqual([["Сьомга", 20, first.id]]);
    expect(venue.cover_media_id).toBe(room.id);
    expect(site.media.filter((m) => m.is_gallery).map((m) => m.id)).toEqual([second.id]);
    // The menu reader refused, but no photo was a written menu: there is nothing to send again.
    expect(t.last()).not.toContain("Не успях да прочета");
  });
  it("still publishes when the menu photos cannot be read, and asks for them again", async () => {
    const fake = fakeClient({ extract_menu: { stop_reason: "refusal", content: [] } }); // compose_site throws: the rules write the site
    const t = await setup({ client: fake.client });
    await t.say("/new");
    for (const a of ["Ъгъла", "бар", "-", "-", "-", "-"]) await t.say(a);
    await t.photo();
    await t.say("готово");
    await t.say("готово");
    await t.settle();
    const venue = await t.venueOf();
    expect(venue).toMatchObject({ status: "live", business_type: "bar" });
    expect(t.last()).toContain("• Не успях да прочета снимките на менюто.");
    expect(t.last()).not.toContain("Менюто е празно");
  });
  it("builds by rules once the day's AI allowance is used up", async () => {
    const fake = fakeClient({});
    const t = await setup({ client: fake.client });
    await answerAll(t);
    const id = (await t.venueOf()).id;
    for (let i = 0; i < AI_GLOBAL_PER_DAY; i++) await t.store.bumpRateLimit(aiRateLimitKeys(id).global, 24 * 3_600_000, AI_GLOBAL_PER_DAY, T0.toISOString());
    await t.say("готово");
    await t.settle();
    expect(fake.calls).toHaveLength(0);
    expect(await t.venueOf()).toMatchObject({ status: "live", about_bg: "Домашни сладкиши, тишина и най-доброто капучино в квартала." });
  });
  it("builds once for two “done” messages, and again when a build died", async () => {
    const t = await setup();
    await answerAll(t);
    await t.say("готово");
    await t.say("готово");
    expect(t.last()).toBe("Още малко, сайтът се прави в момента.");
    expect(t.queued).toHaveLength(1);
    // The function that was building died: after a while the owner's next message starts the build again.
    t.queued.length = 0;
    t.clock.advance(BUILD_STALE_MS + 1);
    await t.say("готово ли е?");
    expect(t.last()).toBe("Благодаря! Правя сайта. Отнема около минута.");
    expect(t.queued).toHaveLength(1);
    expect(chatBuildOf(await t.venueOf())?.attempt).toBe(2);
    await t.settle();
    expect((await t.venueOf()).status).toBe("live");
  });
  it("opens the last question again when the build fails, and the next “done” builds", async () => {
    const t = await setup();
    await answerAll(t);
    const id = (await t.venueOf()).id;
    const claim = t.store.claimPublish.bind(t.store);
    let failed = false;
    t.store.claimPublish = async (...a: Parameters<typeof claim>) => {
      if (!failed) return (failed = true), false; // another publish seems to hold the draft
      return claim(...a);
    };
    await t.say("готово");
    await t.settle();
    expect(t.last()).toBe("Нещо се обърка, докато правех сайта. Напишете „готово“ и ще опитам пак.");
    expect(await t.store.getVenue(id)).toMatchObject({ status: "draft" });
    expect(chatBuildOf(await t.store.getVenue(id))).toMatchObject({ step: "photos", building_at: null, attempt: 1 });
    await t.say("готово");
    await t.settle();
    expect(await t.store.getVenue(id)).toMatchObject({ status: "live", slug: "kafene-agala" });
    expect(t.last()).toMatch(/^Готово! Сайтът на Кафене Ъгъла е тук:/);
  });
  it("does nothing for a build that was cancelled or already made", async () => {
    const t = await setup();
    await answerAll(t);
    const id = (await t.venueOf()).id;
    await t.say("готово");
    await t.settle();
    const sent = t.messenger.sent.length;
    await buildSite(t.bd, id, CHAT); // a repeated webhook's build
    await buildSite(t.bd, "00000000-0000-4000-8000-000000000000", CHAT);
    expect(t.messenger.sent).toHaveLength(sent);
  });
  it("leaves an abandoned build to the draft cleanup", async () => {
    const t = await setup();
    await t.say("/new");
    await t.say("Ъгъла");
    const id = (await t.venueOf()).id;
    expect(await cleanupDrafts({ store: t.store, now: new Date(Date.now() + DRAFT_TTL_MS + 60_000) })).toEqual([id]);
    expect(await t.store.findMember(CHAT)).toBeNull();
  });
});

describe("a website, social media or both", () => {
  it("asks first, and for social media only creates a venue without a website from the name alone", async () => {
    const t = await setup({ askPart: true });
    await t.say("/start NEW");
    expect(t.last()).toBe("Здравейте! Аз съм Claudia, асистент с изкуствен интелект. Помагам на заведения със сайта и със социалните мрежи, направо от този чат.\n\n" + builderCopy("bg").privacy("https://site.example/privacy") + "\n\nЗа какво да ви помагам?\n1. Нов уебсайт\n2. Социални мрежи (Instagram и Facebook)\n3. И двете\n4. Вече имам сайт (например WordPress) и искам да го свържа\n\nОтговорете с 1, 2, 3 или 4.");
    await t.say("може би");
    expect(t.last()).toBe("Не разбрах. Отговорете с 1 за нов уебсайт, 2 за социални мрежи, 3 за двете или 4, за да свържете сайта, който вече имате.");
    await t.say("2");
    expect(t.last()).toBe("Как се казва бизнесът ви?");
    await t.say("Студио Мария");
    await t.settle();
    const venue = await t.venueOf();
    expect(venue).toMatchObject({ status: "live", site_mode: "none", created_via: "chat", slug: "studio-mariya", name: "Студио Мария", wizard_draft: null, default_lang: "bg" });
    const [welcome, next] = t.mine().slice(-2);
    expect(welcome).toMatch(/^Свързахте се като собственик на Студио Мария\./);
    expect(welcome).toContain("Публикувам го в вашия Instagram");
    expect(welcome).toContain(`${BASE}/admin/studio-mariya?key=`);
    expect(next).toBe("Първа стъпка: отворете таблото и свържете Instagram или Facebook. След това ми пращате снимка или ми пишете какво да публикуваме.");
    await t.say("Постни днешната торта");
    expect(t.runs).toHaveLength(1);
  });
  it("builds the website for “website” and for “both”, and points to social media for both", async () => {
    const t = await setup({ askPart: true });
    await t.say("/new");
    await t.say("3");
    expect(t.last()).toBe("На всеки въпрос след първия можете да отговорите с „пропусни“.\n\nВъпрос 1 от 7: Как се казва заведението?");
    await t.say("Ъгъла");
    for (let i = 0; i < 7; i++) await t.say("пропусни");
    await t.settle();
    expect(await t.venueOf()).toMatchObject({ status: "live", site_mode: "claudia", created_via: "chat" });
    expect(t.last()).toMatch(/\nЗа публикации в Instagram и Facebook ги свържете от таблото\.$/);

    const site = await setup({ askPart: true });
    await site.say("/new");
    await site.say("сайт");
    await site.say("Ъгъла");
    for (let i = 0; i < 7; i++) await site.say("-");
    await site.settle();
    expect(await site.venueOf()).toMatchObject({ status: "live", site_mode: "claudia" });
    expect(site.last()).not.toContain("Instagram и Facebook");
  });
  it("sends a link that opens Instagram's login in one tap, when Instagram is set up on the server", async () => {
    const social = await setup({ askPart: true, instagramConnect: true });
    await social.say("/new");
    await social.say("2");
    await social.say("Студио Мария");
    await social.settle();
    expect(social.last()).toBe(`Първа стъпка: свържете вашия Instagram с едно докосване:\n${BASE}/connect/${(await social.venueOf()).id}\n\nFacebook се свързва от таблото. След това ми пращате снимка или ми пишете какво да публикуваме.`);

    const both = await setup({ askPart: true, instagramConnect: true });
    await both.say("/new");
    await both.say("3");
    await both.say("Ъгъла");
    for (let i = 0; i < 7; i++) await both.say("пропусни");
    await both.settle();
    const venue = await both.venueOf();
    expect(both.last().endsWith(`За публикации в Instagram го свържете с едно докосване:\n${BASE}/connect/${venue.id}\nFacebook се свързва от таблото.`)).toBe(true);

    const site = await setup({ askPart: true, instagramConnect: true }); // a website alone: no word about Instagram
    await site.say("/new");
    await site.say("1");
    await site.say("Ъгъла");
    for (let i = 0; i < 7; i++) await site.say("-");
    await site.settle();
    expect(site.last()).not.toContain("instagram/start");
  });
});

describe("tidyMenu", () => {
  it("names every section, cuts long texts to what the draft accepts and drops what is empty", () => {
    const item = { key: "i1", name_bg: "  Капучино ", name_en: "", desc_bg: "д".repeat(500), desc_en: "", price_eur: 3.2, allergens: [], image_media_id: null };
    const out = tidyMenu([
      { key: "c1", name_bg: "", name_en: "", items: [item, { ...item, key: "i2", name_bg: " ", name_en: "" }] },
      { key: "c2", name_bg: "Празна", name_en: "", items: [] },
      { key: "c3", name_bg: "к".repeat(100), name_en: "", items: [{ ...item, key: "i3", name_bg: "б".repeat(200) }] },
    ]);
    expect(out.map((c) => [c.name_bg, c.name_en, c.items.length])).toEqual([["Меню", "Menu", 1], ["к".repeat(80), "", 1]]);
    expect(out[0].items[0]).toMatchObject({ name_bg: "Капучино", desc_bg: "д".repeat(400) });
    expect(out[1].items[0].name_bg).toHaveLength(120);
  });
});
