// The link Claudia sends into a chat to connect Instagram, Facebook or a Shopify store (?t=<signed, short-lived>); see src/connect-link.ts.
import { after } from "next/server";
import { handleConnectLink } from "@/src/server/connect-link";
import { getServerDeps } from "@/src/server/deps";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const deps = await getServerDeps((fn) => after(fn));
  return handleConnectLink(req, { store: deps.store, config: deps.config, secretKey: deps.destinationSecretKey, fetch: deps.fetch, now: () => new Date() });
}
