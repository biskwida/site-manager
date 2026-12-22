// test/connect-link.test.ts — the links sent into chats to connect an account: what they open, when they stop, and that they never lead to the dashboard.
import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { CONNECT_LINK_MS, makeConnectLink, readConnectTicket, type ConnectKind } from "@/src/connect-link";
import { parseSecretKey } from "@/src/destinations/secrets";
import { handleConnectLink } from "@/src/server/connect-link";
import { handleShopifyCallback, SHOPIFY_CALLBACK_PATH, type ShopifyConnectServerDeps } from "@/src/server/shopify-connect";
import { handleFacebookCallback, handleInstagramPublishCallback, SOCIAL_NONCE_COOKIE } from "@/src/server/social-connect";
import { FakeShopify } from "./fake-shopify";
import { makeDemo } from "./helpers";

const T0 = Date.parse("2026-12-22T09:00:00.000Z");
const BASE = "https://getclaudia.app";
const KEY = parseSecretKey("ab".repeat(32));

async function setup() {
  const demo = await makeDemo();
  const shop = new FakeShopify();
  const clock = { t: T0 };
  const now = () => new Date(clock.t);
  const d: ShopifyConnectServerDeps = {
    store: demo.store, secretKey: KEY, fetch: shop.fetch, now,
    config: { publicBaseUrl: BASE, appHost: "getclaudia.app", metaLoginConfigId: null, metaAppId: "fb", metaAppSecret: "fbs", instagramAppId: "ig", instagramAppSecret: "igs", googleClientId: null, googleClientSecret: null, shopifyClientId: shop.clientId, shopifyClientSecret: shop.clientSecret },
  };
  const link = (kind: ConnectKind) => makeConnectLink(BASE, KEY, now)({ venueId: demo.venue.id, kind, ...(kind === "shopify" ? { shop: shop.shop } : {}) });
  const open = async (url: string) => {
    const res = await handleConnectLink(new Request(url), d);
    const loc = res.headers.get("location");
    const nonce = (res.headers.get("set-cookie") ?? "").match(new RegExp(`${SOCIAL_NONCE_COOKIE}=([^;]*)`))?.[1] ?? "";
    return { res, loc: loc ? new URL(loc) : null, cookie: `${SOCIAL_NONCE_COOKIE}=${nonce}` };
  };
  const shopBack = (state: string, cookie: string) => {
    const p = new URLSearchParams({ shop: shop.shop, timestamp: "1", code: shop.issueCode(), state });
    p.set("hmac", createHmac("sha256", shop.clientSecret).update([...p].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join("&")).digest("hex"));
    return handleShopifyCallback(new Request(`${BASE}${SHOPIFY_CALLBACK_PATH}?${p}`, { headers: { cookie } }), d);
  };
  return { ...demo, shop, clock, d, link, open, shopBack, token: await demo.store.getAdminToken(demo.venue.id) };
}

describe("a connect link from a chat", () => {
  it("opens each network's own sign-in without a dashboard key or a session", async () => {
    const s = await setup();
    const hosts: Record<ConnectKind, string> = { instagram: "www.instagram.com", facebook: "www.facebook.com", shopify: s.shop.shop };
    for (const kind of ["instagram", "facebook", "shopify"] as const) {
      const url = s.link(kind);
      expect(url).not.toContain(s.token);
      const r = await s.open(url);
      expect([r.res.status, r.loc?.hostname]).toEqual([302, hosts[kind]]);
    }
  });
  it("connects the store, ends on a page with no way into the dashboard, and is spent after that", async () => {
    const s = await setup();
    const url = s.link("shopify");
    s.clock.t += 60_000;
    const r = await s.open(url);
    const late = await s.open(url); // someone else opened it too, before the owner finished
    const done = await s.shopBack(r.loc!.searchParams.get("state")!, r.cookie);
    expect([done.status, done.headers.get("location")]).toEqual([200, null]);
    const page = await done.text();
    expect(page).toContain("Connected. You can go back to your chat");
    expect(page).not.toMatch(new RegExp(`${s.token}|/admin/|/dashboard/`));
    expect((await s.store.getDestination(s.venue.id, "shopify"))?.status).toBe("connected");
    expect((await s.open(url)).res.status).toBe(410);
    expect((await s.shopBack(late.loc!.searchParams.get("state")!, late.cookie)).status).toBe(400);
    s.clock.t += 60_000;
    expect((await s.open(s.link("shopify"))).res.status).toBe(302); // a new one renews the connection
  });
  it("refuses another browser, and says in words why a network did not connect", async () => {
    const s = await setup();
    const r = await s.open(s.link("shopify"));
    expect((await s.shopBack(r.loc!.searchParams.get("state")!, "")).status).toBe(400);
    s.shop.scope = "read_products";
    expect(await (await s.shopBack(r.loc!.searchParams.get("state")!, r.cookie)).text()).toContain("Not all permissions were approved");
    for (const [kind, handle] of [["instagram", handleInstagramPublishCallback], ["facebook", handleFacebookCallback]] as const) {
      const x = await s.open(s.link(kind));
      const res = await handle(new Request(`${BASE}/cb?state=${encodeURIComponent(x.loc!.searchParams.get("state")!)}`, { headers: { cookie: x.cookie } }), s.d);
      expect([res.status, res.headers.get("location")]).toEqual([200, null]);
      expect(await res.text()).toContain("ask Claudia for a new one");
    }
  });
  it("expires after an hour and cannot be changed", async () => {
    const s = await setup();
    const url = s.link("instagram");
    const t = new URL(url).searchParams.get("t")!;
    const [body, sig] = t.split(".");
    const other = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body, "base64url").toString()), expires: T0 * 2 })).toString("base64url");
    for (const bad of [null, "", "x", "x.y", body, `${other}.${sig}`, `${t}.z`]) expect(readConnectTicket(bad, KEY, new Date(T0))).toBeNull();
    expect(readConnectTicket(t, parseSecretKey("cd".repeat(32)), new Date(T0))).toBeNull();
    s.clock.t = T0 + CONNECT_LINK_MS;
    const r = await s.open(url);
    expect(r.res.status).toBe(410);
    expect(await r.res.text()).toContain("ask for a new one");
  });
});
