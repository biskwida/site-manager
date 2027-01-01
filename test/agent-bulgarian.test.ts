// test/agent-bulgarian.test.ts
import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { nonBulgarianWords } from "@/src/agent/bulgarian";
import { runTurn } from "@/src/agent/run";
import type { AgentDeps } from "@/src/agent/tools";
import { FakeMessenger, makeDemo } from "./helpers";

type Step = { tool: string; input: unknown };
/** A model that runs `script`, ends with `text`, and answers the repair call with `repair`. */
async function turn(o: { text: string; repair?: string | Error; lang?: string; owner?: string; script?: (items: Record<string, { id: string }>) => Step[] }) {
  const demo = await makeDemo();
  const messenger = new FakeMessenger();
  const member = { ...(await demo.store.findMember("tg:1001"))!, lang: o.lang ?? "bg" };
  const deps: AgentDeps = { store: demo.store, venueId: demo.venue.id, chatRef: "tg:1001", member, messenger, now: () => new Date("2026-10-09T09:00:00.000Z"), baseUrl: "https://site.example" };
  const repairs: unknown[] = [];
  const results: string[] = [];
  const messages = {
    toolRunner: (p: { tools: { name: string; run: (i: unknown) => Promise<string> }[] }) => (async () => {
      for (const s of o.script?.(demo.items) ?? []) results.push(await p.tools.find((t) => t.name === s.tool)!.run(s.input));
      return { stop_reason: "end_turn", content: [{ type: "text", text: o.text }] };
    })(),
    create: async (p: unknown) => {
      repairs.push(p);
      if (o.repair instanceof Error) throw o.repair;
      return { stop_reason: "end_turn", content: [{ type: "text", text: o.repair ?? "" }] };
    },
  };
  const out = await runTurn(deps, { text: o.owner ?? "здравей", source: "text" }, { model: "m", effort: "medium" }, { beta: { messages } } as unknown as Anthropic);
  return { out, sent: messenger.sent, repairs, results };
}

describe("Claudia's Bulgarian has no Russian or Belarusian in it", () => {
  it("finds words with letters Bulgarian does not have, except the owner's own", () => {
    expect(nonBulgarianWords("Ето снимката, что вы искахте, ў менюто. Café 3,20 €")).toEqual(["вы", "ў"]);
    expect(nonBulgarianWords("Написах „мы открыты“", "напиши Мы открыты")).toEqual([]);
    expect(nonBulgarianWords("Готово, съм тук: ъгъл, щъркел, юфка")).toEqual([]);
  });

  it("a reply with such a word is put into Bulgarian before it is sent", async () => {
    const t = await turn({ text: "Цените были сменени.", repair: "Цените бяха сменени." });
    expect(t.repairs).toHaveLength(1);
    expect(t.sent.map((s) => s.text)).toEqual(["Цените бяха сменени."]);
    expect(t.out).toBe("Цените бяха сменени.");
  });

  it("no second call for clean Bulgarian or for an owner who writes Russian", async () => {
    expect((await turn({ text: "Готово." })).repairs).toHaveLength(0);
    expect((await turn({ text: "Цены были изменены.", lang: "ru" })).repairs).toHaveLength(0);
  });

  it("the reply goes out as written when the repair fails or does not help", async () => {
    for (const repair of [new Error("timeout"), "", "Цените были сменени."]) expect((await turn({ text: "Цените были сменени.", repair })).sent.at(-1)?.text).toBe("Цените были сменени.");
  });

  it("a proposal with such a word goes back to the model once and is not shown; the same call again passes", async () => {
    const step = (items: Record<string, { id: string }>, summary_bg: string): Step => ({ tool: "propose_changes", input: { summary_bg, summary_en: "Cappuccino €3.20", changes: [{ op: "set_price", item_id: items.Cappuccino.id, price_eur: 3.2 }] } });
    const t = await turn({ text: "", script: (i) => [step(i, "Новые цени")] });
    expect(t.results[0]).toContain("Новые");
    expect(t.sent.filter((s) => s.setId)).toHaveLength(0);
    const again = await turn({ text: "", script: (i) => [step(i, "Новые цени"), step(i, "Новые цени")] });
    expect(again.sent.filter((s) => s.setId)).toHaveLength(1);
  });
});
