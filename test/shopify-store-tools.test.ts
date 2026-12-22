// test/shopify-store-tools.test.ts — running a Shopify store from the chat: products from photos, orders, stock, promotions, settings.
import { describe, expect, it } from "vitest";
import { makeTools, type AgentDeps } from "@/src/agent/tools";
import { handleDecision } from "@/src/bot/approvals";
import { encryptSecrets, parseSecretKey } from "@/src/destinations/secrets";
import { shopifyClientFor } from "@/src/destinations/shopify-connect";
import { runPendingSyncs, type SyncDeps } from "@/src/destinations/sync";
import { withDestinationSync } from "@/src/destinations/store-hook";
import { adminAction } from "@/src/server/admin";
import { runTick } from "@/src/tick";
import { FakeShopify } from "./fake-shopify";
import { FakeMessenger, makeDemo } from "./helpers";
import { call } from "./tool-call";

const T0 = new Date("2026-11-20T09:00:00.000Z"); // 11:00 in Sofia
const KEY = parseSecretKey("ab".repeat(32));
const S = { summary_bg: "Промяна", summary_en: "Change" };

async function setup(over: Partial<AgentDeps> = {}) {
  const demo = await makeDemo();
  const shop = new FakeShopify();
  shop.now = T0;
  await demo.store.upsertDestination({ venue_id: demo.venue.id, kind: "shopify", config: { shop: shop.shop, shop_name: shop.name, tz: "Europe/Sofia", country: "BG", daily: "on" }, secrets: encryptSecrets({ ...shop.issueTokens(), access_expires_at: "2027-01-01T00:00:00.000Z" }, KEY) });
  const creds = { clientId: shop.clientId, clientSecret: shop.clientSecret };
  const sync: SyncDeps = { store: demo.store, secretKey: KEY, fetch: shop.fetch, log: () => undefined, shopify: creds };
  const store = withDestinationSync(demo.store, sync, () => T0);
  const messenger = new FakeMessenger();
  const member = { ...(await store.findMember("tg:1001"))!, lang: "en" as const };
  const client = await shopifyClientFor({ store: demo.store, secretKey: KEY, creds, fetch: shop.fetch, now: () => T0 }, demo.venue.id);
  const deps: AgentDeps = { store, venueId: demo.venue.id, chatRef: "tg:1001", member, messenger, now: () => T0, baseUrl: "https://site.example", shopify: client, shopifyClientId: "app-id", ...over };
  const tools = makeTools(deps);
  const apply = (id: unknown) => handleDecision({ store, messenger, now: () => T0 }, "tg:1001", "apply", id as string);
  const undoLast = async () => {
    const u = await call(tools, "undo", { change_set_id: "last" });
    await apply(u.change_set_id);
    return u;
  };
  const retry = () => runPendingSyncs(sync, { now: new Date(T0.getTime() + 3_600_000) });
  return { ...demo, store, sync, shop, messenger, deps, tools, apply, undoLast, retry, shirt: shop.products[0], mug: shop.products[1] };
}

describe("a product from a photo", () => {
  const photoOf = async (s: Awaited<ReturnType<typeof setup>>) => s.store.saveMedia(s.venue.id, new Uint8Array([1, 2, 3]), "image/jpeg");

  it("creates it with photo, category and price, puts it on the Online Store, and undo hides it", async () => {
    const s = await setup();
    const m = await photoOf(s);
    const r = await call(s.tools, "shopify_add_product", { ...S, title: "Fig candle", price: "24", description_html: "<p>Hand-poured.</p>", photo_media_ids: [m.id], category: "scented candle", tags: ["gift"] });
    expect(r.preview).toBe("• Shopify: new product “Fig candle”\n  price: 24.00 EUR\n  description: “Hand-poured.”\n  category: “Home & Garden > Decor > Candles”\n  photos: 1\n  It goes live in the shop right after ✅.");
    expect(s.shop.writes()).toEqual([]);
    await s.apply(r.change_set_id);
    const made = s.shop.products.find((p) => p.title === "Fig candle")!;
    expect(made).toMatchObject({ status: "ACTIVE", images: [m.public_url], category: "gid://shopify/TaxonomyCategory/hg-3-8", tags: ["gift"], publishedTo: ["gid://shopify/Publication/1"] });
    expect(made.variants[0].price).toBe("24.00");
    expect((await s.undoLast()).preview).toContain("hides the product (back to draft)");
    expect(made.status).toBe("DRAFT");
    expect(s.shop.products).toContain(made);
  });
  it("a failed activation is retried on the same product", async () => {
    const s = await setup();
    const m = await photoOf(s);
    const r = await call(s.tools, "shopify_add_product", { ...S, title: "Fig candle", price: "24", photo_media_ids: [m.id] });
    s.shop.failNext({ status: 503, root: "publishablePublish" });
    await s.apply(r.change_set_id);
    expect(s.shop.products.find((p) => p.title === "Fig candle")?.status).toBe("DRAFT");
    await s.retry();
    expect(s.shop.products.filter((p) => p.title === "Fig candle").map((p) => p.status)).toEqual(["ACTIVE"]);
  });
  it("stays a draft without a photo, and refuses a photo that is not the owner's", async () => {
    const s = await setup();
    expect((await call(s.tools, "shopify_add_product", { ...S, title: "X", price: "5", photo_media_ids: ["nope"] })).error).toMatch(/not a photo of this owner/);
    const r = await call(s.tools, "shopify_add_product", { ...S, title: "X", price: "5" });
    expect(r.preview).toContain("(draft)");
    await s.apply(r.change_set_id);
    // It has its place on the Online Store already, so making it active later is enough to show it.
    expect(s.shop.products.find((p) => p.title === "X")).toMatchObject({ status: "DRAFT", publishedTo: ["gid://shopify/Publication/1"] });
  });
  it("offers the original and the cleaned photo", async () => {
    let asked: unknown;
    const visual = { menuPhoto: async (q: unknown) => ((asked = q), { media_id: "clean-1", url: "https://img.example/clean.jpg" }) } as unknown as AgentDeps["visual"];
    const s = await setup({ visual });
    const m = await photoOf(s);
    expect(await call(s.tools, "shopify_clean_photo", { media_id: m.id })).toMatchObject({ cleaned: true, cleaned_media_id: "clean-1" });
    expect(asked).toMatchObject({ mediaId: m.id, style: "white" });
    expect(s.messenger.photos.map((p) => [p.url, p.caption])).toEqual([[m.public_url, "1: original"], ["https://img.example/clean.jpg", "2: cleaned"]]);
  });
});

describe("orders", () => {
  it("lists what is still to ship, oldest first, with links and no customer data", async () => {
    const s = await setup();
    s.shop.addOrder({ name: "#1002", createdAt: "2026-11-19T10:00:00Z" });
    s.shop.addOrder({ name: "#1001", createdAt: "2026-11-18T10:00:00Z", total: "49.0" });
    s.shop.addOrder({ name: "#1000", createdAt: "2026-11-17T10:00:00Z", cancelledAt: "2026-11-17T11:00:00Z" });
    const r = (await call(s.tools, "shopify_list_orders", { show: "to_ship" })) as { orders: { order: string; total: string; link: string }[] };
    expect(r.orders.map((o) => [o.order, o.total])).toEqual([["#1001", "49.00 EUR"], ["#1002", "18.00 EUR"]]);
    expect(r.orders[0].link).toMatch(/^https:\/\/smoke-shop\.myshopify\.com\/admin\/orders\/\d+$/);
  });
  it("marks an order shipped in every location after ✅, with tracking and the customer email, and never undoes it", async () => {
    const s = await setup();
    const o = s.shop.addOrder({ name: "#1042", createdAt: "2026-11-19T10:00:00Z", locations: ["Shop", "Depot"] });
    s.shop.addOrder({ name: "#10420", createdAt: "2026-11-19T10:00:00Z" });
    const r = await call(s.tools, "shopify_ship_order", { ...S, order: "1042", tracking_number: "123", tracking_company: "Econt" });
    expect(r.preview).toContain("order #1042 is shipped");
    expect(r.preview).toContain("Shopify emails the customer at once. This cannot be undone.");
    expect(s.shop.fulfillments).toEqual([]);
    await s.apply(r.change_set_id);
    expect(s.shop.fulfillments).toHaveLength(2);
    expect(s.shop.fulfillments[0]).toMatchObject({ notifyCustomer: true, trackingInfo: { number: "123", company: "Econt" } });
    expect(o.fulfillmentOrders.every((f) => f.remaining === 0)).toBe(true);
    expect((await call(s.tools, "undo", { change_set_id: r.change_set_id })).error).toMatch(/cannot be undone/);
    const admin = await adminAction({ store: s.store, messenger: s.messenger, now: () => T0, baseUrl: "https://site.example" }, s.venue, "undo", r.change_set_id as string);
    expect(admin).toMatchObject({ ok: false });
    expect((await call(s.tools, "shopify_ship_order", { ...S, order: "#1042" })).error).toMatch(/nothing left to ship/);
  });
  it("ships only the location that is left when the second one failed", async () => {
    const s = await setup();
    s.shop.addOrder({ name: "#7", createdAt: "2026-11-19T10:00:00Z", locations: ["Shop", "Depot"] });
    const r = await call(s.tools, "shopify_ship_order", { ...S, order: "7" });
    const push = s.shop.fulfillments.push.bind(s.shop.fulfillments);
    s.shop.fulfillments.push = (...a) => {
      if (s.shop.fulfillments.length === 0) s.shop.failNext({ status: 503, root: "fulfillmentCreate" });
      return push(...a);
    };
    await s.apply(r.change_set_id);
    expect(s.shop.fulfillments).toHaveLength(1);
    await s.retry();
    expect(s.shop.fulfillments).toHaveLength(2);
  });
  it("refuses unknown, held and cancelled orders and staff", async () => {
    const s = await setup();
    s.shop.addOrder({ name: "#5", createdAt: "2026-11-19T10:00:00Z", status: "ON_HOLD" });
    s.shop.addOrder({ name: "#6", createdAt: "2026-11-19T10:00:00Z", cancelledAt: "2026-11-19T11:00:00Z" });
    expect((await call(s.tools, "shopify_ship_order", { ...S, order: "99" })).error).toMatch(/no order "99"/);
    expect((await call(s.tools, "shopify_ship_order", { ...S, order: "5" })).error).toMatch(/on hold/);
    expect((await call(s.tools, "shopify_ship_order", { ...S, order: "6" })).error).toMatch(/cancelled/);
    const staff = makeTools({ ...s.deps, member: { ...s.deps.member, role: "staff" } });
    for (const [t, i] of [["shopify_list_orders", { show: "recent" }], ["shopify_promo", { ...S, title: "a", percent: 5, whole_store: true, ends: "2026-12-01", banner: null }], ["shopify_settings", {}]] as const) expect((await call(staff, t, i)).error).toMatch(/only the owner/);
  });
});

describe("stock", () => {
  it("sells out every option in every location, and undo puts the numbers and rules back", async () => {
    const s = await setup();
    const p = s.shop.addProduct({ title: "Tee", variants: [{ title: "S", price: "9", tracked: true, stock: [{ location: "Shop", quantity: 4 }, { location: "Depot", quantity: 2 }] }, { title: "M", price: "9" }] });
    const r = await call(s.tools, "shopify_set_stock", { ...S, items: [{ product_id: p.id, sold_out: true }] });
    expect(r.preview).toBe("• Shopify: “Tee, S”: sold out (was: 6)\n• Shopify: “Tee, M”: sold out (was: stock not counted)");
    p.variants[0].stock[0].quantity = 3; // a sale in between does not stop "sold out"
    await s.apply(r.change_set_id);
    expect(p.variants.map((v) => [v.tracked, v.stock.map((l) => l.quantity)])).toEqual([[true, [0, 0]], [true, [0]]]);
    await s.undoLast();
    expect(p.variants.map((v) => [v.tracked, v.stock.map((l) => l.quantity)])).toEqual([[true, [4, 2]], [false, [0]]]);
  });
  it("sets a number, and stops when the stock moved since the proposal", async () => {
    const s = await setup();
    const set = (q: number) => call(s.tools, "shopify_set_stock", { ...S, items: [{ product_id: s.mug.id, quantity: q }] });
    await s.apply((await set(5)).change_set_id);
    expect(s.mug.variants[0]).toMatchObject({ tracked: true, stock: [{ quantity: 5 }] });
    const again = await set(8);
    s.mug.variants[0].stock[0].quantity = 4;
    await s.apply(again.change_set_id);
    expect(s.mug.variants[0].stock[0].quantity).toBe(4);
    expect((await call(s.tools, "shopify_set_stock", { ...S, items: [{ product_id: s.shirt.id, quantity: 3 }] })).error).toMatch(/2 options/);
    expect(await call(s.tools, "shopify_low_stock", { at_most: 5 })).toMatchObject({ products: [{ product_title: "Blue mug", quantity: 4 }] });
  });
});

describe("stock in very many places", () => {
  it("is left to the Shopify admin", async () => {
    const s = await setup();
    const p = s.shop.addProduct({ title: "Tee", variants: [{ title: "S", price: "9", tracked: true, stock: Array.from({ length: 51 }, (_, i) => ({ location: `L${i}`, quantity: 1 })) }] });
    expect((await call(s.tools, "shopify_set_stock", { ...S, items: [{ product_id: p.id, sold_out: true }] })).error).toMatch(/more than 50 places/);
  });
});

describe("an approval that does not get through", () => {
  const rename = async (s: Awaited<ReturnType<typeof setup>>) => (await call(s.tools, "shopify_edit_products", { ...S, products: [{ product_id: s.mug.id, title: "Red mug" }] })).change_set_id as string;
  const later = (s: Awaited<ReturnType<typeof setup>>) => runTick({ store: s.deps.store, messenger: s.messenger, now: new Date(T0.getTime() + 3_600_000), sync: s.sync });
  it("tells the owner why when a retry fails for good", async () => {
    const s = await setup();
    const id = await rename(s);
    s.shop.failNext({ status: 503 });
    await s.apply(id);
    s.mug.title = "Green mug"; // changed in the Shopify admin meanwhile
    s.messenger.sent = [];
    await later(s);
    expect(s.messenger.sent.map((m) => m.text)).toEqual([expect.stringMatching(/^⚠️ Промяна\nShopify не е обновен: някой е променил същото/)]);
  });
  it("shows the store's answer after a ✅ in the dashboard", async () => {
    const s = await setup();
    const id = await rename(s);
    s.mug.title = "Green mug";
    await adminAction({ store: s.store, messenger: s.messenger, now: () => T0, baseUrl: "https://site.example" }, s.venue, "apply", id);
    expect(s.messenger.concluded[0].short).toContain("Shopify: грешка: някой е променил същото");
  });
  it("sends nothing to a store disconnected since, and leaves it disconnected", async () => {
    const s = await setup();
    const id = await rename(s);
    s.shop.failNext({ status: 503 });
    await s.apply(id);
    const row = (await s.store.getDestination(s.venue.id, "shopify"))!;
    await s.store.updateDestination(row.id, { status: "disconnected" });
    const calls = s.shop.calls.length;
    await s.retry();
    expect(s.shop.calls).toHaveLength(calls);
    expect((await s.store.getDestination(s.venue.id, "shopify"))?.status).toBe("disconnected");
    expect((await s.store.listSyncs({ changeSetId: id }))[0].status).toBe("failed");
  });
});

describe("promotions", () => {
  const input = { ...S, title: "Weekend sale", percent: 20, ends: "2026-11-22", banner: "20% off mugs until Sunday" };
  it("makes one discount and one banner with the same local times, offers the banner link, and undo ends both", async () => {
    const s = await setup();
    const r = await call(s.tools, "shopify_promo", { ...input, product_ids: [s.mug.id] });
    expect(r.next).toContain("https://smoke-shop.myshopify.com/admin/themes/current/editor?context=apps&template=index&activateAppId=app-id/claudia-banner");
    expect(s.shop.writes()).toEqual([]);
    await s.apply(r.change_set_id);
    expect(s.shop.discounts).toHaveLength(1);
    expect(s.shop.discounts[0]).toMatchObject({ title: "Weekend sale", startsAt: T0.toISOString(), endsAt: "2026-11-22T22:00:00.000Z", input: { customerGets: { value: { percentage: 0.2 }, items: { products: { productsToAdd: [s.mug.id] } } } } });
    expect(s.shop.banners()).toMatchObject([{ text: "20% off mugs until Sunday", path: "/products/blue-mug", starts_at: T0.toISOString(), ends_at: "2026-11-22T22:00:00.000Z" }]);
    expect((await s.undoLast()).preview).toContain("ends the promotion “Weekend sale” and removes the banner");
    expect(s.shop.discounts[0].endsAt).toBe(T0.toISOString());
    expect(s.shop.banners()).toEqual([]);
  });
  it("a retry after a failed banner makes no second discount; a future promotion is deleted by undo", async () => {
    const s = await setup();
    const c = s.shop.addCollection("Candles");
    const r = await call(s.tools, "shopify_promo", { ...input, collection_ids: [c.id], starts: "2026-11-21T10:00" });
    s.shop.failNext({ status: 503, root: "metafieldsSet" });
    await s.apply(r.change_set_id);
    expect([s.shop.discounts.length, s.shop.banners().length]).toEqual([1, 0]);
    await s.retry();
    expect([s.shop.discounts.length, s.shop.banners().length]).toEqual([1, 1]);
    expect(s.shop.discounts[0].startsAt).toBe("2026-11-21T08:00:00.000Z");
    expect(s.shop.banners()[0].path).toBe("/collections/candles");
    await s.undoLast();
    expect(s.shop.discounts).toEqual([]);
  });
  it("finds a discount whose answer was lost instead of making it again", async () => {
    const s = await setup();
    const r = await call(s.tools, "shopify_promo", { ...input, whole_store: true, banner: null });
    s.shop.discounts.push({ id: "gid://shopify/DiscountAutomaticNode/1", title: "Weekend sale", startsAt: T0.toISOString(), endsAt: "2026-11-22T22:00:00.000Z", input: {} });
    await s.apply(r.change_set_id);
    expect(s.shop.discounts).toHaveLength(1);
  });
  it("does that with a clock that has milliseconds, which Shopify drops", async () => {
    const now = new Date(T0.getTime() + 123);
    const s = await setup({ now: () => now });
    const r = await call(s.tools, "shopify_promo", { ...input, whole_store: true });
    expect((await s.store.getChangeSet(r.change_set_id as string)).changes[0].after).toMatchObject({ starts_at: T0.toISOString() });
  });
  it("undo ends a discount whose id was never stored", async () => {
    const s = await setup();
    const r = await call(s.tools, "shopify_promo", { ...input, whole_store: true });
    await s.apply(r.change_set_id);
    const sync = (await s.store.listSyncs({ changeSetId: r.change_set_id as string }))[0];
    await s.store.updateSync(sync.id, { result: null });
    await s.undoLast();
    expect(s.shop.discounts[0].endsAt).toBe(T0.toISOString());
  });
  it("adds the date to a name the store has used before", async () => {
    const s = await setup();
    s.shop.discounts.push({ id: "gid://shopify/DiscountAutomaticNode/1", title: "weekend sale", startsAt: "2026-10-01T00:00:00.000Z", endsAt: "2026-10-02T00:00:00.000Z", input: {} });
    expect((await call(s.tools, "shopify_promo", { ...input, whole_store: true })).preview).toContain("“Weekend sale (2026-11-20)”");
  });
  it("wants exactly one scope and an end after the start", async () => {
    const s = await setup();
    expect((await call(s.tools, "shopify_promo", input)).error).toMatch(/exactly one/);
    expect((await call(s.tools, "shopify_promo", { ...input, whole_store: true, ends: "2026-11-19" })).error).toMatch(/must be after the start/);
  });
});

describe("settings and seasons", () => {
  it("changes Claudia's own messages at once and keeps the connection's other settings", async () => {
    const s = await setup();
    expect(await call(s.tools, "shopify_settings", { brief_hour: 7, order_messages: false })).toMatchObject({ saved: true, brief_hour: 7, order_messages: false, morning_brief: true, time_zone: "Europe/Sofia" });
    expect((await s.store.getDestination(s.venue.id, "shopify"))?.config).toMatchObject({ shop: s.shop.shop, brief_hour: 7, order_pings: false });
  });
  it("lists the next seasons and the best sellers", async () => {
    const s = await setup();
    s.shop.addOrder({ name: "#1", createdAt: "2026-11-10T10:00:00Z", items: [{ title: "Linen shirt", quantity: 3, productId: s.shirt.id }, { title: "Blue mug", quantity: 1, productId: s.mug.id }] });
    const r = (await call(s.tools, "shopify_season_ideas", {})) as { seasons: { name: string; date: string }[]; best_sellers: { title: string }[] };
    expect(r.seasons.slice(0, 4).map((x) => [x.name, x.date])).toEqual([["Black Friday", "2026-11-27"], ["Christmas", "2026-12-25"], ["Valentine's Day", "2027-02-14"], ["8 March", "2027-03-08"]]);
    expect(r.best_sellers.map((b) => b.title)).toEqual(["Linen shirt", "Blue mug"]);
  });
});
