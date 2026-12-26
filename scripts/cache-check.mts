// scripts/cache-check.mts: what prompt caching saves, measured with the real model on throwaway demo venues (src/ops/agent-lab.ts).
//   npm run cache:check                  prints the plan, spends nothing
//   npm run cache:check -- --run         3 cases with caching off, then on, one at a time (a few cents, stops at MAX_USD)
// Same code both ways: "off" leaves the cache markers out of the request just before it is sent. Needs ANTHROPIC_API_KEY.
import Anthropic from "@anthropic-ai/sdk";
import { CASES, runCase } from "../src/ops/agent-lab";

const MODEL = "claude-haiku-5-5";
/** $ per million tokens, prompts up to 100K (platform.claude.com pricing, 2026-12-26). */
const PRICE = { full: 0.1, written: 0.125, read: 0.01, output: 0.5 };
const NAMES = ["price: spoken", "price bulk", "chat: corrects"];
const MAX_USD = 0.25;

type Tally = { calls: number; full: number; written: number; read: number; output: number };
const zero = (): Tally => ({ calls: 0, full: 0, written: 0, read: 0, output: 0 });
const cost = (t: Tally) => (t.full * PRICE.full + t.written * PRICE.written + t.read * PRICE.read + t.output * PRICE.output) / 1e6;
const add = (a: Tally, b: Tally) => {
  a.calls += b.calls;
  a.full += b.full;
  a.written += b.written;
  a.read += b.read;
  a.output += b.output;
};
const withoutMarkers = (body: string) => JSON.stringify(JSON.parse(body, (key, value: unknown) => (key === "cache_control" ? undefined : value)));

const cases = NAMES.map((n) => CASES.find((c) => c.name.startsWith(n))!);
console.log(`${MODEL}; caching off, then on; cases: ${cases.map((c) => c.name).join(" | ")}`);
if (!process.argv.includes("--run")) process.exit(0);
const apiKey = process.env.ANTHROPIC_API_KEY?.trim();
if (!apiKey) throw new Error("Missing ANTHROPIC_API_KEY in .env.local (npm run env:set -- ANTHROPIC_API_KEY)");

let spent = 0;
for (const caching of [false, true]) {
  const sum = zero();
  for (const c of cases) {
    const t = zero();
    const client = new Anthropic({
      apiKey,
      fetch: async (url, init) => {
        if (spent > MAX_USD) throw new Error(`stopped at $${MAX_USD}`);
        const res = await fetch(url, caching ? init : { ...init, body: withoutMarkers(String(init?.body)) });
        if (!res.ok) {
          console.log(`  HTTP ${res.status}`);
          return res;
        }
        const { usage: u } = (await res.clone().json()) as { usage: Anthropic.Usage };
        const one: Tally = { calls: 1, full: u.input_tokens, written: u.cache_creation_input_tokens ?? 0, read: u.cache_read_input_tokens ?? 0, output: u.output_tokens };
        add(t, one);
        spent += cost(one);
        return res;
      },
    });
    const r = await runCase({ model: MODEL, effort: "medium", client }, c);
    add(sum, t);
    console.log(`${caching ? "ON " : "OFF"} ${r.pass ? "PASS" : `FAIL (${r.why})`} ${c.name}: ${JSON.stringify(t)} $${cost(t).toFixed(4)} ${(r.ms / 1000).toFixed(1)} s`);
  }
  console.log(`= ${caching ? "ON " : "OFF"} all: ${JSON.stringify(sum)} $${cost(sum).toFixed(4)}; counts toward the limit: ${sum.full + sum.written} tokens\n`);
}
console.log(`spent about $${spent.toFixed(2)}`);
