// app/api/ops/agent-lab/route.ts — the agent with production's model and key, on a throwaway in-memory demo venue (src/ops/agent-lab.ts).
// For testing what only the real model shows; it reads and writes no real venue and sends nothing to Telegram.
//   GET                          the eval case names
//   POST { "case": "<name>" }    one eval case (exact name), checked: { pass, why, shown }
//   POST { "steps": [...] }      a scripted conversation: { "say": "…" } | { "tap": "apply"|"change"|"cancel" } | { "role": "staff", "lang": "en" }
// Off (404) unless AGENT_LAB_ENABLED=true; then only Claudia's ops people (OPS_EMAILS, signed in) or a caller with TICK_SECRET
// (Authorization: Bearer …), and at most LAB_RUNS_PER_DAY runs a day in all. Turn the flag off again after a test round.
import { isChatLang } from "@/src/domain/types";
import { getServerDeps } from "@/src/server/deps";
import { isOpsUser } from "@/src/server/ops-backups";
import { getSessionUser } from "@/src/server/session";
import { AUTO_CASES, runAutoCase } from "@/src/ops/comment-auto-lab";
import { DRAFT_CASES, runDraftCase } from "@/src/ops/comment-lab";
import { CASES, runCase, runLab, type LabStep } from "@/src/ops/agent-lab";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const MAX_STEPS = 15;
const LAB_RUNS_PER_DAY = 400; // five passes over all cases
const enabled = () => process.env.AGENT_LAB_ENABLED?.trim().toLowerCase() === "true";
const MAX_SAY = 2000;

async function allowed(req: Request, tickSecret: string, opsEmails: readonly string[]): Promise<boolean> {
  if (!enabled()) return false;
  const bearer = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (tickSecret && bearer === tickSecret) return true;
  return isOpsUser(await getSessionUser().catch(() => null), opsEmails);
}

function parseSteps(x: unknown): LabStep[] | null {
  if (!Array.isArray(x) || x.length === 0 || x.length > MAX_STEPS) return null;
  const out: LabStep[] = [];
  for (const s of x) {
    if (!s || typeof s !== "object") return null;
    const o = s as Record<string, unknown>;
    if (typeof o.say === "string" && o.say.trim() && o.say.length <= MAX_SAY) out.push({ say: o.say });
    else if (o.tap === "apply" || o.tap === "change" || o.tap === "cancel") out.push({ tap: o.tap });
    else if (o.role === "owner" || o.role === "staff" || isChatLang(o.lang)) out.push({ role: o.role === "owner" || o.role === "staff" ? o.role : undefined, lang: isChatLang(o.lang) ? o.lang : undefined });
    else return null;
  }
  return out;
}

export async function GET(req: Request) {
  const deps = await getServerDeps(() => undefined);
  if (!(await allowed(req, deps.config.tickSecret, deps.config.opsEmails))) return Response.json({ error: "not found" }, { status: 404 });
  return Response.json({ model: deps.config.agentModel, effort: deps.config.agentEffort, cases: [...CASES, ...DRAFT_CASES, ...AUTO_CASES].map((c) => c.name) }, { headers: { "cache-control": "no-store" } });
}

export async function POST(req: Request) {
  const deps = await getServerDeps(() => undefined);
  if (!(await allowed(req, deps.config.tickSecret, deps.config.opsEmails))) return Response.json({ error: "not found" }, { status: 404 });
  if (!deps.config.anthropicApiKey) return Response.json({ error: "no ANTHROPIC_API_KEY" }, { status: 409 });
  if (!(await deps.store.bumpRateLimit("agent-lab:runs", 24 * 3_600_000, LAB_RUNS_PER_DAY, new Date().toISOString()))) return Response.json({ error: `at most ${LAB_RUNS_PER_DAY} runs a day` }, { status: 429 });
  const cfg = { model: deps.config.agentModel, effort: deps.config.agentEffort, apiKey: deps.config.anthropicApiKey };
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (typeof body?.case === "string") {
    const draft = DRAFT_CASES.find((c) => c.name === body.case);
    if (draft) return Response.json(await runDraftCase({ model: deps.config.commentDraftModel, apiKey: deps.config.anthropicApiKey }, draft), { headers: { "cache-control": "no-store" } });
    const auto = AUTO_CASES.find((c) => c.name === body.case);
    if (auto) return Response.json(await runAutoCase({ model: deps.config.commentDraftModel, apiKey: deps.config.anthropicApiKey }, auto), { headers: { "cache-control": "no-store" } });
    const k = CASES.find((c) => c.name === body.case);
    if (!k) return Response.json({ error: "unknown case" }, { status: 400 });
    return Response.json(await runCase(cfg, k), { headers: { "cache-control": "no-store" } });
  }
  const steps = parseSteps(body?.steps);
  if (!steps) return Response.json({ error: `steps: 1–${MAX_STEPS} of { say } (≤ ${MAX_SAY} chars), { tap }, { role, lang }` }, { status: 400 });
  const r = await runLab(cfg, steps);
  return Response.json({ model: cfg.model, effort: cfg.effort, turns: r.turns, sets: r.sets }, { headers: { "cache-control": "no-store" } });
}
