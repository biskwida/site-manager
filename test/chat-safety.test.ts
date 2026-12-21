// test/chat-safety.test.ts: the everyday-chat fixes of the 2026-12-21 test round (stale ✅, ✅+❌, undo undo, failed proposal send, silent turn, edits, Telegram repeats)
import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { runTurn } from "@/src/agent/run";
import { makeTools, type AgentDeps } from "@/src/agent/tools";
import { handleDecision } from "@/src/bot/approvals";
import { createBot, type BotDeps, type RunRequest } from "@/src/bot/bot";
import { EDITED_PREFIX, handleInbound } from "@/src/bot/inbound";
import { isStale, planChanges } from "@/src/domain/changes";
import { FakeMessenger, makeDemo } from "./helpers";
import { BOT_INFO, textUpdate } from "./tg";
import { call } from "./tool-call";

const T0 = new Date("2026-10-09T09:00:00.000Z");
const ctx = { newId: () => crypto.randomUUID(), now: T0.toISOString() };

async function setup() {
  const demo = await makeDemo();
  const messenger = new FakeMessenger();
  const member = (await demo.store.findMember("tg:1001"))!;
  const deps: AgentDeps = { store: demo.store, venueId: demo.venue.id, chatRef: "tg:1001", member, messenger, now: () => T0, baseUrl: "https://site.example" };
  const d = { store: demo.store, messenger, now: () => T0 };
  const priceSet = async (price: number, summary = `Cappuccino ${price}`) => {
    const site = await demo.store.getSite(demo.venue.id);
    return demo.store.createChangeSet({ venue_id: demo.venue.id, chat_ref: "tg:1001", summary_bg: summary, summary_en: summary, preview_bg: "p", preview_en: "p", source: "text", status: "proposed", changes: planChanges(site, [{ op: "set_price", item_id: demo.items.Cappuccino.id, price_eur: price }], ctx) });
  };
  const price = async () => (await demo.store.getSite(demo.venue.id)).items.find((i) => i.id === demo.items.Cappuccino.id)!.price_eur;
  return { ...demo, messenger, deps, d, priceSet, price, tools: makeTools(deps) };
}

describe("isStale", () => {
  it("is false for a fresh plan and true once a field it changes moved, a row it adds exists or a row it removes is gone", async () => {
    const { store, venue, items } = await makeDemo();
    const site = await store.getSite(venue.id);
    const price = planChanges(site, [{ op: "set_price", item_id: items.Latte.id, price_eur: 3.5 }], ctx);
    expect(isStale(site, price)).toBe(false);
    const moved = { ...site, items: site.items.map((i) => (i.id === items.Latte.id ? { ...i, price_eur: 3.3 } : i)) };
    expect(isStale(moved, price)).toBe(true);
    const other = planChanges(site, [{ op: "set_price", item_id: items.Tea.id, price_eur: 2.2 }], ctx);
    expect(isStale(moved, other)).toBe(false); // another item changed: no conflict
    const remove = planChanges(site, [{ op: "remove_item", item_id: items.Tea.id }], ctx);
    expect(isStale({ ...site, items: site.items.filter((i) => i.id !== items.Tea.id) }, remove)).toBe(true);
  });
});

describe("✅ on an old proposal", () => {
  it("is refused when a newer change touched the same price, and the newer price stays", async () => {
    const { d, priceSet, price } = await setup();
    const old = await priceSet(3.2);
    const newer = await priceSet(3.5);
    await handleDecision(d, "tg:1001", "apply", newer.id);
    expect(await price()).toBe(3.5);
    const r = await handleDecision(d, "tg:1001", "apply", old.id);
    expect(r.edit?.short).toMatch(/остаряло/);
    expect(await price()).toBe(3.5);
  });
  it("a second undo of the same change is refused", async () => {
    const { d, priceSet, price, tools, store } = await setup();
    const cs = await priceSet(3.2);
    await handleDecision(d, "tg:1001", "apply", cs.id);
    const u1 = await call(tools, "undo", { change_set_id: cs.id });
    await store.cancelChangeSet(u1.change_set_id as string, T0.toISOString()); // the owner asks twice; both proposals exist
    const a = await store.createChangeSet({ ...(await store.getChangeSet(u1.change_set_id as string)), status: "proposed" });
    const b = await store.createChangeSet({ ...(await store.getChangeSet(u1.change_set_id as string)), status: "proposed" });
    await handleDecision(d, "tg:1001", "apply", a.id);
    expect(await price()).toBe(2.9);
    const r = await handleDecision(d, "tg:1001", "apply", b.id);
    expect(r.edit?.short).toMatch(/остаряло/);
    expect(await price()).toBe(2.9);
  });
});

describe("✅ and ❌ tapped together", () => {
  it("a ❌ that lands after the ✅ leaves the change applied, not marked cancelled", async () => {
    const { d, priceSet, store } = await setup();
    const cs = await priceSet(3.2);
    await handleDecision(d, "tg:1001", "apply", cs.id);
    const r = await handleDecision(d, "tg:1001", "cancel", cs.id);
    expect((await store.getChangeSet(cs.id)).status).toBe("applied");
    expect(r.edit?.short).not.toMatch(/Отказано/);
  });
});

describe("undo, undo", () => {
  it("goes back two steps instead of redoing the first undo", async () => {
    const { d, priceSet, price, tools, store, items, venue } = await setup();
    const site = await store.getSite(venue.id);
    const tea = await store.createChangeSet({ venue_id: venue.id, chat_ref: "tg:1001", summary_bg: "Чай", summary_en: "Tea", preview_bg: "p", preview_en: "p", source: "text", status: "proposed", changes: planChanges(site, [{ op: "set_price", item_id: items.Tea.id, price_eur: 2.4 }], ctx) });
    await handleDecision(d, "tg:1001", "apply", tea.id);
    const cap = await priceSet(3.2);
    await handleDecision(d, "tg:1001", "apply", cap.id);
    const u1 = await call(tools, "undo", { change_set_id: "last" });
    expect(u1.undoes).toBe(cap.id);
    await handleDecision(d, "tg:1001", "apply", u1.change_set_id as string);
    expect(await price()).toBe(2.9);
    const u2 = await call(tools, "undo", { change_set_id: "last" });
    expect(u2.undoes).toBe(tea.id);
  });
});

describe("a proposal message that fails to send", () => {
  it("is cancelled, so it does not block the chat for 2 hours, and the tool says so", async () => {
    const { deps, store, venue, items } = await setup();
    const messenger = new FakeMessenger();
    messenger.sendProposal = (async () => null) as unknown as FakeMessenger["sendProposal"];
    const tools = makeTools({ ...deps, messenger });
    const r = await call(tools, "propose_changes", { summary_bg: "x", summary_en: "x", changes: [{ op: "set_price", item_id: items.Latte.id, price_eur: 3.5 }] });
    expect(r.error).toMatch(/could not be sent/);
    expect(await store.findProposed(venue.id, "tg:1001")).toBeNull();
  });
});

describe("a turn that ends with no words", () => {
  const silent = { beta: { messages: { toolRunner() { const r = Promise.resolve({ stop_reason: "end_turn", content: [] }); return { then: r.then.bind(r) }; } } } } as unknown as Anthropic;
  it("gets a line instead of silence when nothing was shown", async () => {
    const { deps, messenger } = await setup();
    await runTurn(deps, { text: "хм", source: "text" }, { model: "m", effort: "low" }, silent);
    expect(messenger.sent.at(-1)?.text).toMatch(/Не разбрах/);
  });
});

describe("edited messages", () => {
  it("go to the agent as a correction; strangers and commands stay silent", async () => {
    const demo = await makeDemo();
    const runs: RunRequest[] = [];
    const messenger = new FakeMessenger();
    const d: BotDeps = { token: "t", store: demo.store, messenger, baseUrl: "https://x", now: () => T0, startRun: (r) => runs.push(r), transcribe: null, download: async () => ({ bytes: new Uint8Array([1]), contentType: "image/jpeg" }) };
    await handleInbound(d, { chatRef: "tg:1001", kind: "text", text: "Капучиното е 3,30", edited: true });
    expect(runs[0].text).toBe(`${EDITED_PREFIX}Капучиното е 3,30`);
    await handleInbound(d, { chatRef: "tg:9999", kind: "text", text: "hello", edited: true });
    await handleInbound(d, { chatRef: "tg:1001", kind: "text", text: "/help", edited: true });
    expect(runs).toHaveLength(1);
    expect(messenger.sent).toHaveLength(0);
  });
});

describe("Telegram repeats", () => {
  it("handles an update delivered twice once", async () => {
    const demo = await makeDemo();
    const runs: RunRequest[] = [];
    const d: BotDeps = { token: "t", store: demo.store, messenger: new FakeMessenger(), baseUrl: "https://x", now: () => T0, startRun: (r) => runs.push(r), transcribe: null, download: async () => ({ bytes: new Uint8Array([1]), contentType: "image/jpeg" }), botInfo: BOT_INFO };
    const bot = createBot(d);
    const u = textUpdate(1001, "Капучиното е 3,30");
    await bot.handleUpdate(u);
    await bot.handleUpdate(u);
    expect(runs).toHaveLength(1);
  });
});

describe("iPhone HEIC photos", () => {
  it("get a clear line instead of a failed download or a broken turn", async () => {
    const demo = await makeDemo();
    const runs: RunRequest[] = [];
    const messenger = new FakeMessenger();
    const d: BotDeps = { token: "t", store: demo.store, messenger, baseUrl: "https://x", now: () => T0, startRun: (r) => runs.push(r), transcribe: null, download: async () => ({ bytes: new Uint8Array([1]), contentType: "image/jpeg" }) };
    await handleInbound(d, { chatRef: "tg:1001", kind: "photo", text: "нова корица", media: { download: async () => ({ bytes: new Uint8Array([1, 2]), contentType: "application/octet-stream", name: "documents/IMG_0042.HEIC" }) } });
    expect(runs).toHaveLength(0);
    expect(messenger.sent.at(-1)?.text).toMatch(/HEIC/);
  });
});

describe("the recent conversation after a tap", () => {
  /** A client that only records the text the model was given. */
  const capture = (seen: string[]) =>
    ({
      beta: {
        messages: {
          toolRunner(body: { messages: { content: { type: string; text?: string }[] }[] }) {
            seen.push(body.messages[0].content.filter((c) => c.type === "text").map((c) => c.text).join("\n"));
            const r = Promise.resolve({ stop_reason: "end_turn", content: [{ type: "text", text: "ok" }] });
            return { then: r.then.bind(r) };
          },
        },
      },
    }) as unknown as Anthropic;

  it("says nothing waits once the owner applied the proposal, and names what still waits", async () => {
    const { d, deps, priceSet } = await setup();
    const seen: string[] = [];
    const cs = await priceSet(3.2, "Cappuccino 3.20");
    await runTurn(deps, { text: "капучиното 3,20", source: "text" }, { model: "m", effort: "low" }, capture(seen));
    await runTurn(deps, { text: "и?", source: "text" }, { model: "m", effort: "low" }, capture(seen));
    expect(seen[1]).toContain("Now waiting for the owner's decision: Cappuccino 3.20.");
    await handleDecision(d, "tg:1001", "apply", cs.id);
    await runTurn(deps, { text: "пусни пост за това", source: "text" }, { model: "m", effort: "low" }, capture(seen));
    expect(seen[2]).toContain("Now: no proposal is waiting for a decision.");
  });
});
