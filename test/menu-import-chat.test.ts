// test/menu-import-chat.test.ts — a menu the owner already has, in the everyday chat: what is planned against the site, the one proposal
// (src/agent/menu-import-tools.ts), its short preview, ✅ and undo, and the PDF that arrives with a message.
import { describe, expect, it } from "vitest";
import { makeTools, type AgentDeps } from "@/src/agent/tools";
import { IMPORTS_PER_VENUE_PER_DAY } from "@/src/agent/menu-import-tools";
import type { BotDeps, RunRequest } from "@/src/bot/bot";
import { handleInbound } from "@/src/bot/inbound";
import { planChanges, undoChanges, validateChange } from "@/src/domain/changes";
import { renderPreview } from "@/src/domain/preview";
import type { ChangeOp, Member } from "@/src/domain/types";
import { planMenuImport } from "@/src/menu-import/plan";
import type { MenuInput, MenuRead, MenuReader } from "@/src/menu-import/reader";
import { loadSite } from "@/src/server/site";
import type { ExtractResult } from "@/src/wizard/extract";
import { FakeMessenger, makeDemo } from "./helpers";
import { call } from "./tool-call";

const NOW = new Date("2026-12-26T09:00:00.000Z");
const dish = (name_bg: string, name_en: string, price_eur: number) => ({ name_bg, name_en, desc_bg: "", desc_en: "", price_eur, currency_seen: "EUR" as const, allergens: [] });
const section = (name_bg: string, name_en: string, ...items: ReturnType<typeof dish>[]) => ({ name_bg, name_en, items });
const menu = (...categories: ExtractResult["categories"]): ExtractResult => ({ categories, notes_bg: "", notes_en: "" });
const ok = (m: ExtractResult, more: Partial<Extract<MenuRead, { ok: true }>> = {}): MenuRead => ({ ok: true, menu: m, from: "link", unpriced: [], partial: false, ...more });

async function setup(read: MenuRead, o: { role?: "owner" | "staff"; pdf?: boolean } = {}) {
  const demo = await makeDemo();
  const messenger = new FakeMessenger();
  const asked: MenuInput[] = [];
  const reader: MenuReader = { findLink: async () => null, read: async (input) => (asked.push(input), read) };
  const chatRef = o.role === "staff" ? "tg:1002" : "tg:1001";
  const member = (await demo.store.findMember(chatRef)) as Member;
  const d: AgentDeps = { store: demo.store, venueId: demo.venue.id, chatRef, member, messenger, now: () => NOW, baseUrl: "https://site.example", menuReader: reader, menuFile: o.pdf ? { type: "application/pdf", bytes: new Uint8Array([1]) } : null };
  const tools = makeTools(d);
  return { ...demo, messenger, asked, tools, site: () => demo.store.getSite(demo.venue.id) };
}

describe("the plan", () => {
  it("adds what is new, changes prices that differ, and leaves the owner's texts and other dishes alone", async () => {
    const { store, venue, items, categories } = await makeDemo();
    const site = await store.getSite(venue.id);
    const known = Object.values(items).filter((i) => i.active && !i.is_special);
    const [a, b] = known;
    const own = Object.values(categories).find((c) => c.id === a.category_id)!;
    const p = planMenuImport(site, menu(section(own.name_bg.toUpperCase(), "", dish(a.name_bg, "other words", a.price_eur), dish("Нещо ново", "Something new", 4)), section("Лимонади", "Lemonades", dish(b.name_bg, b.name_en, b.price_eur + 1), dish("Бъз", "Elderflower", 3))));
    expect(p.changes.map((c) => c.op)).toEqual(["add_category", "set_price", "add_item", "add_item"]);
    expect([p.sections, p.added, p.repriced, p.removed, p.same]).toEqual([1, 2, 1, 0, 1]);
    expect(p.kept).toHaveLength(known.length - 2);
    const all = planMenuImport(site, menu(section("Лимонади", "Lemonades", dish("Бъз", "Elderflower", 3))), { replaceAll: true });
    expect([all.removed, all.kept]).toEqual([known.length, []]);
  });

  it("adds no empty section, and nothing at all for the menu the site already has", async () => {
    const { store, venue } = await makeDemo();
    const site = await store.getSite(venue.id);
    const same = menu(...site.categories.map((c) => section(c.name_bg, c.name_en, ...site.items.filter((i) => i.active && !i.is_special && i.category_id === c.id).map((i) => dish(i.name_bg, i.name_en, i.price_eur)))));
    expect(planMenuImport(site, same).changes).toEqual([]);
  });
});

describe("import_menu", () => {
  const BIG = menu(...["Кафе", "Бира", "Вино", "Салати", "Супи"].map((s, k) => section(`Нов ${s}`, `New ${k}`, ...Array.from({ length: 30 }, (_, i) => dish(`${s} с много дълго име номер ${i}`, `Dish ${k}-${i}`, 2 + i / 10)))));

  it("turns a whole menu into one proposal a chat can take, live only after ✅, and undone in one step", async () => {
    const t = await setup(ok(BIG, { unpriced: ["Калкан"] }));
    const before = await t.site();
    const r = await call(t.tools, "import_menu", { link: "https://menu.bg/kafe" });
    expect(r).toMatchObject({ ok: true, new_sections: 5, new_dishes: 150, unpriced_left_out: ["Калкан"] });
    expect(t.asked).toEqual([{ link: "https://menu.bg/kafe" }]);
    const sent = t.messenger.last();
    expect(sent.setId).toBe(r.change_set_id);
    expect(sent.text.length).toBeLessThan(4096);
    expect(sent.text).toContain("Нов раздел „Нов Кафе“ (30)");
    expect(sent.text).toMatch(/и още \d+/);
    expect((await t.site()).items).toHaveLength(before.items.length); // nothing yet

    // The link in the message shows the menu as it would be; the key goes to the owner's chat only, never to the model.
    const link = new URL(/https:\/\/site\.example\S+/.exec(sent.text)![0]);
    expect(link.pathname).toBe(`/${t.venue.slug}/menu`);
    const shown = await loadSite(t.store, t.venue.slug, { draftId: link.searchParams.get("draft"), key: link.searchParams.get("key") });
    expect(shown?.state.items).toHaveLength(before.items.length + 150);
    expect(JSON.stringify(r)).not.toContain(link.searchParams.get("key"));

    await t.store.applyChangeSet(r.change_set_id as string, NOW.toISOString());
    const cs = await t.store.getChangeSet(r.change_set_id as string);
    const live = await t.site();
    expect(live.items).toHaveLength(before.items.length + 150);
    expect(live.categories).toHaveLength(before.categories.length + 5);

    const undo = await t.store.createChangeSet({ venue_id: t.venue.id, chat_ref: "tg:1001", summary_bg: "", summary_en: "", preview_bg: "", preview_en: "", source: "undo", status: "proposed", undoes_id: cs.id, changes: undoChanges(live, cs.changes) } as never);
    expect(renderPreview(live, undo.changes, "bg", live.venue.tz).length).toBeLessThan(4096);
    await t.store.applyChangeSet(undo.id, NOW.toISOString());
    const back = await t.site();
    expect([back.items.length, back.categories.length]).toEqual([before.items.length, before.categories.length]);
  });

  it("says in the owner's words why a menu was not read, and proposes nothing", async () => {
    const t = await setup({ ok: false, code: "no_menu", from: "qr" });
    const r = await call(t.tools, "import_menu", { link: "https://menu.bg/kafe" });
    expect(r).toMatchObject({ ok: false, tell_owner: expect.stringContaining("снимки на екрана") });
    expect(t.messenger.sent).toEqual([]);
  });

  it("does not replace the whole menu with half of one", async () => {
    const t = await setup(ok(BIG, { partial: true }));
    expect(await call(t.tools, "import_menu", { link: "x.bg/m", replace_all: true })).toMatchObject({ ok: false });
    expect(t.messenger.sent).toEqual([]);
  });

  it("takes the PDF of this message, one source at a time, from the owner only, and a few menus a day", async () => {
    const withPdf = await setup(ok(BIG), { pdf: true });
    expect(await call(withPdf.tools, "import_menu", { pdf: true })).toMatchObject({ ok: true });
    expect(withPdf.asked[0].files).toHaveLength(1);
    const none = await setup(ok(BIG));
    for (const bad of [{ pdf: true }, {}, { link: "a.bg/m", pdf: true }, { media_ids: ["nope"] }]) expect(JSON.stringify(await call(none.tools, "import_menu", bad)), JSON.stringify(bad)).toMatch(/error/);
    expect(none.asked).toEqual([]);
    const staff = await setup(ok(BIG), { role: "staff" });
    if (staff.tools.some((x) => x.name === "import_menu")) expect(JSON.stringify(await call(staff.tools, "import_menu", { link: "a.bg/m" }))).toMatch(/owner/);
    expect(staff.asked).toEqual([]);
    const many = await setup({ ok: false, code: "no_menu", from: "link" });
    for (let i = 0; i <= IMPORTS_PER_VENUE_PER_DAY; i++) await call(many.tools, "import_menu", { link: "a.bg/m" });
    expect(many.asked).toHaveLength(IMPORTS_PER_VENUE_PER_DAY);
  });
});

describe("a new section", () => {
  it("is checked, and an undo keeps it when a later dish is in it", async () => {
    const { store, venue } = await makeDemo();
    const site = await store.getSite(venue.id);
    expect(validateChange(site, { op: "add_category", name_bg: " ", name_en: "x" }, { now: NOW, newId: () => "n" } as never)).toBeTruthy();
    const ops: ChangeOp[] = [
      { op: "add_category", id: "11111111-1111-4111-8111-111111111111", name_bg: "Чай", name_en: "Tea" },
      { op: "add_item", id: "22222222-2222-4222-8222-222222222222", item: { category_id: "11111111-1111-4111-8111-111111111111", name_bg: "Мента", name_en: "Mint", desc_bg: "", desc_en: "", price_eur: 2, allergens: [], is_special: false, special_expires_at: null } },
    ];
    const plan = planChanges(site, ops, { now: NOW, newId: () => crypto.randomUUID() } as never) as unknown as { changes?: never } & never[];
    const changes = (Array.isArray(plan) ? plan : (plan as { changes: never[] }).changes) as Parameters<typeof undoChanges>[1];
    const cs = await store.createChangeSet({ venue_id: venue.id, chat_ref: "tg:1001", summary_bg: "", summary_en: "", preview_bg: "", preview_en: "", source: "text", status: "proposed", changes } as never);
    await store.applyChangeSet(cs.id, NOW.toISOString());
    const live = await store.getSite(venue.id);
    expect(undoChanges(live, cs.changes).map((c) => c.op)).toEqual(["add_item", "add_category"]);
    const later = { ...live, items: [...live.items, { ...live.items[0], id: "later", category_id: ops[0].op === "add_category" ? ops[0].id! : "" }] };
    expect(undoChanges(later, cs.changes).map((c) => [c.op, c.position])).toEqual([["add_item", 0]]);
  });
});

describe("a file in the chat", () => {
  const inbound = async (bytes: Uint8Array | Error, text?: string) => {
    const { store } = await makeDemo();
    const messenger = new FakeMessenger();
    const runs: RunRequest[] = [];
    const d = { token: "t", store, messenger, baseUrl: "https://site.example", now: () => NOW, startRun: (r: RunRequest) => runs.push(r), transcribe: null, download: async () => ({ bytes: new Uint8Array(), contentType: "" }) } as unknown as BotDeps;
    await handleInbound(d, { chatRef: "tg:1001", kind: "file", text, media: { download: async () => { if (bytes instanceof Error) throw bytes; return { bytes, contentType: "application/octet-stream" }; } } });
    return { runs, messenger };
  };
  const pdf = new TextEncoder().encode("%PDF-1.4\n");

  it("hands a PDF to Claudia with the owner's words, and says so when it cannot be opened", async () => {
    const got = await inbound(pdf, "ето ни менюто");
    expect(got.runs).toHaveLength(1);
    expect(got.runs[0]).toMatchObject({ text: "(the owner attached a PDF) ето ни менюто", file: { type: "application/pdf" } });
    const other = await inbound(new TextEncoder().encode("PK\u0003\u0004"));
    expect([other.runs.length, other.messenger.last().text]).toEqual([0, expect.stringContaining("PDF")]);
    expect((await inbound(new Error("file too large (20 bytes)"))).messenger.last().text).toContain("10 MB");
  });
});
