// WordPress's "Authorize Application" page returns the owner here (src/server/wp-approved.ts).
import { after } from "next/server";
import { getServerDeps } from "@/src/server/deps";
import { handleWpApproved } from "@/src/server/wp-approved";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const deps = await getServerDeps((fn) => after(fn));
  return handleWpApproved(req, { store: deps.store, secretKey: deps.destinationSecretKey, messenger: deps.messenger, fetch: deps.fetch, now: () => new Date() });
}
