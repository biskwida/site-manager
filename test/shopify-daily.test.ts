// test/shopify-daily.test.ts — the morning brief, season packages and season dates.
import { describe, expect, it } from "vitest";
import { makeTools } from "@/src/agent/tools";
import { handleDecision } from "@/src/bot/approvals";
import { encryptSecrets, parseSecretKey } from "@/src/destinations/secrets";
import { withDestinationSync } from "@/src/destinations/store-hook";
import type { SyncDeps } from "@/src/destinations/sync";
import { runShopifyDaily } from "@/src/shopify/daily";
import { orthodoxEaster, seasonToPropose, upcomingSeasons, westernEaster } from "@/src/shopify/seasons";
import { InMemoryStore } from "@/src/store/memory";
import { runTick } from "@/src/tick";
import { FakeShopify } from "./fake-shopify";
import { FakeMessenger, makeDemo } from "./helpers";
import { call } from "./tool-call";

const KEY = parseSecretKey("ab".repeat(32));
const at = (s: string) => new Date(s);
const MORNING = at("2026-12-22T06:05:00.000Z"); // 08:05 in Sofia

async function setup(config: Record<string, unknown> = {}, tokenEnds = "2027-12-01T00:00:00.000Z") {
  const clock = { now: MORNING };
  const mem = new InMemoryStore();
  const demo = await makeDemo(mem);
  mem.clock = () => clock.now.toISOString();
  await demo.store.setMemberLang(demo.venue.id, "tg:1001", "en");
  const shop = new FakeShopify();
  const connect = (c: Record<string, unknown> = config) => demo.store.upsertDestination({ venue_id: demo.venue.id, kind: "shopify", config: { shop: shop.shop, shop_name: shop.name, tz: "Europe/Sofia", country: "BG", daily: "on", seasons: false, ...c }, secrets: encryptSecrets({ ...shop.issueTokens(), access_expires_at: tokenEnds }, KEY) });
  await connect();
  const messenger = new FakeMessenger();
  const sync: SyncDeps = { store: demo.store, secretKey: KEY, fetch: shop.fetch, log: () => undefined, shopify: { clientId: shop.clientId, clientSecret: shop.clientSecret } };
  const run = (now: Date, allowed?: () => boolean) => {
    clock.now = now;
    shop.now = now;
    return runShopifyDaily({ sync, messenger, allowed }, now);
  };
  return { ...demo, shop, messenger, sync, run, clock };
}

describe("morning brief", () => {
  it("tells yesterday's orders and money, what is to ship and what runs low, once a day from the owner's hour", async () => {
    const s = await setup();
    s.shop.addOrder({ name: "#1", createdAt: "2026-12-20T21:59:00Z", total: "500.00" }); // the day before yesterday in Sofia
    s.shop.addOrder({ name: "#2", createdAt: "2026-12-20T22:01:00Z", total: "40.00" });
    s.shop.addOrder({ name: "#3", createdAt: "2026-12-21T21:00:00Z", total: "18.50" });
    s.shop.addOrder({ name: "#4", createdAt: "2026-12-21T12:00:00Z", total: "99.00", cancelledAt: "2026-12-21T13:00:00Z" });
    s.shop.addOrder({ name: "#5", createdAt: "2026-12-21T12:00:00Z", total: "99.00", test: true });
    s.shop.addOrder({ name: "#6", createdAt: "2026-12-21T22:30:00Z", total: "77.00" }); // today
    s.shop.addProduct({ title: "Tee", variants: [{ title: "S", price: "9", tracked: true, stock: [{ location: "Shop", quantity: 2 }] }, { title: "M", price: "9", tracked: true, stock: [{ location: "Shop", quantity: 9 }] }] });
    expect(await s.run(at("2026-12-22T05:59:00.000Z"))).toEqual({ briefs: [], seasons: [] }); // 07:59
    expect((await s.run(MORNING)).briefs).toEqual([s.venue.id]);
    expect(s.messenger.sent.map((m) => m.chatRef)).toEqual(["tg:1001"]);
    const text = s.messenger.sent[0].text;
    expect(text).toContain("Smoke Shop");
    expect(text).toContain("🛍️ 2 ");
    expect(text).toContain("58.50 EUR");
    expect(text).toContain("📦");
    expect(text).toMatch(/: 4 \(.*#1,/);
    expect(text).toContain("Tee, S (2)");
    expect(text).not.toContain("Tee, M");
    expect((await s.run(at("2026-12-22T07:00:00.000Z"))).briefs).toEqual([]);
    expect((await s.run(at("2026-12-23T06:05:00.000Z"))).briefs).toEqual([s.venue.id]);
  });
  it("leaves out what is already sold out, however much there is of it", async () => {
    const s = await setup();
    const one = (title: string, quantity: number) => s.shop.addProduct({ title, variants: [{ title: "Default Title", price: "9", tracked: true, stock: [{ location: "Shop", quantity }] }] });
    for (let i = 0; i < 120; i++) one(`Gone ${i}`, 0);
    one("Last one", 1);
    await s.run(MORNING);
    expect(s.messenger.sent[0].text).toContain("Running low: Last one (1)");
    expect(s.messenger.sent[0].text).not.toContain("Gone");
  });
  it("goes on with the token another run stored a moment before", async () => {
    const s = await setup({}, "2026-12-01T00:00:00.000Z");
    const real = s.sync.fetch!;
    let raced = false;
    s.sync.fetch = async (url, init) => {
      if (!raced && String(url).endsWith("/oauth/access_token")) {
        raced = true;
        const row = (await s.store.getDestination(s.venue.id, "shopify"))!;
        s.shop.refreshTokens.clear();
        await s.store.upsertDestination({ venue_id: s.venue.id, kind: "shopify", config: row.config, secrets: encryptSecrets({ ...s.shop.issueTokens(), access_expires_at: "2027-12-01T00:00:00.000Z" }, KEY) });
      }
      return real(url, init);
    };
    expect((await s.run(MORNING)).briefs).toEqual([s.venue.id]);
    expect((await s.store.getDestination(s.venue.id, "shopify"))?.status).toBe("connected");
  });
  it("tries again after an outage, and skips the day once the morning is over", async () => {
    const s = await setup();
    s.shop.failNext({ status: 503 });
    expect((await s.run(MORNING)).briefs).toEqual([]);
    expect((await s.run(at("2026-12-22T06:07:00.000Z"))).briefs).toEqual([]);
    expect((await s.run(at("2026-12-22T06:20:00.000Z"))).briefs).toEqual([s.venue.id]);
    expect((await s.run(at("2026-12-23T10:30:00.000Z"))).briefs).toEqual([]); // 12:30
  });
  it("sends nothing when switched off, unpaid or disconnected, but still renews the token of a quiet store", async () => {
    const s = await setup({ brief: false }, "2026-12-01T00:00:00.000Z");
    const old = [...s.shop.refreshTokens][0];
    expect((await s.run(MORNING)).briefs).toEqual([]);
    expect(s.shop.refreshTokens.has(old)).toBe(false);
    const unpaid = await setup();
    await unpaid.run(MORNING, () => false);
    const gone = await setup();
    await gone.store.updateDestination((await gone.store.getDestination(gone.venue.id, "shopify"))!.id, { status: "disconnected" });
    await gone.run(MORNING);
    expect([s, unpaid, gone].flatMap((x) => x.messenger.sent)).toEqual([]);
  });
  it("runs on the global tick only", async () => {
    const s = await setup();
    const base = { store: s.store, messenger: s.messenger, sync: s.sync, now: MORNING };
    expect((await runTick({ ...base, venueId: s.venue.id })).shopify_briefs).toBeUndefined();
    expect((await runTick(base)).shopify_briefs).toEqual([s.venue.id]);
  });
});

describe("season packages", () => {
  const DAY = at("2027-01-26T06:05:00.000Z"); // 19 days before Valentine's
  it("proposes one package from the best sellers, which waits three days, blocks nothing and becomes a promotion on ✅", async () => {
    const s = await setup({ seasons: true, brief: false });
    s.shop.addOrder({ name: "#1", createdAt: "2027-01-10T10:00:00Z", items: [{ title: "Blue mug", quantity: 2, productId: s.shop.products[1].id }] });
    expect((await s.run(DAY)).seasons).toEqual([s.venue.id]);
    const sent = s.messenger.sent[0];
    expect(sent.text).toContain("Blue mug");
    expect(sent.text).toContain("activateAppId=client-id/claudia-banner");
    expect(sent.text).toContain("-15%");
    expect((await s.run(at("2027-01-27T06:05:00.000Z"))).seasons).toEqual([]); // once a season
    // Two days later it is still open, and another change goes through beside it.
    const later = at("2027-01-28T05:00:00.000Z");
    await runTick({ store: s.store, messenger: null, now: later });
    expect((await s.store.getChangeSet(sent.setId!)).status).toBe("proposed");
    const store = withDestinationSync(s.store, s.sync, () => later);
    const tools = makeTools({ store, venueId: s.venue.id, chatRef: "tg:1001", member: (await store.findMember("tg:1001"))!, messenger: s.messenger, now: () => later, baseUrl: "https://x.example", shopify: s.shop.connected() });
    expect((await call(tools, "shopify_edit_products", { summary_bg: "a", summary_en: "a", products: [{ product_id: s.shop.products[0].id, title: "Shirt" }] })).status).toBe("proposed");
    await handleDecision({ store, messenger: s.messenger, now: () => later }, "tg:1001", "apply", sent.setId!);
    expect(s.shop.discounts).toMatchObject([{ startsAt: "2027-02-06T22:00:00.000Z", endsAt: "2027-02-14T22:00:00.000Z" }]);
    expect(s.shop.banners()).toHaveLength(1);
  });
  it("expires after three days", async () => {
    const s = await setup({ seasons: true, brief: false });
    await s.run(DAY);
    await runTick({ store: s.store, messenger: null, now: at("2027-01-29T07:00:00.000Z") });
    expect((await s.store.getChangeSet(s.messenger.sent[0].setId!)).status).toBe("expired");
  });
});

describe("season dates", () => {
  it("knows both Easters and each country's Mother's Day", () => {
    expect([westernEaster(2027), westernEaster(2028), orthodoxEaster(2027), orthodoxEaster(2028)]).toEqual(["2027-03-28", "2028-04-16", "2027-05-02", "2028-04-16"]);
    const mothers = (c: string) => upcomingSeasons("2027-01-01", c).find((x) => x.key === "mothers_day")?.date;
    expect([mothers("US"), mothers("GB"), mothers("BG")]).toEqual(["2027-05-09", "2027-03-07", "2027-03-08"]);
    expect(upcomingSeasons("2027-06-01", "US").find((x) => x.key === "black_friday")?.date).toBe("2027-11-26");
  });
  it("proposes between 21 and 14 days before, once", () => {
    expect(seasonToPropose("2027-01-23", "US", [])).toBeNull();
    expect(seasonToPropose("2027-01-24", "US", [])?.key).toBe("valentines");
    expect(seasonToPropose("2027-01-31", "US", [])?.key).toBe("valentines");
    expect(seasonToPropose("2027-02-01", "US", [])).toBeNull();
    expect(seasonToPropose("2027-01-25", "US", ["valentines-2027"])).toBeNull();
  });
});
