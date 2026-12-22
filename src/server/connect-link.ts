// src/server/connect-link.ts
// Opens a connect link from a chat (src/connect-link.ts): checks it and sends the browser on to the network's own sign-in, with the
// same state and nonce cookie as a connect from the dashboard. The way back ends on a plain page, not in the dashboard.
import { readConnectTicket } from "../connect-link";
import { handleShopifyStart } from "./shopify-connect";
import { connectedSince, expiredLinkPage, handleSocialStart, type SocialConnectDeps } from "./social-connect";

/** GET /api/social/connect?t= → 302 to the sign-in, or a page that says to ask Claudia for a new link. */
export async function handleConnectLink(req: Request, d: SocialConnectDeps): Promise<Response> {
  const url = new URL(req.url);
  const ticket = d.secretKey ? readConnectTicket(url.searchParams.get("t"), d.secretKey, d.now()) : null;
  const venue = ticket ? await d.store.getVenue(ticket.venue_id).catch(() => null) : null;
  if (!ticket || !venue || (await connectedSince(d.store, venue.id, ticket.kind, ticket.issued))) return expiredLinkPage();
  const auth = { via: "link", issued: ticket.issued } as const;
  if (ticket.kind !== "shopify") return handleSocialStart(d, venue, auth, ticket.kind);
  return handleShopifyStart(new Request(`${url.origin}${url.pathname}?shop=${encodeURIComponent(ticket.shop ?? "")}`), d, venue, auth);
}
