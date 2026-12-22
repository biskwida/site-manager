// test/shopify-connect.test.ts — connecting a store (signature, state, permissions, one store per venue), Shopify's notices, and
// the app's own files (scopes, webhook addresses, the banner block).
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BANNER_KEY, BANNER_NAMESPACE } from "@/src/destinations/shopify-store-ops";
import { SHOPIFY_API_VERSION } from "@/src/destinations/shopify-client";
import { decryptSecrets, parseSecretKey } from "@/src/destinations/secrets";
import { disconnectSocial, SOCIAL_NONCE_COOKIE } from "@/src/server/social-connect";
import { shopifyOverview } from "@/src/server/admin";
import { handleShopifyCallback, handleShopifyStart, missingScopes, SHOPIFY_CALLBACK_PATH, SHOPIFY_SCOPES, shopFromInput, type ShopifyConnectServerDeps } from "@/src/server/shopify-connect";
import { announceShopifyConnected, handleShopifyWebhook, PINGS_PER_HOUR } from "@/src/shopify/webhooks";
import { FakeShopify } from "./fake-shopify";
import { FakeMessenger, makeDemo } from "./helpers";

const T0 = new Date("2026-12-22T09:00:00.000Z");
const BASE = "https://site.example";
const KEY = parseSecretKey("cd".repeat(32));

beforeEach(() => void vi.spyOn(console, "error").mockImplementation(() => {}));
afterEach(() => void vi.restoreAllMocks());

async function setup() {
  const demo = await makeDemo();
  const shop = new FakeShopify();
  const messenger = new FakeMessenger();
  const adminKey = await demo.store.getAdminToken(demo.venue.id);
  const d: ShopifyConnectServerDeps = {
    store: demo.store, secretKey: KEY, fetch: shop.fetch, now: () => T0,
    config: { publicBaseUrl: BASE, appHost: "getclaudia.app", metaLoginConfigId: null, metaAppId: null, metaAppSecret: null, instagramAppId: null, instagramAppSecret: null, googleClientId: null, googleClientSecret: null, shopifyClientId: shop.clientId, shopifyClientSecret: shop.clientSecret },
    onConnected: (venue, info) => announceShopifyConnected({ store: demo.store, messenger, now: () => T0 }, venue, info),
  };
  const start = async (typed: string = shop.shop, venue = demo.venue, key = adminKey) => {
    const res = await handleShopifyStart(new Request(`${BASE}/api/admin/${venue.slug}/social/shopify/start?shop=${encodeURIComponent(typed)}`), d, venue, key);
    const loc = new URL(res.headers.get("location")!);
    const nonce = (res.headers.get("set-cookie") ?? "").match(new RegExp(`${SOCIAL_NONCE_COOKIE}=([^;]*)`))?.[1] ?? "";
    return { loc, state: loc.searchParams.get("state") ?? "", cookie: `${SOCIAL_NONCE_COOKIE}=${nonce}` };
  };
  const callback = (q: Record<string, string>, cookie: string, o: { hmac?: string } = {}) => {
    const p = new URLSearchParams({ shop: shop.shop, timestamp: "1", host: "aG9zdA==", ...q });
    p.set("hmac", o.hmac ?? createHmac("sha256", shop.clientSecret).update([...p].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join("&")).digest("hex"));
    return handleShopifyCallback(new Request(`${BASE}${SHOPIFY_CALLBACK_PATH}?${p}`, { headers: { cookie } }), d);
  };
  const connect = async () => {
    const s = await start();
    return callback({ code: shop.issueCode(), state: s.state }, s.cookie);
  };
  const hook = async (topic: string, body: unknown, o: { sign?: string; triggered?: string } = {}) => {
    const raw = JSON.stringify(body);
    const jobs: (() => Promise<void>)[] = [];
    const headers = { "x-shopify-topic": topic, "x-shopify-shop-domain": shop.shop, "x-shopify-hmac-sha256": createHmac("sha256", o.sign ?? shop.clientSecret).update(raw).digest("base64"), "x-shopify-triggered-at": o.triggered ?? "2026-12-22T10:00:00Z" };
    const res = await handleShopifyWebhook(new Request(`${BASE}/api/shopify/webhooks`, { method: "POST", body: raw, headers }), { store: demo.store, messenger, clientSecret: shop.clientSecret, secretKey: KEY, now: () => T0, defer: (fn) => void jobs.push(fn), sleep: async () => undefined });
    for (const j of jobs) await j();
    return res.status;
  };
  const row = () => demo.store.getDestination(demo.venue.id, "shopify");
  return { ...demo, shop, messenger, d, start, callback, connect, hook, row };
}
const resultOf = (r: Response) => new URL(r.headers.get("location") ?? "about:blank").searchParams.get("social_result");

describe("connecting a store", () => {
  it("reads every way an owner writes the address", () => {
    for (const s of ["my-shop", "My-Shop.myshopify.com", "https://my-shop.myshopify.com/admin", "https://admin.shopify.com/store/my-shop/products?x=1"]) expect(shopFromInput(s)).toBe("my-shop.myshopify.com");
    for (const s of ["", "myshop.bg", "a b", "evil.com/my-shop.myshopify.com"]) expect(shopFromInput(s)).toBeNull();
  });
  it("sends the owner to the store's permission screen, stores the connection encrypted and writes the first message", async () => {
    const s = await setup();
    const { loc } = await s.start();
    expect(loc.origin + loc.pathname).toBe("https://smoke-shop.myshopify.com/admin/oauth/authorize");
    expect(Object.fromEntries(loc.searchParams)).toMatchObject({ client_id: s.shop.clientId, redirect_uri: `${BASE}${SHOPIFY_CALLBACK_PATH}`, scope: SHOPIFY_SCOPES.join(",") });
    const res = await s.connect();
    expect(resultOf(res)).toBe("shopify_connected");
    const row = (await s.row())!;
    expect(row).toMatchObject({ status: "connected", config: { shop: s.shop.shop, shop_name: "Smoke Shop", currency: "EUR", tz: "Europe/Sofia", country: "BG", daily: "on", brief: true, brief_hour: 8 } });
    expect(decryptSecrets(row.secrets, KEY)).toMatchObject({ access_token: expect.stringMatching(/^shpat_/), refresh_token: expect.stringMatching(/^shprt_/) });
    expect(JSON.stringify(await shopifyOverview(s.store, s.venue.id, true))).not.toMatch(/shpat_|secrets/);
    expect(s.messenger.sent.map((m) => m.chatRef)).toEqual(["tg:1001"]);
    expect(await disconnectSocial(s.store, s.venue.id, "shopify")).toBe(true);
    expect(await s.row()).toBeNull();
  });
  it("refuses a wrong signature, another browser, another store than the one typed, and a used code", async () => {
    const s = await setup();
    const a = await s.start();
    expect((await s.callback({ code: s.shop.issueCode(), state: a.state }, a.cookie, { hmac: "0".repeat(64) })).status).toBe(400);
    expect((await s.callback({ code: s.shop.issueCode(), state: a.state }, `${SOCIAL_NONCE_COOKIE}=other`)).status).toBe(400);
    expect((await s.callback({ code: "x", state: "forged.state" }, a.cookie)).status).toBe(400);
    expect(resultOf(await s.callback({ code: s.shop.issueCode(), state: a.state, shop: "other-shop.myshopify.com" }, a.cookie))).toBe("shopify_error");
    expect(resultOf(await s.callback({ code: "spent", state: a.state }, a.cookie))).toBe("shopify_error");
    expect((await s.start("myshop.bg")).loc.searchParams.get("social_result")).toBe("shopify_address");
    expect(await s.row()).toBeNull();
  });
  it("refuses missing permissions and a store another business has", async () => {
    const s = await setup();
    s.shop.scope = "write_products";
    expect(resultOf(await s.connect())).toBe("shopify_scope");
    s.shop.scope = SHOPIFY_SCOPES.join(",");
    expect(await s.row()).toBeNull();
    const other = await s.store.createVenue({ ...s.venue, id: undefined, slug: "other-venue" } as never);
    await s.store.upsertDestination({ venue_id: other.id, kind: "shopify", config: { shop: s.shop.shop }, secrets: "x" });
    expect(resultOf(await s.connect())).toBe("shopify_taken");
    expect(missingScopes(["write_products"])).not.toContain("read_products");
  });
  it("a reconnect keeps the owner's settings", async () => {
    const s = await setup();
    await s.connect();
    const row = (await s.row())!;
    await s.store.updateDestination(row.id, { config: { ...row.config, brief_hour: 6, seasons_sent: ["easter-2026"] } });
    await s.connect();
    expect((await s.row())?.config).toMatchObject({ brief_hour: 6, seasons_sent: ["easter-2026"] });
  });
});

describe("Shopify's notices", () => {
  const order = (n: number) => ({ id: n, admin_graphql_api_id: `gid://shopify/Order/${n}`, name: `#${n}`, total_price: "58.00", currency: "EUR", email: "jane@example.com", customer: { first_name: "Jane" }, line_items: [{ quantity: 1 }, { quantity: 1 }] });
  it("tells the owner about a new order once, with no customer details", async () => {
    const s = await setup();
    await s.connect();
    s.messenger.sent = [];
    expect(await s.hook("orders/create", order(1042), { sign: "wrong" })).toBe(401);
    expect(await s.hook("orders/create", order(1042))).toBe(200);
    expect(await s.hook("orders/create", order(1042))).toBe(200);
    expect(s.messenger.sent.map((m) => m.text)).toEqual(["🛍️ Нова поръчка #1042: 2 артикула, 58.00 EUR\nhttps://smoke-shop.myshopify.com/admin/orders/1042"]);
  });
  it("tries a message that did not go out again", async () => {
    const s = await setup();
    await s.connect();
    const send = s.messenger.send.bind(s.messenger);
    let tries = 0;
    s.messenger.send = async (...a: Parameters<typeof send>) => (++tries < 3 ? (null as never) : send(...a));
    s.messenger.sent = [];
    await s.hook("orders/create", order(7));
    expect([tries, s.messenger.sent.length]).toEqual([3, 1]);
  });
  it("sends one line instead of a flood, and nothing when switched off", async () => {
    const s = await setup();
    await s.connect();
    s.messenger.sent = [];
    for (let i = 1; i <= PINGS_PER_HOUR + 5; i++) await s.hook("orders/create", order(i));
    expect(s.messenger.sent).toHaveLength(PINGS_PER_HOUR + 1);
    const row = (await s.row())!;
    await s.store.updateDestination(row.id, { config: { ...row.config, order_pings: false } });
    s.messenger.sent = [];
    await s.hook("orders/create", order(99));
    expect(s.messenger.sent).toEqual([]);
  });
  it("forgets the tokens when the app is removed and everything 48 hours later, unless the store came back", async () => {
    const s = await setup();
    await s.connect();
    await s.hook("app/uninstalled", {}, { triggered: "2026-12-22T08:00:00Z" }); // about an earlier install
    expect((await s.row())?.status).toBe("connected");
    await s.hook("shop/redact", {});
    expect(await s.row()).not.toBeNull();
    await s.hook("app/uninstalled", {});
    const row = (await s.row())!;
    expect([row.status, decryptSecrets(row.secrets, KEY)]).toEqual(["disconnected", {}]);
    expect(await s.hook("customers/redact", {})).toBe(200);
    expect(await s.hook("customers/data_request", {})).toBe(200);
    await s.hook("shop/redact", {});
    expect(await s.row()).toBeNull();
    // Without the notice the tokens just stop working: that row goes too, but not one from a new install.
    await s.connect();
    await s.store.updateDestination((await s.row())!.id, { status: "error" });
    await s.hook("shop/redact", {});
    expect(await s.row()).not.toBeNull();
    await s.hook("shop/redact", {}, { triggered: "2026-12-25T10:00:00Z" });
    expect(await s.row()).toBeNull();
  });
});

describe("the app's files for Shopify", () => {
  const toml = readFileSync("shopify/shopify.app.toml", "utf8");
  const block = readFileSync("shopify/extensions/claudia-banner/blocks/claudia-banner.liquid", "utf8");
  it("ask for the same permissions, version and addresses as the code", () => {
    expect(/scopes = "([^"]*)"/.exec(toml)?.[1]).toBe(SHOPIFY_SCOPES.join(","));
    expect(toml).toContain(`api_version = "${SHOPIFY_API_VERSION}"`);
    expect(toml).toContain(`https://getclaudia.app${SHOPIFY_CALLBACK_PATH}`);
    for (const t of ["orders/create", "app/uninstalled", "customers/data_request", "customers/redact", "shop/redact"]) expect(toml).toContain(`"${t}"`);
  });
  it("the banner block reads what the promotion writes and has a valid schema", () => {
    expect(block).toContain(`app.metafields.${BANNER_NAMESPACE}.${BANNER_KEY}.value`);
    const schema = JSON.parse(/\{% schema %\}([\s\S]*)\{% endschema %\}/.exec(block)![1]) as { name: string; target: string };
    expect(schema.name.length).toBeLessThanOrEqual(25);
    expect(schema.target).toBe("body");
  });
});
