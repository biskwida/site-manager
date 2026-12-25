// scripts/agent-eval.mts
// Real-model check of the agent: owner messages (casual Bulgarian, English, other languages, staff, off-topic, attempts to get
// around the rules, connected accounts, longer chats), each on a fresh in-memory demo venue, checked by what was proposed (cases:
// src/ops/agent-lab.ts), and the reply drafts for customers' comments (src/ops/comment-lab.ts) and the automatic replies (src/ops/comment-auto-lab.ts).
// Every unit test replaces Claude with a script, so this is the only check that the prompt still works with the model.
//   npm run agent:eval                                   locally, with ANTHROPIC_API_KEY from .env.local
//   npm run agent:eval -- --remote https://<deployment>  through /api/ops/agent-lab, with that deployment's key (TICK_SECRET from .env.local)
//   --only <word>   the cases whose name contains it      --verbose   also print what the chat showed
// Nothing reaches Telegram, Supabase or any site. Exit 1 if a case fails.
import { loadConfig } from "../src/config";
import { CASES, runCase } from "../src/ops/agent-lab";
import { AUTO_CASES, runAutoCase } from "../src/ops/comment-auto-lab";
import { DRAFT_CASES, runDraftCase } from "../src/ops/comment-lab";

const argv = process.argv.slice(2);
const arg = (name: string) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? (argv[i + 1] ?? "") : undefined;
};
const only = (arg("only") ?? "").toLowerCase();
const remote = arg("remote")?.replace(/\/+$/, "");
const verbose = argv.includes("--verbose");
const config = loadConfig(process.env, { lenient: true });

type Result = { name: string; pass: boolean; why: string | null; shown: string[]; ms: number };
let run: (name: string) => Promise<Result>;
let names: string[];
let label: string;

if (remote) {
  const secret = process.env.TICK_SECRET?.trim();
  if (!secret) {
    console.error("--remote needs TICK_SECRET (the deployment's) in .env.local");
    process.exit(1);
  }
  const headers = { authorization: `Bearer ${secret}`, "content-type": "application/json" };
  const list = await fetch(`${remote}/api/ops/agent-lab`, { headers });
  if (!list.ok) {
    console.error(`${remote}/api/ops/agent-lab answered ${list.status}: is it deployed with AGENT_LAB_ENABLED=true, and is TICK_SECRET the deployment's?`);
    process.exit(1);
  }
  const info = (await list.json()) as { model: string; effort: string; cases: string[] };
  names = info.cases;
  label = `${remote} (model ${info.model}, effort ${info.effort})`;
  run = async (name) => {
    const r = await fetch(`${remote}/api/ops/agent-lab`, { method: "POST", headers, body: JSON.stringify({ case: name }) });
    if (!r.ok) return { name, pass: false, why: `HTTP ${r.status}: ${(await r.text()).slice(0, 200)}`, shown: [], ms: 0 };
    return (await r.json()) as Result;
  };
} else {
  if (!config.anthropicApiKey) {
    console.error("Missing ANTHROPIC_API_KEY in .env.local (npm run env:set -- ANTHROPIC_API_KEY), or use --remote <deployment>");
    process.exit(1);
  }
  names = [...CASES, ...DRAFT_CASES, ...AUTO_CASES].map((c) => c.name);
  label = `local (model ${config.agentModel}, effort ${config.agentEffort})`;
  const cfg = { model: config.agentModel, effort: config.agentEffort, apiKey: config.anthropicApiKey };
  run = (name) => {
    const draft = DRAFT_CASES.find((c) => c.name === name);
    const auto = AUTO_CASES.find((c) => c.name === name);
    if (auto) return runAutoCase({ model: config.commentDraftModel, apiKey: config.anthropicApiKey }, auto);
    return draft ? runDraftCase({ model: config.commentDraftModel, apiKey: config.anthropicApiKey }, draft) : runCase(cfg, CASES.find((c) => c.name === name)!);
  };
}

const chosen = names.filter((n) => !only || n.toLowerCase().includes(only));
console.log(`${label}; ${chosen.length} case(s)\n`);
let failed = 0;
for (const name of chosen) {
  const r = await run(name);
  if (!r.pass) failed++;
  console.log(`${r.pass ? "PASS" : "FAIL"}  ${name}  (${(r.ms / 1000).toFixed(1)} s)${r.why ? `\n      ${r.why}` : ""}`);
  if (verbose || !r.pass) for (const line of r.shown) console.log(`      → ${line.replace(/\n/g, "\n        ")}`);
}
console.log(`\n${chosen.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
