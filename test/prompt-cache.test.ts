// test/prompt-cache.test.ts: the prompt cache is a prefix match, so one changed byte in the tools or the system prompt switches it off
// without any error. Real SDK, scripted replies: these read the requests as they go out.
import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it, vi } from "vitest";
import type { AgentDeps } from "@/src/agent/tools";
import { runTurn } from "@/src/agent/run";
import { FakeMessenger, makeDemo } from "./helpers";

type Body = { tools: unknown[]; system: { text: string; cache_control?: unknown }[]; cache_control?: unknown; messages: { role: string; content: unknown }[] };

/** Reads the menu, then the site, then answers: three model calls in one turn. */
function scripted() {
  const bodies: Body[] = [];
  const steps = [{ type: "tool_use", id: "t1", name: "get_menu", input: {} }, { type: "tool_use", id: "t2", name: "get_site", input: {} }, { type: "text", text: "Готово." }];
  const client = new Anthropic({
    apiKey: "test",
    maxRetries: 0,
    fetch: async (_url, init) => {
      const block = steps[bodies.length % steps.length];
      bodies.push(JSON.parse(String(init?.body)) as Body);
      const usage = { input_tokens: 12, output_tokens: 3, cache_read_input_tokens: 20_000, cache_creation_input_tokens: 400 };
      return Response.json({ id: `m${bodies.length}`, type: "message", role: "assistant", model: "claude-haiku-5-5", content: [block], stop_reason: block.type === "tool_use" ? "tool_use" : "end_turn", usage });
    },
  });
  return { client, bodies };
}

async function deps(now: string): Promise<AgentDeps> {
  const { store, venue } = await makeDemo();
  const member = (await store.findMember("tg:1001"))!;
  return { store, venueId: venue.id, chatRef: "tg:1001", member, messenger: new FakeMessenger(), now: () => new Date(now), baseUrl: "https://site.example" };
}

const cfg = { model: "claude-haiku-5-5", effort: "medium" as const };
const prefix = (b: Body) => JSON.stringify([b.tools, b.system]);

describe("prompt cache", () => {
  it("marks the instructions and the growing turn at every step, and sends the same start each time", async () => {
    const { client, bodies } = scripted();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    expect(await runTurn(await deps("2026-10-09T09:00:00.000Z"), { text: "Какво има в менюто?", source: "text" }, cfg, client)).toBe("Готово.");
    const logged = log.mock.calls.map((c) => String(c[0]));
    log.mockRestore();

    expect(bodies).toHaveLength(3);
    for (const b of bodies) {
      expect(b.system).toHaveLength(1);
      expect(b.system[0].cache_control).toEqual({ type: "ephemeral" });
      expect(b.cache_control).toEqual({ type: "ephemeral" });
    }
    expect(new Set(bodies.map(prefix)).size).toBe(1);
    // Each step's conversation continues the one before it, unchanged.
    for (let i = 1; i < bodies.length; i++) expect(bodies[i].messages.slice(0, bodies[i - 1].messages.length)).toEqual(bodies[i - 1].messages);
    expect(logged).toEqual(["[agent] last call tokens: cached 20000, written 400, uncached 12, output 3"]);
  });

  it("starts the same for another venue, day and message", async () => {
    const { client, bodies } = scripted();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await runTurn(await deps("2026-10-09T09:00:00.000Z"), { text: "Какво има в менюто?", source: "text" }, cfg, client);
    await runTurn(await deps("2026-12-24T18:30:00.000Z"), { text: "Кога работим?", source: "text" }, cfg, client);
    log.mockRestore();
    expect(bodies).toHaveLength(6);
    expect(new Set(bodies.map(prefix)).size).toBe(1);
  });
});
