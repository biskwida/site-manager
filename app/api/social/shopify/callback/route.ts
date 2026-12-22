// Shopify's OAuth redirect: checks its signature, our state and the nonce cookie, stores the store's connection, back to the dashboard.
import { after } from "next/server";
import { getServerDeps } from "@/src/server/deps";
import { getSessionUser } from "@/src/server/session";
import { handleShopifyCallback } from "@/src/server/shopify-connect";
import { announceShopifyConnected } from "@/src/shopify/webhooks";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(req: Request) {
  const deps = await getServerDeps((fn) => after(fn));
  return handleShopifyCallback(req, {
    store: deps.store, config: deps.config, secretKey: deps.destinationSecretKey, fetch: deps.fetch, now: () => new Date(), sessionUser: getSessionUser,
    onConnected: (venue, info) => announceShopifyConnected({ store: deps.store, messenger: deps.messenger, now: () => new Date() }, venue, info),
  });
}
