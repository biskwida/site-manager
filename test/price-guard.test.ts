// test/price-guard.test.ts
import { describe, expect, it } from "vitest";
import { handleDecision, parseCallback } from "@/src/bot/approvals";
import { proposalButtons } from "@/src/bot/messenger";
import { planChanges } from "@/src/domain/changes";
import type { ChangeOp } from "@/src/domain/types";
import { confirmQuestion, jumpWarning, priceJumps } from "@/src/domain/price-guard";
import { FakeMessenger, makeDemo } from "./helpers";

const T0 = new Date("2026-10-09T09:00:00.000Z");

async function setup(ops: (items: Awaited<ReturnType<typeof makeDemo>>["items"]) => ChangeOp[], source: "text" | "undo" = "text") {
  const demo = await makeDemo();
  const site = await demo.store.getSite(demo.venue.id);
  const changes = planChanges(site, ops(demo.items), { newId: () => "n", now: T0.toISOString() });
  const cs = await demo.store.createChangeSet({ venue_id: demo.venue.id, chat_ref: "tg:1001", summary_bg: "s", summary_en: "s", preview_bg: "• преглед", preview_en: "• preview", source, status: "proposed", apply_at: null, message_ref: "42", changes });
  const messenger = new FakeMessenger();
  return { ...demo, site, changes, cs, d: { store: demo.store, messenger, now: () => T0 } };
}

describe("priceJumps", () => {
  it("flags a price that moves by more than 30% either way, and nothing else", async () => {
    const { site, changes, items } = await setup((it) => [
      { op: "set_price", item_id: it.Cappuccino.id, price_eur: 12.9 },
      { op: "set_price", item_id: it.Espresso.id, price_eur: 1.9 },
      { op: "set_sold_out", item_id: it.Espresso.id, until: null },
    ]);
    const jumps = priceJumps(changes, site.items);
    expect(jumps).toEqual([{ item_id: items.Cappuccino.id, name_bg: items.Cappuccino.name_bg, name_en: items.Cappuccino.name_en, before: items.Cappuccino.price_eur, after: 12.9 }]);
  });
  it("flags drops and price edits made through update_item", async () => {
    const { site, changes } = await setup((it) => [{ op: "update_item", item_id: it.Cappuccino.id, patch: { price_eur: 0.9 } }]);
    expect(priceJumps(changes, site.items).map((j) => j.after)).toEqual([0.9]);
  });
  it("does not flag exactly 30%, flags one cent more", async () => {
    const exact = await setup((it) => [{ op: "set_price", item_id: it.Espresso.id, price_eur: 2.34 }]);
    expect(priceJumps(exact.changes, exact.site.items)).toEqual([]);
    const over = await setup((it) => [{ op: "set_price", item_id: it.Espresso.id, price_eur: 2.35 }]);
    expect(priceJumps(over.changes, over.site.items)).toHaveLength(1);
  });
});

describe("warning text", () => {
  const jump = { item_id: "x", name_bg: "Лимонов кейк", name_en: "Lemon cake", before: 4.5, after: 14.5 };
  it("is empty without jumps and spells out each jump with its percentage", () => {
    expect(jumpWarning([], "bg")).toBe("");
    expect(jumpWarning([jump], "bg")).toBe("⚠️ ГОЛЯМА ПРОМЯНА В ЦЕНА, проверете цифрите:\n   Лимонов кейк: 4,50 € → 14,50 € (+222%)");
    expect(jumpWarning([jump], "en")).toBe("⚠️ BIG PRICE CHANGE, check the numbers:\n   Lemon cake: €4.50 → €14.50 (+222%)");
  });
  it("asks the second question in the owner's language", () => {
    expect(confirmQuestion([{ ...jump, before: 14.5, after: 4.5 }], "en")).toBe("Are these prices right? They change by more than 30%:\n• Lemon cake: €14.50 → €4.50 (−69%)\n\nTap “Yes, correct” to apply them.");
  });
});

describe("second confirm", () => {
  it("parses cs:confirm and offers two short confirm buttons", () => {
    expect(parseCallback("cs:confirm:abc")).toEqual({ decision: "confirm", setId: "abc" });
    for (const lang of ["bg", "en"] as const) {
      const b = proposalButtons(lang, "confirm");
      expect(b.map((x) => x.id)).toEqual(["confirm", "cancel"]);
      for (const x of b) expect(x.label.length).toBeLessThanOrEqual(20);
    }
  });
  it("asks instead of applying when a price jumps, then applies on confirm", async () => {
    const { d, cs, store, venue, items } = await setup((it) => [{ op: "set_price", item_id: it.Cappuccino.id, price_eur: 12.9 }]);
    const first = await handleDecision(d, "tg:1001", "apply", cs.id);
    expect(first.edit).toBeUndefined();
    expect(first.confirm?.lang).toBe("bg");
    expect(first.confirm?.text).toContain("12,90 €");
    expect((await store.getChangeSet(cs.id)).status).toBe("proposed");
    const second = await handleDecision(d, "tg:1001", "confirm", cs.id);
    expect(second.toast).toBe("✅ Приложено");
    expect((await store.getSite(venue.id)).items.find((i) => i.id === items.Cappuccino.id)?.price_eur).toBe(12.9);
  });
  it("applies small changes and undo sets on the first tap", async () => {
    const small = await setup((it) => [{ op: "set_price", item_id: it.Cappuccino.id, price_eur: 3.0 }]);
    expect((await handleDecision(small.d, "tg:1001", "apply", small.cs.id)).toast).toBe("✅ Приложено");
    const undo = await setup((it) => [{ op: "set_price", item_id: it.Cappuccino.id, price_eur: 12.9 }], "undo");
    expect((await handleDecision(undo.d, "tg:1001", "apply", undo.cs.id)).toast).toBe("✅ Приложено");
  });
});

describe("end to end", () => {
  it("propose_changes opens the preview with the warning; ✅ sends the second question with confirm buttons", async () => {
    const { makeTools } = await import("@/src/agent/tools");
    const { handleInbound } = await import("@/src/bot/inbound");
    const { call } = await import("./tool-call");
    const demo = await makeDemo();
    const messenger = new FakeMessenger();
    const member = (await demo.store.findMember("tg:1001"))!;
    const tools = makeTools({ store: demo.store, venueId: demo.venue.id, chatRef: "tg:1001", member, messenger, now: () => T0, baseUrl: "https://site.example" });
    const r = await call(tools, "propose_changes", { summary_bg: "Капучино 12,90 €", summary_en: "Cappuccino €12.90", changes: [{ op: "set_price", item_id: demo.items.Cappuccino.id, price_eur: 12.9 }] });
    expect(r.preview).toBe("⚠️ ГОЛЯМА ПРОМЯНА В ЦЕНА, проверете цифрите:\n   Капучино: 2,90 € → 12,90 € (+345%)\n\n• Капучино: 2,90 € → 12,90 €");
    const cs = await demo.store.getChangeSet(r.change_set_id as string);
    expect(cs.preview_en.startsWith("⚠️ BIG PRICE CHANGE")).toBe(true);

    const d = { token: "t", store: demo.store, messenger, baseUrl: "https://site.example", now: () => T0, startRun: () => {}, transcribe: null, download: async () => ({ bytes: new Uint8Array([1]), contentType: "image/jpeg" }) };
    await handleInbound(d, { chatRef: "tg:1001", kind: "button", text: `cs:apply:${cs.id}`, messageRef: "100" });
    expect(messenger.last()).toMatchObject({ setId: cs.id, lang: "bg", step: "confirm" });
    expect(messenger.last().text).toContain("Капучино: 2,90 € → 12,90 € (+345%)");
    expect((await demo.store.getChangeSet(cs.id)).status).toBe("proposed");
    await handleInbound(d, { chatRef: "tg:1001", kind: "button", text: `cs:confirm:${cs.id}`, messageRef: String(messenger.last().messageRef) });
    expect((await demo.store.getChangeSet(cs.id)).status).toBe("applied");
  });
});

describe("dashboard", () => {
  it("adminAction asks for confirmation on a price jump and applies only with confirm", async () => {
    const { adminAction } = await import("@/src/server/admin");
    const { d, cs, store, venue, items } = await setup((it) => [{ op: "set_price", item_id: it.Cappuccino.id, price_eur: 12.9 }]);
    const ad = { ...d, baseUrl: "https://site.example" };
    const first = await adminAction(ad, venue, "apply", cs.id);
    expect(first).toEqual({ ok: false, code: "confirm_price", jumps: [{ item_id: items.Cappuccino.id, name_bg: "Капучино", name_en: "Cappuccino", before: 2.9, after: 12.9 }], change_set_id: cs.id });
    expect((await store.getChangeSet(cs.id)).status).toBe("proposed");
    expect(await adminAction(ad, venue, "apply", cs.id, { confirmed: true })).toEqual({ ok: true, status: "applied", change_set_id: cs.id });
  });
  it("applies small changes without asking", async () => {
    const { adminAction } = await import("@/src/server/admin");
    const { d, cs, venue } = await setup((it) => [{ op: "set_price", item_id: it.Cappuccino.id, price_eur: 3.0 }]);
    expect(await adminAction({ ...d, baseUrl: "https://site.example" }, venue, "apply", cs.id)).toEqual({ ok: true, status: "applied", change_set_id: cs.id });
  });
});
