// Sends the owner to their Shopify store's permission screen (?shop=<address>; admin key or owner session required); Shopify redirects back to /api/social/shopify/callback.
import { after } from "next/server";
import { adminGate, socialAuthOf } from "@/src/server/admin-auth";
import { getServerDeps } from "@/src/server/deps";
import { handleShopifyStart } from "@/src/server/shopify-connect";

export const dynamic = "force-dynamic";

export async function GET(req: Request, ctx: RouteContext<"/api/admin/[slug]/social/shopify/start">) {
  const { slug } = await ctx.params;
  const deps = await getServerDeps((fn) => after(fn));
  const gate = await adminGate(req, slug, { store: deps.store });
  if ("response" in gate) return gate.response;
  const { access } = gate;
  return handleShopifyStart(req, { store: deps.store, config: deps.config, secretKey: deps.destinationSecretKey, fetch: deps.fetch, now: () => new Date() }, access.venue, socialAuthOf(access));
}
