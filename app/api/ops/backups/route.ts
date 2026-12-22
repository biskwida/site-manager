// app/api/ops/backups/route.ts — Claudia's backups page actions: back up one venue now, or put a venue back to a backup.
import { after } from "next/server";
import { sameOrigin } from "@/src/server/admin-auth";
import { getServerDeps } from "@/src/server/deps";
import { isOpsUser, opsBackupAction, parseOpsAction } from "@/src/server/ops-backups";
import { getSessionUser } from "@/src/server/session";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(req: Request) {
  const deps = await getServerDeps((fn) => after(fn));
  if (!isOpsUser(await getSessionUser(), deps.config.opsEmails)) return Response.json({ error: "not found" }, { status: 404 });
  if (!sameOrigin(req)) return Response.json({ error: "forbidden" }, { status: 403 });
  if (!deps.backups) return Response.json({ error: "Backups are off: set BACKUP_S3_*." }, { status: 409 });
  const a = parseOpsAction(await req.json().catch(() => null));
  if (!a) return Response.json({ error: "bad request" }, { status: 400 });
  const r = await opsBackupAction({ ...deps.backups, messenger: deps.messenger, now: () => new Date() }, a);
  return Response.json(r, { status: r.ok ? 200 : 409, headers: { "cache-control": "no-store" } });
}
