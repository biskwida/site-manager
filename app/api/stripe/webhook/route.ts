// app/api/stripe/webhook/route.ts — Stripe's events (signature verified on the raw body, each event applied once). Works whatever BILLING_ENABLED says.
import { after } from "next/server";
import { handleStripeWebhook, stripeClient } from "@/src/server/billing";
import { getServerDeps } from "@/src/server/deps";
import { announceLive } from "@/src/server/go-live";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const deps = await getServerDeps((fn) => after(fn));
  return handleStripeWebhook(req, {
    store: deps.store,
    config: deps.config,
    stripe: stripeClient(deps.config),
    now: () => new Date(),
    // A payment that ends a preview: the owner is told in the chat and the site gets its own project.
    onLive: (venueId) => announceLive({ store: deps.store, messenger: deps.messenger, baseUrl: deps.config.publicBaseUrl, startDeploy: deps.startDeploy }, venueId),
  });
}
