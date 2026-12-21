// app/api/report/route.ts — POST {slug, reason, note?}: a visitor's "Report this site" (src/ops/report.ts). Rate-limited, no login.
import { after } from "next/server";
import { publicUrl } from "@/src/bot/links";
import { handleReport } from "@/src/ops/report";
import { getServerDeps } from "@/src/server/deps";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const deps = await getServerDeps((fn) => after(fn));
  return handleReport({ store: deps.store, notifyOps: deps.notifyOps, rateSalt: deps.config.rateSalt, siteUrl: (slug) => publicUrl(deps.config.publicBaseUrl, slug), now: () => new Date() }, req);
}
