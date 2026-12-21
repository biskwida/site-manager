// src/ops/report.ts
// Server-only (the constants are shared with the form). A visitor's "Report this site" (app/[slug]/report): the operator gets a note
// with the site, the reason, the visitor's words and the command that deletes the site (src/ops/notify.ts). Nothing is stored but the
// rate-limit counters, and nothing about the visitor goes into the note: their address is only hashed for the per-visitor limit.
import { z } from "zod";
import type { Store } from "../store/types";
import { sha256Hex } from "../server/hash";
import { deleteCommand, type NotifyOps } from "./notify";

export const REPORT_REASONS = ["scam", "impersonation", "adult", "hate", "illegal", "other"] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];
export const REPORT_NOTE_MAX = 1000;

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** Reports one visitor may send in an hour. */
export const REPORTS_PER_IP_PER_HOUR = 5;
/** Reports the whole server takes in a day: a flood of fake reports cannot flood the operator's chat. */
export const REPORTS_PER_DAY = 100;
/** Notes about one site in a day: after that the reports are counted and dropped (the operator knows already). */
export const NOTES_PER_SITE_PER_DAY = 5;

const ReportSchema = z.object({
  slug: z.string().min(1).max(60),
  reason: z.enum(REPORT_REASONS),
  note: z.string().max(REPORT_NOTE_MAX).optional(),
});

export interface ReportDeps {
  store: Store;
  notifyOps: NotifyOps;
  rateSalt: string;
  /** The site's public address, for the note. */
  siteUrl: (slug: string) => string;
  now: () => Date;
}

const json = (status: number, body: object) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function handleReport(d: ReportDeps, req: Request): Promise<Response> {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return json(400, { error: "bad_request" });
  }
  const parsed = ReportSchema.safeParse(body);
  if (!parsed.success) return json(400, { error: "bad_request" });
  const { slug, reason } = parsed.data;
  const note = (parsed.data.note ?? "").replace(/\s+/g, " ").trim();
  const nowIso = d.now().toISOString();
  const ip = (req.headers.get("x-forwarded-for")?.split(",")[0] ?? "").trim() || "unknown";
  if (!(await d.store.bumpRateLimit(`report:ip:${sha256Hex(ip + d.rateSalt)}`, HOUR_MS, REPORTS_PER_IP_PER_HOUR, nowIso))) return json(429, { error: "rate_limited" });
  if (!(await d.store.bumpRateLimit("report:global", DAY_MS, REPORTS_PER_DAY, nowIso))) return json(429, { error: "rate_limited" });
  const venue = await d.store.getVenueBySlug(slug);
  if (!venue || venue.status !== "live") return json(404, { error: "not_found" });
  console.log(`[report] ${venue.slug}: ${reason}`);
  if (await d.store.bumpRateLimit(`report:site:${venue.id}`, DAY_MS, NOTES_PER_SITE_PER_DAY, nowIso))
    await d
      .notifyOps({
        subject: `Report about ${venue.slug}: ${reason}`,
        lines: [`"${venue.name}"`, d.siteUrl(venue.slug), ...(note ? ["", `Visitor wrote: ${note}`] : []), "", "To delete it:", deleteCommand(venue.slug)],
      })
      .catch(() => {});
  return json(200, { ok: true });
}
