// test/agent-connect-shopify.test.ts
// connect_shopify: the owner asks in the chat to connect a Shopify store and gets the one-tap link, sent by the tool itself.
import { describe, expect, it } from "vitest";
import { shopifyConnectUrl } from "@/src/agent/connect-tools";
import { SYSTEM_PROMPT } from "@/src/agent/prompt";
import { makeTools, type AgentDeps } from "@/src/agent/tools";
import { parseSecretKey } from "@/src/destinations/secrets";
import { adminGate, socialAuthOf } from "@/src/server/admin-auth";
import { handleShopifyStart, type ShopifyConnectServerDeps } from "@/src/server/shopify-connect";
import { FakeMessenger, makeDemo } from "./helpers";
import { call } from "./tool-call";

const BASE = "https://getclaudia.app";

async function setup(over: Partial<AgentDeps> = {}, chat = "fb:9001") {
  const demo = await makeDemo();
  await demo.store.upsertMember({ venue_id: demo.venue.id, chat_ref: "fb:9001", role: "owner", lang: "en" });
  const messenger = new FakeMessenger();
  const deps: AgentDeps = { store: demo.store, venueId: demo.venue.id, chatRef: chat, member: (await demo.store.findMember(chat))!, messenger, now: () => new Date("2026-12-22T09:00:00.000Z"), baseUrl: BASE, shopifyConnect: true, ...over };
  return { ...demo, messenger, tools: makeTools(deps), texts: () => messenger.sent.map((m) => [m.chatRef, m.text]), token: await demo.store.getAdminToken(demo.venue.id) };
}

describe("connect_shopify", () => {
  it("is there only when this deployment can connect a store, also before one is connected", async () => {
    expect((await setup()).tools.map((t) => t.name)).toContain("connect_shopify");
    for (const shopifyConnect of [undefined, false]) expect((await setup({ shopifyConnect })).tools.map((t) => t.name)).not.toContain("connect_shopify");
    expect(SYSTEM_PROMPT).toContain("when connect_shopify exists");
  });
  it("sends the one-tap link to the owner's Messenger chat; the key never goes back through the model", async () => {
    const s = await setup();
    const r = await call(s.tools, "connect_shopify", { store: "https://admin.shopify.com/store/My-Shop/products" });
    const url = `${BASE}/api/admin/agala/social/shopify/start?shop=my-shop.myshopify.com&key=${s.token}`;
    expect(shopifyConnectUrl(BASE, "agala", s.token, "my-shop.myshopify.com")).toBe(url);
    expect(s.texts()).toEqual([["fb:9001", expect.stringContaining(`Connect your store my-shop.myshopify.com in one tap:\n${url}\n`)]]);
    expect(r).toMatchObject({ sent: "link", store: "my-shop.myshopify.com", connected_store: null });
    expect(JSON.stringify(r)).not.toContain(s.token);
    // Tapped in a browser that has never seen Claudia, the link opens the store's own permission screen.
    const req = new Request(url);
    const gate = await adminGate(req, "agala", { store: s.store });
    if ("response" in gate) throw new Error("the key was refused");
    const config = { publicBaseUrl: BASE, appHost: "getclaudia.app", shopifyClientId: "id", shopifyClientSecret: "secret" } as ShopifyConnectServerDeps["config"];
    const res = await handleShopifyStart(req, { store: s.store, config, secretKey: parseSecretKey("ab".repeat(32)), fetch, now: () => new Date() }, gate.access.venue, socialAuthOf(gate.access));
    expect(res.headers.get("location")).toMatch(/^https:\/\/my-shop\.myshopify\.com\/admin\/oauth\/authorize\?client_id=id&/);
  });
  it("writes Bulgarian to a Bulgarian owner on Telegram", async () => {
    const s = await setup({}, "tg:1001");
    await call(s.tools, "connect_shopify", { store: "my-shop" });
    expect(s.texts()).toEqual([["tg:1001", expect.stringContaining("Свържете магазина my-shop.myshopify.com с едно докосване:")]]);
  });
  it("asks for the address when there is none or it is the shop's own domain", async () => {
    const s = await setup();
    for (const input of [{}, { store: "myshop.bg" }]) expect(String((await call(s.tools, "connect_shopify", input)).error)).toContain("Settings → Domains");
    expect(s.texts()).toEqual([]);
  });
  it("renews the connected store without asking, and warns when another one would replace it", async () => {
    const s = await setup();
    await s.store.upsertDestination({ venue_id: s.venue.id, kind: "shopify", config: { shop: "my-shop.myshopify.com" }, secrets: "x" });
    expect(await call(s.tools, "connect_shopify", {})).toMatchObject({ sent: "link", store: "my-shop.myshopify.com" });
    expect(String((await call(s.tools, "connect_shopify", { store: "other" })).warning)).toContain("my-shop.myshopify.com");
  });
  it("sends nothing for staff, and the dashboard without the key for a venue with an owner account", async () => {
    const staff = await setup({}, "tg:1002");
    expect(String((await call(staff.tools, "connect_shopify", { store: "my-shop" })).error)).toContain("only the owner's decision");
    expect(staff.texts()).toEqual([]);
    const s = await setup();
    s.store.hasOwnerAccount = async () => true;
    expect(await call(s.tools, "connect_shopify", { store: "my-shop" })).toMatchObject({ sent: "dashboard" });
    expect(s.texts()[0][1]).toContain(`${BASE}/dashboard/agala#shopify`);
    expect(s.texts()[0][1]).not.toContain(s.token);
  });
});
