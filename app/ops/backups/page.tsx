// app/ops/backups/page.tsx — Claudia's own backups page: every live venue, its daily backups, "Back up now" and "Put back".
// Signed-in OPS_EMAILS accounts only; anyone else gets the ordinary 404.
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { after } from "next/server";
import { getServerDeps } from "@/src/server/deps";
import { isOpsUser, opsBackupsOverview } from "@/src/server/ops-backups";
import { getSessionUser } from "@/src/server/session";
import { OpsBackups } from "./OpsBackups";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Резервни копия · Claudia", robots: { index: false, follow: false } };

export default async function Page() {
  const user = await getSessionUser();
  if (!user) redirect(`/login?next=${encodeURIComponent("/ops/backups")}`);
  const deps = await getServerDeps((fn) => after(fn));
  if (!isOpsUser(user, deps.config.opsEmails)) notFound();
  const rows = deps.backups ? await opsBackupsOverview(deps.store, new Date()) : [];
  return <OpsBackups rows={rows} enabled={deps.backups !== null} keep={deps.backups?.keep ?? 3} hour={deps.backups?.hour ?? 4} />;
}
