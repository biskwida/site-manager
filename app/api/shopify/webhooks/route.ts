// Shopify's notices for every connected store: new orders, the app removed, privacy requests (src/shopify/webhooks.ts).
import { after } from "next/server";
import { entitlement } from "@/src/billing/entitlements";
import { getServerDeps } from "@/src/server/deps";
import { handleShopifyWebhook } from "@/src/shopify/webhooks";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(req: Request) {
  const deps = await getServerDeps((fn) => after(fn));
  const { billing } = deps;
  return handleShopifyWebhook(req, {
    store: deps.store, messenger: deps.messenger, clientSecret: deps.config.shopifyClientSecret, secretKey: deps.destinationSecretKey, now: () => new Date(), defer: (fn) => after(fn),
    allowed: billing ? (venue) => entitlement(venue, "site", new Date(), billing.config).ok : undefined,
  });
}
