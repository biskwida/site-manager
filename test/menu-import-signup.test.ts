// test/menu-import-signup.test.ts — a menu the owner already has, while a site is being built: in the chat (src/builder/menu-read.ts)
// and on the web form (`{ url }` or a photo of the QR code, src/server/wizard-ai.ts).
import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import type { BotDeps } from "@/src/bot/bot";
import { handleInbound, type InboundMessage } from "@/src/bot/inbound";
import { buildSite } from "@/src/builder/build";
import { BUILD_TEMPLATE, chatBuildOf, linkIn, READS_PER_BUILD_PER_DAY } from "@/src/builder/flow";
import { readBuilderMenu } from "@/src/builder/menu-read";
import { problemText, type MenuInput, type MenuRead, type MenuReader } from "@/src/menu-import/reader";
import { createDraft } from "@/src/server/wizard";
import { handleExtract } from "@/src/server/wizard-ai";
import { ChatBuildSchema } from "@/src/wizard/schema";
import type { ExtractResult } from "@/src/wizard/extract";
import { FakeMessenger, makeDemo } from "./helpers";
import { qrPng } from "./qr-picture";

const NOW = new Date("2026-12-26T09:00:00.000Z");
const CHAT = "tg:7001";
const dish = (name_bg: string, price_eur: number) => ({ name_bg, name_en: `${name_bg} en`, desc_bg: "", desc_en: "", price_eur, currency_seen: "EUR" as const, allergens: [] });
const MENU: ExtractResult = { categories: [{ name_bg: "Кафе", name_en: "Coffee", items: [dish("Капучино", 2.4), dish("Мока", 3)] }], notes_bg: "", notes_en: "" };
const good: MenuRead = { ok: true, menu: MENU, from: "link", unpriced: ["Калкан"], partial: false };

async function setup(read: MenuRead) {
  const { store } = await makeDemo();
  const messenger = new FakeMessenger();
  const inputs: MenuInput[] = [];
  const waiting: (() => Promise<void>)[] = [];
  const builds: string[] = [];
  const reader: MenuReader = { findLink: async () => null, read: async (i) => (inputs.push(i), read) };
  const d = {
    token: "t", store, messenger, baseUrl: "https://site.example", now: () => NOW, startRun: () => {}, transcribe: null, download: async () => ({ bytes: new Uint8Array([1]), contentType: "image/jpeg" }),
    builder: {
      createDraft: async (t: Date) => (await createDraft(store, BUILD_TEMPLATE, t)).venue,
      startBuild: (id: string) => void builds.push(id), maxPerDay: 50, askPart: false,
      readMenu: (id: string, ref: string, input: MenuInput) => void waiting.push(() => readBuilderMenu({ store, messenger, reader, now: () => NOW }, id, ref, input)),
      menuLink: async (f: { bytes: Uint8Array }) => (f.bytes[0] === 7 ? "https://menu.bg/kafe" : null),
    },
  } as unknown as BotDeps;
  const send = (m: Partial<InboundMessage>) => handleInbound(d, { chatRef: CHAT, kind: "text", langHint: "bg", ...m });
  const say = (text: string) => send({ text });
  const venue = async () => store.getVenue((await store.findMember(CHAT))!.venue_id);
  const chat = async () => chatBuildOf(await venue())!;
  await say("/new");
  await say("Кафе Роза");
  return { store, messenger, inputs, waiting, builds, send, say, venue, chat, last: () => messenger.last().text, toMenu: async () => { while ((await chat()).step !== "menu") await say("пропусни"); } };
}
const file = (bytes: Uint8Array) => ({ kind: "file" as const, media: { download: async () => ({ bytes, contentType: "" }) } });
const PDF = new TextEncoder().encode("%PDF-1.4\n");

describe("in the chat", () => {
  it("reads a link while the questions go on, tells what was read, and the build puts it on the site beside the typed dishes", async () => {
    const t = await setup(good);
    await t.toMenu();
    await t.say("ето го: menu.bg/kafe.");
    expect(t.last()).toContain("Чета менюто");
    expect((await t.chat()).step).toBe("menu");
    await t.say("https://menu.bg/other");
    expect(t.last()).toContain("Още чета");
    await t.say("Капучино 2,60"); // the owner's own price wins over the old menu's
    expect(t.waiting).toHaveLength(1);
    await t.waiting[0]();
    expect(t.inputs).toEqual([{ link: "menu.bg/kafe" }]);
    expect(t.last()).toBe("Прочетох менюто: 2 ястия в 1 раздел. Слагам ги на сайта. Без цена, затова ги пропуснах: Калкан. Пратете още или напишете „готово“.");
    const chat = await t.chat();
    expect(chat.reading_at).toBeNull();
    expect(chat.answers.menu).toContain("2,60");
    expect(ChatBuildSchema.safeParse(chat).success).toBe(true);

    await t.say("готово");
    await t.say("пропусни");
    expect(t.builds).toHaveLength(1);
    const id = (await t.venue()).id;
    const texts: string[] = [];
    await buildSite({ store: t.store, messenger: t.messenger, client: null, model: "m", baseUrl: "https://site.example", now: () => NOW, moderate: async (c) => (texts.push(JSON.stringify(c)), { ok: true }) }, id, CHAT);
    const site = await t.store.getSite(id);
    expect(site.venue.status).toBe("live");
    expect(site.items.map((i) => [i.name_bg, i.price_eur]).sort()).toEqual([["Капучино", 2.6], ["Мока", 3]]);
    expect(texts.at(-1)).toContain("Мока"); // what the old menu says is checked before it goes live
  });

  it("waits for a menu that is still being read when the owner says done", async () => {
    const t = await setup(good);
    await t.toMenu();
    await t.say("https://menu.bg/kafe");
    await t.say("готово");
    await t.say("пропусни");
    let looks = 0;
    const id = (await t.venue()).id;
    await buildSite({ store: t.store, messenger: t.messenger, client: null, model: "m", baseUrl: "https://site.example", now: () => NOW, sleep: async () => { if (++looks === 2) await t.waiting[0](); } }, id, CHAT);
    expect(looks).toBe(2);
    expect((await t.store.getSite(id)).items).toHaveLength(2);
  });

  it("takes a PDF at any question, and the QR code on a photo sent for the menu", async () => {
    const t = await setup(good);
    await t.send(file(PDF));
    expect(t.last()).toMatch(/Чета менюто[\s\S]*Въпрос 2 от 7/);
    await t.waiting[0]();
    expect(t.inputs[0].files).toHaveLength(1);
    await t.toMenu();
    await t.send({ kind: "photo", media: { download: async () => ({ bytes: new Uint8Array([7]), contentType: "image/jpeg", name: "a.jpg" }) } });
    expect(t.last()).toContain("Чета менюто");
    await t.waiting[1]();
    expect(t.last()).toContain("вече ги имам");
    await t.send(file(new TextEncoder().encode("PK\u0003\u0004")));
    expect(t.last()).toContain("не мога да отворя");
  });

  it("tells why a menu could not be read, lets the owner go on, and reads only a few a day", async () => {
    const t = await setup({ ok: false, code: "unreachable", from: "link" });
    await t.toMenu();
    for (let i = 0; i < READS_PER_BUILD_PER_DAY; i++) {
      await t.say("https://menu.bg/kafe");
      await t.waiting[i]();
    }
    expect(t.last()).toContain(problemText("unreachable", "bg"));
    await t.say("https://menu.bg/kafe");
    expect(t.waiting).toHaveLength(READS_PER_BUILD_PER_DAY);
    await t.say("Мока 3,00");
    expect((await t.chat()).answers.menu).toContain("Мока");
  });

  it("knows a link from ordinary words and prices", () => {
    expect(linkIn("ето https://menu.bg/a?b=1, виж")).toBe("https://menu.bg/a?b=1");
    expect(linkIn("www.kafe.bg")).toBe("www.kafe.bg");
    for (const no of ["Капучино 3.20", "Тост 3.20/4.50", "Кафе Роза.Ново", "me@menu.bg/x", "готово"]) expect(linkIn(no), no).toBeNull();
  });
});

describe("on the web form", () => {
  const post = (body: unknown) => new Request("https://site.example/api/new/v/extract", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });
  const deps = async (read: MenuRead | null, link: string | null = null) => {
    const { store } = await makeDemo();
    const venue = (await createDraft(store, BUILD_TEMPLATE, NOW)).venue;
    let direct = 0;
    const anthropic = { beta: { messages: { create: async (p: { tools: { name: string }[] }) => (direct++, { stop_reason: "tool_use", content: [{ type: "tool_use", id: "t", name: p.tools[0].name, input: MENU }] }) } } } as unknown as Anthropic;
    const reader: MenuReader | null = read && { findLink: async () => link, read: async () => read };
    return { venue, d: { store, anthropic, model: "m", now: () => NOW, reader }, direct: () => direct };
  };

  it("reads the menu behind a link for the owner to check, and names what was left out", async () => {
    const t = await deps(good);
    const res = await handleExtract(post({ url: "https://menu.bg/kafe" }), t.d, t.venue);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ categories: MENU.categories, notes_bg: "Без цена, затова не са тук: Калкан." });
  });

  it("tells the owner why a link did not work", async () => {
    const t = await deps({ ok: false, code: "social", from: "link" });
    const res = await handleExtract(post({ url: "https://instagram.com/x" }), t.d, t.venue);
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ error: { bg: problemText("social", "bg"), en: problemText("social", "en") } });
    const off = await deps(null);
    expect((await handleExtract(post({ url: "https://menu.bg/kafe" }), off.d, off.venue)).status).toBe(503);
  });

  it("follows the QR code on an uploaded photo, and reads the photo when that fails", async () => {
    const files = [{ media_type: "image/png", data: Buffer.from(await qrPng("https://menu.bg/kafe")).toString("base64") }];
    const up = await deps(good, "https://menu.bg/kafe");
    expect((await handleExtract(post({ files }), up.d, up.venue)).status).toBe(200);
    expect(up.direct()).toBe(0);
    const down = await deps({ ok: false, code: "unreachable", from: "link" }, "https://menu.bg/kafe");
    expect((await handleExtract(post({ files }), down.d, down.venue)).status).toBe(200);
    expect(down.direct()).toBe(1);
  });
});
