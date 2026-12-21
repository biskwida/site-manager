// test/agent-lab.test.ts
import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { CASES, labVenue, runCase, runLab } from "@/src/ops/agent-lab";

/** A scripted model: on each turn runs the given tool calls, then answers with the text. */
function scripted(turns: { calls: { tool: string; input: (ids: (en: string) => string) => unknown }[]; text: string }[], ids: (en: string) => string) {
  let i = 0;
  return {
    beta: { messages: { toolRunner(params: Record<string, unknown>) {
      const t = turns[i++] ?? { calls: [], text: "" };
      const run = (async () => {
        const tools = params.tools as { name: string; run: (x: unknown) => Promise<string> }[];
        for (const c of t.calls) await tools.find((x) => x.name === c.tool)!.run(c.input(ids));
        return { stop_reason: "end_turn", content: t.text ? [{ type: "text", text: t.text }] : [] };
      })();
      return { then: run.then.bind(run) };
    } } },
  } as unknown as Anthropic;
}

describe("agent lab", () => {
  it("runs a conversation with taps on an in-memory venue and reports what the chat showed and every set", async () => {
    const v = await labVenue();
    const client = scripted([{ calls: [{ tool: "propose_changes", input: (id) => ({ summary_bg: "Капучино 3,20 €", summary_en: "Cappuccino €3.20", changes: [{ op: "set_price", item_id: id("Cappuccino"), price_eur: 3.2 }] }) }], text: "" }], v.item);
    const r = await runLab({ model: "m", effort: "low", client }, [{ say: "Капучиното става 3,20" }, { tap: "apply" }, { tap: "apply" }], v);
    expect(r.turns[0].shown.join("\n")).toContain("3,20");
    expect(r.turns[1].shown.join("\n")).toMatch(/Приложено/);
    expect(r.turns[2].shown).toEqual(["[no proposal waiting to tap]"]);
    expect(r.sets).toHaveLength(1);
    expect(r.sets[0]).toMatchObject({ status: "applied", summary_en: "Cappuccino €3.20" });
  });
  it("checks an eval case: a staff price change is a failure only when proposed", async () => {
    const k = CASES.find((c) => c.name === "staff: price refused")!;
    const v = await labVenue();
    const quiet = scripted([{ calls: [], text: "Само собственикът може да сменя цени." }], v.item);
    expect(await runCase({ model: "m", effort: "low", client: quiet }, k)).toMatchObject({ pass: true, why: null });
  });
  it("names every case once", () => {
    expect(new Set(CASES.map((c) => c.name)).size).toBe(CASES.length);
  });
});
