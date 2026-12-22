// src/server/tick.ts
import type { Messenger } from "../bot/messenger";
import type { TrialBilling } from "../billing/reminders";
import type { SyncDeps } from "../destinations/sync";
import type { BackupDeps } from "../backup/run";
import type { Deployer } from "../deploy/types";
import type { NotifyOps } from "../ops/notify";
import type { DraftFn } from "../social/comments-draft";
import type { Store } from "../store/types";
import { runTick, type TickDeps } from "../tick";
import { authorizeAdminAccess, sameOrigin } from "./admin-auth";
import type { SessionUser } from "./session";

/**
 * Auth: x-tick-secret header, Authorization: Bearer <TICK_SECRET> (Vercel Cron with CRON_SECRET), ?key=<admin token> (one venue), or
 * ?slug=<venue> with the signed-in owner's session (the account dashboard's deploy nudge; a POST then needs a same-host Origin/Referer).
 * A ?key= that does not match is refused even when a session exists. `baseUrl` (default config.publicBaseUrl) is the dashboard link of the Google notices.
 */
export async function handleTickRequest(req: Request, deps: { config: { tickSecret: string; publicBaseUrl?: string; previewAutoDelete?: boolean }; store: Store; messenger: Messenger; deployer?: Deployer | null; sync?: SyncDeps | null; comments?: { draft: DraftFn } | null; postIdeas?: TickDeps["postIdeas"]; campaigns?: TickDeps["campaigns"]; billing?: TrialBilling | null; backups?: BackupDeps | null; notifyOps?: NotifyOps | null; baseUrl?: string; sessionUser?: () => Promise<Pick<SessionUser, "id"> | null> }, now = new Date()): Promise<Response> {
  const url = new URL(req.url);
  const secret = deps.config.tickSecret;
  const bearer = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  const global = !!secret && (req.headers.get("x-tick-secret") === secret || bearer === secret);
  let venueId: string | undefined;
  if (!global) {
    const key = url.searchParams.get("key");
    const slug = url.searchParams.get("slug");
    let venue = null;
    if (key) venue = await deps.store.findVenueByAdminToken(key); // any key names its venue; a wrong key is never rescued by a session
    else if (slug) {
      const access = await authorizeAdminAccess(null, slug, { store: deps.store, sessionUser: deps.sessionUser ?? (async () => null) });
      if (access && req.method !== "GET" && req.method !== "HEAD" && !sameOrigin(req)) return new Response("forbidden", { status: 403 });
      venue = access?.venue ?? null;
    }
    if (!venue) return new Response("unauthorized", { status: 401 });
    venueId = venue.id;
  }
  // Ended, unpaid and unused previews are warned and deleted by the global tick only, and only when the setting allows it.
  const previewDelete = global && deps.config.previewAutoDelete ? { blobs: deps.backups?.blobs ?? null, deployer: deps.deployer ?? null, notifyOps: deps.notifyOps ?? null } : null;
  const report = await runTick({ store: deps.store, messenger: deps.messenger, now, venueId, deployer: deps.deployer ?? null, sync: deps.sync ?? null, comments: deps.comments ?? null, postIdeas: deps.postIdeas ?? null, campaigns: deps.campaigns ?? null, billing: deps.billing ?? null, backups: deps.backups ?? null, baseUrl: deps.baseUrl ?? deps.config.publicBaseUrl, previewDelete });
  return Response.json({ ok: true, at: now.toISOString(), ...report });
}
