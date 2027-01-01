// The short link in the chat that leads to the owner's WordPress approve page (src/server/wp-approved.ts).
import { after } from "next/server";
import { getServerDeps } from "@/src/server/deps";
import { handleWpConnect } from "@/src/server/wp-approved";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const deps = await getServerDeps((fn) => after(fn));
  return handleWpConnect(req, { secretKey: deps.destinationSecretKey, baseUrl: deps.config.publicBaseUrl, now: () => new Date() });
}
