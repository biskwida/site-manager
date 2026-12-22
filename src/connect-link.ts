// src/connect-link.ts
// Server-only. The links Claudia sends into a chat to connect Instagram, Facebook or a Shopify store (GET /api/social/connect?t=).
// Chat messages get forwarded, so such a link must not open the dashboard: it carries a signed note that says which venue and
// which account, and until when. It cannot do anything else, and it stops working once that account is connected
// (src/server/connect-link.ts). It is not stored anywhere. Unlike the dashboard link, it never contains the dashboard key.
import { createHmac, timingSafeEqual } from "node:crypto";

export const CONNECT_PATH = "/api/social/connect";
/** A link the owner just asked for. */
export const CONNECT_LINK_MS = 3_600_000;
/** The link in the message about a finished new site: it comes unasked, so it may be read later. */
export const WELCOME_LINK_MS = 24 * 3_600_000;
const MAX_TICKET = 1024;

export type ConnectKind = "instagram" | "facebook" | "shopify";
export interface ConnectTicket {
  venue_id: string;
  kind: ConnectKind;
  /** shopify: the store's `.myshopify.com` address. */
  shop?: string;
  issued: number;
  expires: number;
}

/** Makes the link for one venue and account; what the chat tools get instead of any key. */
export type ConnectLink = (o: { venueId: string; kind: ConnectKind; shop?: string; ttlMs?: number }) => string;

const sign = (body: string, secretKey: Buffer) =>
  createHmac("sha256", createHmac("sha256", secretKey).update("site-manager:connect-link:v1").digest()).update(body).digest();

export function makeConnectLink(baseUrl: string, secretKey: Buffer, now: () => Date): ConnectLink {
  return ({ venueId, kind, shop, ttlMs = CONNECT_LINK_MS }) => {
    const issued = now().getTime();
    const ticket: ConnectTicket = { venue_id: venueId, kind, ...(shop ? { shop } : {}), issued, expires: issued + ttlMs };
    const body = Buffer.from(JSON.stringify(ticket)).toString("base64url");
    return `${baseUrl}${CONNECT_PATH}?t=${body}.${sign(body, secretKey).toString("base64url")}`;
  };
}

/** What the link says, when the signature is ours and it has not expired; null otherwise. */
export function readConnectTicket(raw: string | null, secretKey: Buffer, now: Date): ConnectTicket | null {
  if (!raw || raw.length > MAX_TICKET) return null;
  const [body, sig, ...rest] = raw.split(".");
  if (!body || !sig || rest.length > 0) return null;
  const given = Buffer.from(sig, "base64url");
  const want = sign(body, secretKey);
  if (given.length !== want.length || !timingSafeEqual(given, want)) return null;
  // Signed by us, so the shape is ours.
  const ticket = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as ConnectTicket;
  return ticket.expires > now.getTime() ? ticket : null;
}
