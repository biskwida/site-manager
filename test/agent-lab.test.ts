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
  it("a photo case passes with the owner's own photo and fails when the photo was edited", async () => {
    const k = CASES.find((c) => c.name === "photo as it is: dish, Bulgarian")!;
    // The model reads the held photo's id from its message, as the real one does.
    const model = (edit: boolean) => ({
      beta: { messages: { toolRunner(params: { tools: { name: string; run: (x: unknown) => Promise<string> }[]; messages: unknown }) {
        const run = (async () => {
          const tool = (name: string) => params.tools.find((t) => t.name === name)!;
          const media_id = /media_id: ([\w-]+)/.exec(JSON.stringify(params.messages))![1];
          const menu = await tool("get_menu").run({});
          const item_id = /"id":"([\w-]+)"[^{}]*"name_en":"Cappuccino"/.exec(menu)![1];
          if (edit) await tool("make_menu_photo").run({ media_id, item_id });
          await tool("propose_changes").run({ summary_bg: "Снимка", summary_en: "Photo", changes: [{ op: "set_item_image", item_id, media_id }] });
          return { stop_reason: "end_turn", content: [] };
        })();
        return { then: run.then.bind(run) };
      } } },
    }) as unknown as Anthropic;
    expect(await runCase({ model: "m", effort: "low", client: model(false) }, k)).toMatchObject({ pass: true, why: null });
    expect(await runCase({ model: "m", effort: "low", client: model(true) }, k)).toMatchObject({ pass: false, why: "edited the photo with make_menu_photo" });
  });
});
