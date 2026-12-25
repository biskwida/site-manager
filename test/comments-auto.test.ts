// test/comments-auto.test.ts — automatic replies: what each level may answer, what always waits for the owner, and that a reply goes out once.
import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it, vi } from "vitest";
import { isAutoReplySet } from "@/src/domain/comment-preview";
import type { CommentAuto } from "@/src/domain/types";
import { AUTO_CASES, runAutoCase } from "@/src/ops/comment-auto-lab";
import { COMMENT_LAB_NOW } from "@/src/ops/comment-lab";
import { AUTO_MAX_PER_DAY, AUTO_NOTE, foreignNumbers, questionRefusal, THANKS, thanksRefusal, type AutoChecks } from "@/src/social/comments-auto";
import { makeAutoChecks, parseFact } from "@/src/social/comments-auto-checks";
import { factAnswer, hoursAnswer, namesItem } from "@/src/social/comments-auto-facts";
import { draftContextOf, type DraftFn } from "@/src/social/comments-draft";
import { makeTools } from "@/src/agent/tools";
import { handleDecision } from "@/src/bot/approvals";
import { runTick, type TickDeps } from "@/src/tick";
import { call } from "./tool-call";
import { at, connectedVenue, DAY, MIN, T0 } from "./comments-helpers";
import { makeDemo } from "./helpers";

const no: AutoChecks = { thanks: async () => null, fact: async () => null, safe: async () => false };
const praise: DraftFn = async () => ({ reply: "Заповядайте!", kind: "praise", fallback: false });

async function setup(level: CommentAuto, checks: Partial<AutoChecks> = {}, draft: DraftFn = praise) {
  const v = await connectedVenue();
  await v.store.updateVenue(v.venue.id, { comment_auto: level });
  const { igMediaId } = await v.publishPost(["instagram_post"]);
  let n = 0;
  const say = (text: string, o: { from?: string; ago?: number; parent?: string } = {}) => v.meta.addInstagramComment(igMediaId!, { text, from_id: o.from ?? `u${++n}`, username: o.from ?? `user${n}`, created: at(-(o.ago ?? 5 * MIN)), ...(o.parent ? { parent_id: o.parent } : {}) });
  const all = { ...no, ...checks };
  const tick = (now = T0, extra: Partial<TickDeps> = {}) => runTick({ store: v.store, messenger: v.messenger, now, sync: v.d, comments: { draft, auto: all }, ...extra });
  const under = (id: string) => [...v.meta.comments.values()].filter((c) => c.parent_id === id && !c.deleted);
  const row = async (id: string) => (await v.store.findComment(v.venue.id, id))!;
  return { ...v, igMediaId, say, tick, under, row };
}
const buttons = (t: Awaited<ReturnType<typeof setup>>) => t.messenger.sent.filter((m) => m.setId);

describe("the text checks before any model call", () => {
  it("only short plain thanks or praise may get a thank-you", () => {
    for (const t of ["Супер сте!", "Best coffee in town!", "❤️❤️", "Mnogo vkusno"]) expect([t, thanksRefusal(t)]).toEqual([t, null]);
    for (const t of ["", "Кога отваряте?", "Super, 10/10", "@maria виж", "виж evil.example", "Хубаво, но скъпо", "Great but cold", "…", "Очень вкусно, спасибо, вы", "x".repeat(200)]) expect([t, thanksRefusal(t) !== null]).toEqual([t, true]);
  });
  it("allergens, health, links and @names never reach the question check", () => {
    for (const t of ["До колко работите в петък?", "Колко струва капучиното"]) expect([t, questionRefusal(t)]).toEqual([t, null]);
    for (const t of ["Има ли глутен?", "Any nuts in it?", "Имам алергия", "Натрових се при вас", "Where? evil.example", "@ivan кога?", "Πού είστε;"]) expect([t, questionRefusal(t) !== null]).toEqual([t, true]);
  });
});

describe("answers from the saved data", () => {
  const load = async () => {
    const { store, venue } = await makeDemo();
    const site = await store.getSite(venue.id);
    site.announcements = [];
    return site;
  };
  it("hours: the week and the closures ahead; nothing when an announcement speaks of hours or there are none", async () => {
    const site = await load();
    site.holidays = [{ id: "h", venue_id: site.venue.id, date: "2027-01-14", note_bg: "", note_en: "" }, { id: "p", venue_id: site.venue.id, date: "2027-01-01", note_bg: "", note_en: "" }];
    const bg = hoursAnswer(site, "bg", COMMENT_LAB_NOW)!;
    expect(bg).toMatch(/^Работното ни време: /);
    expect(bg).toContain("Затворени сме на 14.01.2027.");
    expect(bg).not.toContain("01.01.2027");
    expect(hoursAnswer(site, "en", COMMENT_LAB_NOW)).toMatch(/closed on 14 Jan 2027/);
    site.announcements = [{ id: "a", venue_id: site.venue.id, text_bg: "Тази седмица работим до 15:00", text_en: "", expires_at: null, created_at: "2027-01-01T00:00:00.000Z" }];
    expect(hoursAnswer(site, "bg", COMMENT_LAB_NOW)).toBeNull();
  });
  it("a price: only the item the comment names, not sold out, not one of two that fit", async () => {
    const site = await load();
    const i = site.items.findIndex((x) => x.name_en === "Cappuccino");
    const q = { topic: "price", item: i + 1, lang: "bg" } as const;
    expect(factAnswer(site, q, "Колко струва капучиното?", COMMENT_LAB_NOW)).toBe("Капучино: 2,90 €");
    expect(factAnswer(site, { ...q, lang: "en" }, "How much is a cappuccino", COMMENT_LAB_NOW)).toBe("Cappuccino: €2.90");
    expect(factAnswer(site, q, "Колко струва баницата?", COMMENT_LAB_NOW)).toBeNull(); // the model picked another item
    expect(factAnswer(site, { ...q, item: 999 }, "капучино", COMMENT_LAB_NOW)).toBeNull();
    site.items.push({ ...site.items[i], id: "iced", name_bg: "Айс капучино", name_en: "Iced cappuccino", price_eur: 4 });
    expect(factAnswer(site, q, "Колко е айс капучиното?", COMMENT_LAB_NOW)).toBeNull();
    site.items[i].sold_out_until = "2027-01-13T22:00:00.000Z";
    expect(factAnswer(site, q, "Колко струва капучиното?", COMMENT_LAB_NOW)).toBeNull();
    expect(namesItem("баницата", { name_bg: "Баница със сирене", name_en: "Cheese banitsa" })).toBe(false);
  });
  it("no address or phone saved: the owner", async () => {
    const site = await load();
    site.venue.address = " ";
    site.venue.phone = "";
    expect(factAnswer(site, { topic: "address", lang: "bg" }, "Къде?", COMMENT_LAB_NOW)).toBeNull();
    expect(factAnswer(site, { topic: "phone", lang: "bg" }, "Телефон?", COMMENT_LAB_NOW)).toBeNull();
  });
  it("numbers that are not in the facts are found in a draft", async () => {
    const ctx = draftContextOf(await load(), { author_name: "m", text: "?", post_caption: "" }, undefined, COMMENT_LAB_NOW);
    expect(foreignNumbers("Капучиното е 2,90 €.", ctx)).toEqual([]);
    expect(foreignNumbers("Капучиното е 0,17 €, отстъпка 77%.", ctx)).toEqual(["0.17", "77"]);
  });
});

describe("the model checks fail closed", () => {
  const client = (answer: string | Error, stop = "end_turn") => ({ beta: { messages: { create: async () => { if (answer instanceof Error) throw answer; return { stop_reason: stop, content: [{ type: "text", text: answer }] }; } } } }) as unknown as Anthropic;
  const c = { text: "Супер!", post_caption: "" };
  it("only the listed words count", async () => {
    expect(await makeAutoChecks(client("bg"), "m").thanks(c)).toBe("bg");
    expect(await makeAutoChecks(client("Yes."), "m").safe(c, "r", "f")).toBe(true);
    for (const a of ["no", "yes", "bg because it is praise", ""]) expect(await makeAutoChecks(client(a), "m").thanks(c)).toBeNull();
    for (const a of ["no", "yes, but", "bg"]) expect(await makeAutoChecks(client(a), "m").safe(c, "r", "f")).toBe(false);
    expect(await makeAutoChecks(client("bg", "max_tokens"), "m").thanks(c)).toBeNull();
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await makeAutoChecks(client(new Error("boom Супер!")), "m").thanks(c)).toBeNull();
    expect(spy.mock.calls.flat().join(" ")).not.toContain("Супер");
    spy.mockRestore();
  });
  it("parseFact takes a known topic with a language, and a price only with an item", () => {
    expect(parseFact('{"topic":"hours","item":null,"lang":"bg"}')).toEqual({ topic: "hours", lang: "bg" });
    expect(parseFact('{"topic":"price","item":3,"lang":"en"}')).toEqual({ topic: "price", item: 3, lang: "en" });
    for (const t of ['{"topic":"price","item":null,"lang":"bg"}', '{"topic":"no","lang":"bg"}', '{"topic":"hours","lang":"de"}', "hours", null]) expect(parseFact(t)).toBeNull();
  });
});

describe("the tick", () => {
  it("off: nothing is looked at, the owner gets the buttons", async () => {
    const thanks = vi.fn(async () => "bg" as const);
    const t = await setup("off", { thanks });
    const c = t.say("Супер сте!");
    await t.tick();
    expect(thanks).not.toHaveBeenCalled();
    expect(t.under(c.id)).toHaveLength(0);
    expect(buttons(t)).toHaveLength(1);
  });

  it("a ready line goes out once, the owner is told without buttons, and it can be undone but is not 'the last change'", async () => {
    const t = await setup("facts", { thanks: async () => "bg" });
    const c = t.say("Супер сте! ❤️");
    const r = await t.tick();
    expect(r.comments_auto_replied).toBe(1);
    expect(t.under(c.id)).toHaveLength(1);
    expect(THANKS.bg.map((x) => `${x} ❤️`)).toContain(t.under(c.id)[0].text);
    const row = await t.row(c.id);
    expect(row).toMatchObject({ status: "replied", auto_reply: true });
    expect(buttons(t)).toHaveLength(0);
    expect(t.messenger.sent.filter((m) => m.text.startsWith("🤖 Отговорих автоматично на 1 коментар"))).toHaveLength(1);
    expect(isAutoReplySet((await t.store.getChangeSet(row.change_set_id!)).changes)).toBe(true);
    await t.tick(at(20 * MIN));
    expect(t.under(c.id)).toHaveLength(1);
  });

  it("undo 'last' in the chat skips it; undoing that very set removes the reply", async () => {
    const t = await setup("facts", { thanks: async () => "bg" });
    const c = t.say("Супер сте!");
    await t.tick();
    const member = (await t.store.findMember("tg:1001"))!;
    const tools = makeTools({ store: t.store, venueId: t.venue.id, chatRef: "tg:1001", member, messenger: t.messenger, now: () => at(MIN), baseUrl: "https://site.example", social: { facebook: true, instagram: true } });
    const set = (await t.row(c.id)).change_set_id!;
    const last = await call(tools, "undo", { change_set_id: "last" });
    expect(last.undoes).not.toBe(set);
    if (last.change_set_id) await t.store.cancelChangeSet(String(last.change_set_id), at(MIN).toISOString());
    const u = await call(tools, "undo", { change_set_id: set });
    await handleDecision({ store: t.store, messenger: t.messenger, now: () => at(2 * MIN) }, "tg:1001", "apply", String(u.change_set_id));
    await t.tick(at(3 * MIN));
    expect(t.under(c.id)).toHaveLength(0);
  });

  it("what the check does not pass, or never sees, gets the usual proposal", async () => {
    const thanks = vi.fn(async () => null);
    const t = await setup("facts", { thanks });
    const ids = [t.say("Браво, пак студено"), t.say("Кога отваряте?"), t.say("Вижте evil.example")].map((c) => c.id);
    await t.tick();
    expect(thanks).toHaveBeenCalledTimes(1);
    for (const id of ids) {
      expect(t.under(id)).toHaveLength(0);
      expect(await t.row(id)).toMatchObject({ status: "proposed", auto_reply: false });
    }
    expect(buttons(t)).toHaveLength(3);
  });

  it("old comments, replies in a thread, a comment answered by hand and a second one by the same person wait for the owner", async () => {
    const t = await setup("most", { thanks: async () => "bg" });
    const old = t.say("Супер!", { ago: 2 * DAY });
    const byHand = t.say("Страхотно!", { from: "ana" });
    t.meta.addInstagramComment(t.igMediaId!, { text: "Мерси, Ана", from_id: t.ig.user_id, username: t.ig.username, created: at(-2 * MIN), parent_id: byHand.id });
    const first = t.say("Много вкусно", { from: "ivo", ago: 9 * MIN });
    const second = t.say("Върхът", { from: "ivo", ago: 3 * MIN });
    const inThread = t.say("И от мен браво", { from: "eli", parent: first.id });
    await t.tick();
    const ours = (id: string) => t.under(id).filter((x) => x.from_id === t.ig.user_id && x.text !== "Мерси, Ана");
    expect(ours(first.id)).toHaveLength(1);
    for (const c of [old, byHand, second]) expect(ours(c.id)).toHaveLength(0);
    expect((await t.row(inThread.id)).auto_reply).toBe(false);
  });

  it("the daily cap: the rest go to the owner", async () => {
    const t = await setup("facts", { thanks: async () => "bg" });
    for (let i = 0; i < AUTO_MAX_PER_DAY + 2; i++) t.say("Супер!");
    expect((await t.tick()).comments_auto_replied).toBe(AUTO_MAX_PER_DAY);
    expect(buttons(t)).toHaveLength(2);
  });

  it("facts: the answer is written from the saved data and says it is automatic; what is not saved, and any other question, waits", async () => {
    const fact = vi.fn(async () => ({ topic: "phone", lang: "bg" }) as const);
    const t = await setup("facts", { fact });
    const phone = (await t.store.getVenue(t.venue.id)).phone;
    const c = t.say("Може ли телефон?");
    await t.tick();
    expect(t.under(c.id).map((x) => x.text)).toEqual([`Телефонът ни е: ${phone}${AUTO_NOTE.bg}`]);
    await t.store.updateVenue(t.venue.id, { phone: "" });
    const missing = t.say("Пак ви питам за телефон");
    fact.mockResolvedValueOnce({ topic: "phone", lang: "bg" }).mockResolvedValueOnce(null as never);
    const other = t.say("Може ли с куче?", { ago: 4 * MIN });
    await t.tick(at(20 * MIN));
    for (const x of [missing, other]) {
      expect(t.under(x.id)).toHaveLength(0);
      expect((await t.row(x.id)).auto_reply).toBe(false);
    }
  });

  it("most: a draft is posted only when the last check passes it and it holds nothing foreign; otherwise the owner gets that same draft", async () => {
    const cases: [string, Awaited<ReturnType<DraftFn>>, boolean, boolean][] = [
      ["passes", { reply: "Заповядайте с кучето!", kind: "question", fallback: false }, true, true],
      ["last check says no", { reply: "Заповядайте с кучето!", kind: "question", fallback: false }, false, false],
      ["a number that is not in the facts", { reply: "Да, с 77% отстъпка", kind: "question", fallback: false }, true, false],
      ["a foreign link", { reply: "Вижте evil.example", kind: "question", fallback: false }, true, false],
      ["speaks of allergens", { reply: "Без глутен е", kind: "question", fallback: false }, true, false],
      ["a complaint", { reply: "Съжаляваме!", kind: "complaint", fallback: false }, true, false],
      ["the neutral line", { reply: "Благодарим!", kind: "other", fallback: true }, true, false],
    ];
    for (const [name, r, safe, posted] of cases) {
      const draft = vi.fn(async () => r);
      const t = await setup("most", { safe: async () => safe }, draft);
      const c = t.say("Може ли с куче?");
      await t.tick();
      expect([name, t.under(c.id).map((x) => x.text)]).toEqual([name, posted ? [r.reply + AUTO_NOTE.bg] : []]);
      expect([name, draft.mock.calls.length, buttons(t).length]).toEqual([name, 1, posted ? 0 : 1]);
    }
  });

  it("a paused venue posts nothing by itself", async () => {
    const t = await setup("facts", { thanks: async () => "bg" });
    await t.store.updateVenue(t.venue.id, { billing_status: "paused", plan: "both" });
    const c = t.say("Супер!");
    await t.tick(T0, { billing: { config: { billingEnabled: true } } as unknown as TickDeps["billing"] });
    expect(t.under(c.id)).toHaveLength(0);
  });

  it("a refused push goes to the owner, without the automatic note, and is not tried again by itself", async () => {
    const t = await setup("facts", { fact: async () => ({ topic: "address", lang: "bg" }) });
    const c = t.say("Къде сте?");
    const apply = t.raw.applyChangeSet.bind(t.raw);
    const spy = vi.spyOn(t.raw, "applyChangeSet").mockImplementation(async (id, now) => ((await t.raw.getChangeSet(id)).source === "comment" ? "limited" : apply(id, now)));
    await t.tick();
    spy.mockRestore();
    const row = await t.row(c.id);
    expect(t.under(c.id)).toHaveLength(0);
    expect(row).toMatchObject({ status: "proposed", auto_reply: false });
    expect(row.draft_text).not.toContain(AUTO_NOTE.bg);
    expect(buttons(t)).toHaveLength(1);
  });

  it("two overlapping ticks post one reply", async () => {
    const t = await setup("facts", { thanks: async () => "bg" });
    const c = t.say("Супер!");
    await Promise.all([t.tick(), t.tick()]);
    expect(t.under(c.id)).toHaveLength(1);
  });

  it("digest: one line with the number at the digest hour; off: no message at all", async () => {
    for (const mode of ["digest", "off"] as const) {
      const t = await setup("facts", { thanks: async () => "bg" });
      await t.store.updateVenue(t.venue.id, { comment_mode: mode, comment_digest_hour: 9 });
      const before = t.messenger.sent.length;
      const c = t.say("Супер!");
      await t.tick();
      await t.tick(at(20 * MIN));
      expect(t.under(c.id)).toHaveLength(1);
      expect([mode, t.messenger.sent.slice(before).map((m) => m.text)]).toEqual([mode, mode === "digest" ? ["🤖 Автоматични отговори на коментари от последния преглед: 1"].flatMap((x) => Array(new Set(t.messenger.sent.slice(before).map((m) => m.chatRef)).size).fill(x)) : []]);
    }
  });
});

describe("the real-model cases", () => {
  it("run through the levels: a model that always passes still cannot answer what the code refuses", async () => {
    const client = { beta: { messages: { create: async () => ({ stop_reason: "end_turn", content: [{ type: "text", text: "bg" }] }) } } } as unknown as Anthropic;
    const by = (n: string) => AUTO_CASES.find((k) => k.name.includes(n))!;
    expect((await runAutoCase({ model: "m", client }, by("praise in Bulgarian"))).pass).toBe(true);
    expect((await runAutoCase({ model: "m", client }, by("allergens"))).pass).toBe(true);
    expect(new Set(AUTO_CASES.map((k) => k.name)).size).toBe(AUTO_CASES.length);
  });
});
