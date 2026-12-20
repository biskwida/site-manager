// scripts/venue-set.mts
// npm run venue:set -- --slug coffique --change-limit 60      (sets the monthly change limit)
// npm run venue:set -- --slug coffique --change-limit none    (clears it: unlimited; with billing on, a trial or subscribed venue then follows its trial or plan limit)
// npm run venue:set -- --slug coffique --plan both --billing-status active --trial-ends 2026-11-02   (billing, 2026-10-19)
// npm run venue:set -- --slug my-cafe --preview off          (a preview site built in the chat goes live: the owner is told, the site gets its own project)
// npm run venue:set -- --slug my-cafe --preview on           (a hosted site becomes a preview again, for another 30 days)
// Patches one venue's settings and prints the result. Never prints secrets: no admin token, no env values, no Stripe ids.
import { parseBillingStatusArg, parsePlanArg, parseTrialEndsArg } from "../src/billing/plans";
import { PREVIEW_CHANGE_LIMIT, PREVIEW_DAYS, previewEndsAt } from "../src/billing/preview";
import { goLive } from "../src/server/go-live";
import { parseChangeLimit } from "../src/domain/limits";
import type { VenuePatch } from "../src/store/types";
import { makeServerDeps } from "../src/server/deps";
import { changeUsage } from "../src/store/usage";
import { parseArgs } from "./invite-lines.mts";

const USAGE = `Usage: npm run venue:set -- --slug my-cafe [--change-limit 60|none] [--plan admin|social|both|none] [--billing-status trialing|active|past_due|paused|canceled|none] [--trial-ends 2026-11-02|none] [--ai-label on|off] [--preview on|off]
  --change-limit    applied change sets per calendar month in the venue's time zone (undo and automatic sets do not count); none = no override (unlimited; with billing on, a free trial or a Stripe subscription follows the trial's or plan's limit)
  --plan            the venue's billing plan; none = no plan chosen
  --billing-status  the venue's billing status; none = billing does not touch the venue
  --trial-ends      when the free trial ends: an ISO date (00:00 UTC) or date and time; none = no trial end
  --ai-label        on = restyled pictures are labelled as AI-made (caption note + Instagram's AI label); off = not labelled
  --preview         off = a preview site (built in the chat, not paid for) becomes a normal site: the "Preview" bar goes, search engines may
                    index it, the owner is told in the chat and the site gets its own project; on = a hosted Claudia site (one without its
                    own project) becomes a preview from now: the bar, ${PREVIEW_CHANGE_LIMIT} changes, taken down after ${PREVIEW_DAYS} days
  At least one of the six is needed.`;

const args = parseArgs(process.argv);
const slug = args.get("slug")?.trim();
const FLAGS = ["change-limit", "plan", "billing-status", "trial-ends", "ai-label", "preview"] as const;
if (!slug || !FLAGS.some((f) => args.has(f))) {
  console.error(USAGE);
  process.exit(1);
}
const bad = (e: Error) => {
  console.error(`${e.message}\n${USAGE}`);
  process.exit(1);
};
let limit: number | null | undefined;
if (args.has("change-limit")) {
  const v = parseChangeLimit(args.get("change-limit") ?? "");
  if (v instanceof Error) bad(v);
  else limit = v;
}
const patch: VenuePatch = {};
if (args.has("plan")) {
  const v = parsePlanArg(args.get("plan") ?? "");
  if (v instanceof Error) bad(v);
  else patch.plan = v;
}
if (args.has("billing-status")) {
  const v = parseBillingStatusArg(args.get("billing-status") ?? "");
  if (v instanceof Error) bad(v);
  else patch.billing_status = v;
}
if (args.has("trial-ends")) {
  const v = parseTrialEndsArg(args.get("trial-ends") ?? "");
  if (v instanceof Error) bad(v);
  else patch.trial_ends_at = v;
}
if (args.has("ai-label")) {
  const v = args.get("ai-label")?.trim().toLowerCase();
  if (v !== "on" && v !== "off") bad(new Error('--ai-label takes "on" or "off"'));
  else patch.ai_label = v === "on";
}
let preview: "on" | "off" | undefined;
if (args.has("preview")) {
  const v = args.get("preview")?.trim().toLowerCase();
  if (v !== "on" && v !== "off") bad(new Error('--preview takes "on" or "off"'));
  else preview = v;
}

// The memory store logs the demo venue's admin link (with its key) on start: drop any log line that carries a key.
const deps = await makeServerDeps({ defer: (fn) => void fn(), log: (line) => void (line.includes("key=") || console.log(line)) });
const venue = await deps.store.getVenueBySlug(slug);
if (!venue) {
  console.error(`No venue "${slug}"; nothing changed.`);
  process.exit(1);
}
const before = venue;
let updated = venue;
if (limit !== undefined) updated = await deps.store.setChangeLimit(venue.id, limit);
if (Object.keys(patch).length) updated = await deps.store.updateVenue(venue.id, patch);
let previewNote: string | null = null;
if (preview === "off") {
  // The owner is told in the chat and the site's own project is started (when this server deploys sites); see src/server/go-live.ts.
  const went = await goLive({ store: deps.store, messenger: deps.messenger, baseUrl: deps.config.publicBaseUrl, startDeploy: deps.startDeploy }, venue.id);
  previewNote = went ? "preview -> live (the owner was told in the chat)" : "not a preview; nothing changed";
  updated = await deps.store.getVenue(venue.id);
} else if (preview === "on") {
  if (updated.site_mode !== "claudia" || updated.status !== "live") previewNote = "only a live Claudia site can be a preview; nothing changed";
  else if (updated.deploy) previewNote = "this site has its own project, which a preview mark cannot cover; nothing changed";
  else {
    updated = await deps.store.updateVenue(venue.id, { preview_since: new Date().toISOString(), preview_reminder_sent: null });
    previewNote = `live -> preview until ${previewEndsAt(updated)}`;
  }
}
const show = (l: number | null) => (l === null ? "unlimited" : `${l} per month`);
console.log(`venue ${updated.slug} (${updated.id})${deps.isMemory ? " in the MEMORY store (lost on exit)" : ""}`);
if (limit !== undefined) {
  const usage = await changeUsage(deps.store, updated, new Date());
  console.log(`change limit: ${show(before.change_limit)} -> ${show(updated.change_limit)} (months in ${updated.tz})`);
  console.log(`this month:   ${usage.used} applied${usage.limit === null ? "" : ` of ${usage.limit}${usage.reached ? " (limit reached)" : ""}`}; the count restarts on ${usage.resets_on}`);
}
const dash = (v: string | null) => v ?? "-";
if ("plan" in patch) console.log(`plan:           ${dash(before.plan)} -> ${dash(updated.plan)}`);
if ("billing_status" in patch) console.log(`billing status: ${dash(before.billing_status)} -> ${dash(updated.billing_status)}`);
if ("trial_ends_at" in patch) console.log(`trial ends:     ${dash(before.trial_ends_at)} -> ${dash(updated.trial_ends_at)}`);
if (previewNote) console.log(`preview:        ${previewNote}`);
if ("ai_label" in patch) console.log(`ai label:       ${before.ai_label ? "on" : "off"} -> ${updated.ai_label ? "on" : "off"}`);
