// src/server/shopify-connect.ts
// Server-only. Connects a venue's Shopify store (docs/SHOPIFY.md). Started from the dashboard with the store's address (admin
// key or owner session), finished by Shopify's OAuth redirect: the callback checks Shopify's hmac, our signed state, the nonce
// cookie and that the answer is for the store the owner typed; it trades the code for an expiring token pair, checks the granted
// permissions and stores the connection. One store belongs to one venue. Shares the state, nonce cookie and way back of
// src/server/social-connect.ts. Tokens are stored encrypted and are never logged, rendered or put in a URL.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Config } from "../config";
import { decryptSecrets, encryptSecrets } from "../destinations/secrets";
import { exchangeShopifyCode, ShopifyApiError, ShopifyClient, validateShopDomain, type ShopInfo } from "../destinations/shopify-client";
import type { Venue } from "../domain/types";
import { DAILY_KEY, DAILY_ON, SHOPIFY_DEFAULTS } from "../shopify/settings";
import { connectOrigin } from "./google-connect";
import {
  backToDashboard, checkState, genericPage, NO_STORE, nonceCookie, type SocialAuth, type SocialConnectDeps, type SocialResult,
  SOCIAL_STATE_TTL_MS, signSocialState, stateKey,
} from "./social-connect";

export const SHOPIFY_CALLBACK_PATH = "/api/social/shopify/callback";
/** Must match `scopes` in shopify/shopify.app.toml (a test compares them). */
export const SHOPIFY_SCOPES = [
  "read_products", "write_products", "read_content", "write_content", "read_orders", "read_inventory", "write_inventory", "read_locations",
  "read_merchant_managed_fulfillment_orders", "write_merchant_managed_fulfillment_orders", "read_publications", "write_publications", "read_discounts", "write_discounts",
] as const;

export interface ShopifyConnectServerDeps extends SocialConnectDeps {
  /** Called after the store is saved (the first chat message); a failure is logged by class only. */
  onConnected?: (venue: Venue, info: ShopInfo) => Promise<void>;
}

/** The Connect button needs the app's client id + secret and the destination key. */
export function shopifyAvailability(c: Partial<Pick<Config, "shopifyClientId" | "shopifyClientSecret">>, secretKey: Buffer | null): boolean {
  return Boolean(secretKey && c.shopifyClientId && c.shopifyClientSecret);
}

/** What an owner types or pastes → `<name>.myshopify.com`: the name alone, that address, or the admin's address. null = none of these. */
export function shopFromInput(raw: string): string | null {
  const s = raw.trim().toLowerCase().replace(/^https?:\/\//, "");
  const admin = /^admin\.shopify\.com\/store\/([a-z0-9-]+)/.exec(s);
  const host = admin ? admin[1] : s.replace(/[/?#].*$/, "");
  return validateShopDomain(host.includes(".") ? host : `${host}.myshopify.com`);
}

/** Shopify's signature on a redirect: every other parameter, sorted, as `k=v` joined with `&`. */
export function validShopifyHmac(params: URLSearchParams, secret: string): boolean {
  const given = params.get("hmac") ?? "";
  if (!/^[0-9a-f]{64}$/i.test(given)) return false;
  const message = [...params].filter(([k]) => k !== "hmac" && k !== "signature").sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => `${k}=${v}`).join("&");
  return timingSafeEqual(createHmac("sha256", secret).update(message).digest(), Buffer.from(given, "hex"));
}

/** The permissions still missing; Shopify may list only write_x, which includes read_x. */
export function missingScopes(granted: readonly string[]): string[] {
  const has = new Set(granted);
  return SHOPIFY_SCOPES.filter((s) => !has.has(s) && !(s.startsWith("read_") && has.has(s.replace(/^read_/, "write_"))));
}

/** GET /api/admin/[slug]/social/shopify/start?shop= → 302 to the store's permission screen. */
export async function handleShopifyStart(req: Request, d: ShopifyConnectServerDeps, venue: Venue, auth: SocialAuth): Promise<Response> {
  if (!shopifyAvailability(d.config, d.secretKey) || !d.secretKey) {
    return Response.json({ error: { code: "social_unavailable", bg: "Свързването с Shopify не е включено на този сървър.", en: "Connecting Shopify is not enabled on this server." } }, { status: 503, headers: NO_STORE });
  }
  const origin = connectOrigin(req, d.config);
  const shop = shopFromInput(new URL(req.url).searchParams.get("shop") ?? "");
  if (!shop) return backToDashboard(d, venue.slug, typeof auth === "string" ? auth : null, "shopify_address", undefined, { base: origin, anchor: "shopify" });
  const nonce = randomBytes(16).toString("hex");
  const who = typeof auth === "string" ? { r: encryptSecrets({ key: auth }, d.secretKey) } : { r: "", a: "session" as const };
  const state = signSocialState({ k: "shopify", v: venue.id, n: nonce, exp: d.now().getTime() + SOCIAL_STATE_TTL_MS, ...who, t: encryptSecrets({ shop }, d.secretKey) }, stateKey(d.config.shopifyClientSecret!));
  const url = new URL(`https://${shop}/admin/oauth/authorize`);
  url.searchParams.set("client_id", d.config.shopifyClientId!);
  url.searchParams.set("scope", SHOPIFY_SCOPES.join(","));
  url.searchParams.set("redirect_uri", `${origin}${SHOPIFY_CALLBACK_PATH}`);
  url.searchParams.set("state", state);
  return new Response(null, { status: 302, headers: { ...NO_STORE, location: url.toString(), "set-cookie": nonceCookie(nonce, SOCIAL_STATE_TTL_MS / 1000, origin.startsWith("https://")), "referrer-policy": "no-referrer" } });
}

/** GET /api/social/shopify/callback?code&hmac&host&shop&state&timestamp */
export async function handleShopifyCallback(req: Request, d: ShopifyConnectServerDeps): Promise<Response> {
  const params = new URL(req.url).searchParams;
  const secret = d.config.shopifyClientSecret;
  if (!secret || !validShopifyHmac(params, secret)) return genericPage();
  const checked = await checkState(d, params.get("state"), "shopify", req.headers.get("cookie"));
  if (!checked || !checked.sameBrowser || params.get("error")) return genericPage();
  const { venue, adminKey, state } = checked;
  const back = (r: SocialResult) => backToDashboard(d, venue.slug, adminKey, r, state.ret, { base: connectOrigin(req, d.config), anchor: "shopify" });
  try {
    const wanted = state.t ? decryptSecrets(state.t, d.secretKey!).shop : null;
    const shop = validateShopDomain(params.get("shop") ?? "");
    const code = params.get("code") ?? "";
    if (!shop || shop !== wanted || !code || code.length > 2048) return back("shopify_error");
    const taken = (await d.store.findDestinationsByConfig("shopify", "shop", shop)).some((x) => x.venue_id !== venue.id && x.status !== "disconnected");
    if (taken) return back("shopify_taken");
    const now = d.now();
    const { scopes, ...tokens } = await exchangeShopifyCode(d.fetch, { clientId: d.config.shopifyClientId!, clientSecret: secret }, shop, code, now);
    if (missingScopes(scopes).length > 0) return back("shopify_scope");
    const info = await new ShopifyClient({ shop, accessToken: tokens.access_token, fetch: d.fetch }).shop();
    // A reconnect of the same store keeps the owner's settings and which season packages were already proposed.
    const old = await d.store.getDestination(venue.id, "shopify");
    const kept = old?.config.shop === shop ? old.config : {};
    await d.store.upsertDestination({
      venue_id: venue.id, kind: "shopify", status: "connected", secrets: encryptSecrets(tokens, d.secretKey!),
      config: { ...SHOPIFY_DEFAULTS, ...kept, shop, shop_name: info.name, currency: info.currency, tz: info.tz, country: info.country, connected_at: now.toISOString(), [DAILY_KEY]: DAILY_ON },
    });
    if (d.onConnected) await d.onConnected(venue, info).catch((e: unknown) => console.error(`[shopify] first message for venue ${venue.id} failed: ${e instanceof Error ? e.name : "error"}`));
    return back("shopify_connected");
  } catch (e) {
    console.error(`[shopify] callback failed for venue ${venue.id}: ${e instanceof ShopifyApiError ? e.code : e instanceof Error ? e.name : "error"}`);
    return back("shopify_error");
  }
}
