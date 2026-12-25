// test/connect-website.test.ts
// "Send me your link": platform detection, the one-tap WordPress approve (no plugin) end to end against a fake core
// WordPress, and the embed answer for other platforms.
import { describe, expect, it } from "vitest";
import { makeTools, type AgentDeps } from "@/src/agent/tools";
import type { WebsiteConnector } from "@/src/agent/site-connect-tools";
import { handleDecision } from "@/src/bot/approvals";
import { wordPressClientFor } from "@/src/destinations/connect";
import { decryptSecrets, parseSecretKey } from "@/src/destinations/secrets";
import { inspectWebsite, platformOf } from "@/src/destinations/site-inspect";
import { withDestinationSync } from "@/src/destinations/store-hook";
import { signWpApproveState, verifyWpApproveState, wpApproveLink, WP_APPROVE_TTL_MS } from "@/src/destinations/wp-approve";
import { elementorTexts, parseElementor, replaceInElementor } from "@/src/destinations/elementor";
import { WpCoreClient, detectBuilder, mediaSlug } from "@/src/destinations/wp-core-client";
import { handleWpApproved } from "@/src/server/wp-approved";
import { FakeWpCore } from "./fake-wp-core";
import { FakeMessenger, makeDemo } from "./helpers";
import { call } from "./tool-call";

const T0 = new Date("2026-10-09T09:00:00.000Z");
const KEY = parseSecretKey("cd".repeat(32));
const resolve = async () => ["93.184.216.34"];

function connector(wp: { fetch: typeof fetch }, store: AgentDeps["store"]): WebsiteConnector {
  return {
    inspect: (url) => inspectWebsite({ store, secretKey: KEY, fetch: wp.fetch, resolve }, url),
    approveLink: (state, authorizeUrl) => wpApproveLink({ authorizeUrl, baseUrl: "https://getclaudia.app", state: signWpApproveState({ ...state, e: T0.getTime() + WP_APPROVE_TTL_MS }, KEY) }),
  };
}

async function setup(fetchImpl?: typeof fetch) {
  const demo = await makeDemo();
  const wp = new FakeWpCore();
  const f = fetchImpl ?? wp.fetch;
  const store = withDestinationSync(demo.store, { store: demo.store, secretKey: KEY, fetch: f, log: () => undefined }, () => T0);
  const messenger = new FakeMessenger();
  const member = (await store.findMember("tg:1001"))!;
  const deps: AgentDeps = { store, venueId: demo.venue.id, chatRef: "tg:1001", member, messenger, now: () => T0, baseUrl: "https://getclaudia.app", websites: connector({ fetch: f }, store) };
  return { ...demo, store, wp, messenger, deps, tools: makeTools(deps) };
}

describe("platformOf", () => {
  const h = (o: Record<string, string> = {}) => new Headers(o);
  it("recognises the common builders from the home page", () => {
    expect(platformOf('<link href="/wp-content/themes/a.css">', h())).toBe("wordpress");
    expect(platformOf("<img src=https://static.wixstatic.com/x.png>", h())).toBe("wix");
    expect(platformOf("", h({ "x-wix-request-id": "1" }))).toBe("wix");
    expect(platformOf('<script src="https://static1.squarespace.com/x.js">', h())).toBe("squarespace");
    expect(platformOf('<script src="//cdn.shopify.com/s.js">', h())).toBe("shopify");
    expect(platformOf('<html data-wf-site="abc">', h())).toBe("webflow");
    expect(platformOf("<p>hello</p>", h())).toBe("other");
  });
  it("tells which pages core WordPress can edit", () => {
    expect(detectBuilder("<!-- wp:paragraph --><p>x</p>", "<p>x</p>")).toBe("gutenberg");
    expect(detectBuilder("<p>x</p>", "<p>x</p>")).toBe("classic");
    expect(detectBuilder("", '<div class="elementor elementor-5">')).toBe("elementor");
    expect(detectBuilder("[et_pb_section]", "")).toBe("divi");
    expect(mediaSlug("Abc_123")).toBe("claudia-abc-123");
  });
});

describe("connect_website → WordPress one-tap approve", () => {
  it("sends WordPress's own approve link; the approval connects the site with no plugin and Claudia edits a page after ✅", async () => {
    const { tools, store, wp, venue, messenger } = await setup();
    const r = await call(tools, "connect_website", { url: "cafe.example" });
    expect(r).toMatchObject({ ok: true, platform: "wordpress", url: "https://cafe.example" });
    // The tool sends the link itself, whole; the model gets no link to retype (it once sent "{approve_link}").
    expect(r).toMatchObject({ sent: "approve_link" });
    expect(JSON.stringify(r)).not.toContain("authorize-application");
    const link = new URL(messenger.sent.at(-1)!.text.match(/https:\S+authorize-application\S+/)![0]);
    expect(link.origin + link.pathname).toBe("https://cafe.example/wp-admin/authorize-application.php");
    expect(link.searchParams.get("app_name")).toBe("Claudia");
    const success = new URL(link.searchParams.get("success_url")!);
    expect(success.origin + success.pathname).toBe("https://getclaudia.app/api/wp/approved");
    expect(link.searchParams.get("reject_url")).toBe(`${success.toString()}&rejected=1`);
    const state = verifyWpApproveState(success.searchParams.get("state"), KEY, T0);
    expect(state).toMatchObject({ v: venue.id, c: "tg:1001", s: "https://cafe.example", r: "https://cafe.example/wp-json/" });

    // WordPress sends the owner back with the new Application Password.
    const back = new URL(success);
    back.searchParams.set("site_url", "https://cafe.example");
    back.searchParams.set("user_login", wp.user);
    back.searchParams.set("password", wp.password);
    const chat = new FakeMessenger();
    const page = await handleWpApproved(new Request(back), { store, secretKey: KEY, messenger: chat, fetch: wp.fetch, now: () => T0 });
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain("Smoke Café");
    expect(html).not.toContain(wp.password);
    expect(chat.sent.at(-1)?.text).toMatch(/^✅ Свързах сайта „Smoke Café“ \(https:\/\/cafe\.example\)/);
    const row = (await store.getDestination(venue.id, "wordpress"))!;
    expect(row.config).toMatchObject({ mode: "app_password", api_root: "https://cafe.example/wp-json/", connected_user: "maria" });
    expect(decryptSecrets(row.secrets, KEY)).toEqual({ user: "maria", app_password: wp.password });
    expect(JSON.stringify(row.config)).not.toContain(wp.password);

    // From now on the wp_* tools run on core WordPress.
    const client = (await wordPressClientFor({ store, secretKey: KEY, fetch: wp.fetch }, venue.id))!.client;
    expect(client).toBeInstanceOf(WpCoreClient);
    const member = (await store.findMember("tg:1001"))!;
    const wpTools = makeTools({ store, venueId: venue.id, chatRef: "tg:1001", member, messenger, now: () => T0, baseUrl: "https://getclaudia.app", wordpress: client });
    const site = await call(wpTools, "wp_list_site", {});
    expect(site).toMatchObject({ site_name: "Smoke Café", woocommerce: false, claudia_plugin_installed: false });
    // No plugin on this site: Claudia must not promise that prices and hours show there by themselves.
    expect(String(site.note)).toContain("do NOT appear");
    expect(String(site.note)).toContain(`data-venue="${venue.slug}"`);
    expect((site.pages as { id: number; builder: string; is_front_page: boolean }[]).map((p) => [p.id, p.builder, p.is_front_page])).toEqual([[2, "gutenberg", true], [5, "elementor", false]]);
    const edit = await call(wpTools, "wp_edit_page", { summary_bg: "Нов текст", summary_en: "New text", page_id: 2, replacements: [{ find: "banitsa every morning", replace: "banitsa and kozunak every morning" }] });
    expect(edit).toMatchObject({ status: "proposed", preview_url: null });
    expect(wp.pages.get(2)!.content).not.toContain("kozunak");
    const decision = await handleDecision({ store, messenger, now: () => T0 }, "tg:1001", "apply", String(edit.change_set_id));
    expect(decision.edit?.full).toContain("WordPress: обновено ✅");
    expect(wp.pages.get(2)!.content).toBe("<!-- wp:paragraph --><p>We bake banitsa and kozunak every morning.</p><!-- /wp:paragraph -->");
    // A shop price is proposed in the shop's own currency.
    wp.currency = "USD";
    const price = await call(wpTools, "wp_edit_product", { summary_bg: "x", summary_en: "x", product_id: 18, patch: { regular_price: "14.50" } });
    expect(String(price.preview)).toContain("12.00 USD");
    expect(String(price.shop_currency)).toMatch(/^USD/);
    await handleDecision({ store, messenger, now: () => T0 }, "tg:1001", "cancel", String(price.change_set_id));
    wp.currency = null;
    // An Elementor page whose data the site hides: the owner hears about the plugin.
    const el = await call(wpTools, "wp_edit_page", { summary_bg: "x", summary_en: "x", page_id: 5, replacements: [{ find: "jazz", replace: "blues" }] });
    expect(el.error).toMatch(/Elementor/);
    expect(el.error).toContain("https://getclaudia.app/wp/site-manager.zip");

    // An Elementor page whose data the site shows: text replaced after ✅, Elementor's cache cleared, undo restores it.
    const data = JSON.stringify([{ id: "a1", elType: "container", settings: { content_position: "center" }, elements: [{ id: "b2", elType: "widget", widgetType: "icon-list", settings: { align: "center", icon_list: [{ _id: "c3", text: "Live jazz" }] }, elements: [] }] }]);
    wp.pages.get(5)!.elementor = data;
    expect(await call(wpTools, "wp_read_page", { page_id: 5 })).toMatchObject({ builder: "elementor", editable: true, texts: ["Live jazz"] });
    expect((await call(wpTools, "wp_edit_page", { summary_bg: "x", summary_en: "x", page_id: 5, content: "<p>x</p>" })).error).toMatch(/replacements/);
    const ok = await call(wpTools, "wp_edit_page", { summary_bg: "x", summary_en: "x", page_id: 5, replacements: [{ find: "jazz", replace: "\"blues\"" }] });
    expect(ok).toMatchObject({ status: "proposed" });
    expect(wp.pages.get(5)!.elementor).toBe(data);
    const applied = await handleDecision({ store, messenger, now: () => T0 }, "tg:1001", "apply", String(ok.change_set_id));
    expect(applied.edit?.full).toContain("WordPress: обновено ✅");
    expect(JSON.parse(wp.pages.get(5)!.elementor!)[0].elements[0].settings.icon_list[0].text).toBe('Live "blues"');
    expect(wp.cacheClears).toBe(1);
    await client.applyPage(5, { title: "Events", content: "", elementor_data: data });
    expect(wp.pages.get(5)!.elementor).toBe(data);
  });

  it("refuses a link that expired, was declined, came back for another site, or for a user who may not edit pages", async () => {
    const { store, wp, venue } = await setup();
    const make = (over: Record<string, string>, e = T0.getTime() + 1000) => {
      const u = new URL("https://getclaudia.app/api/wp/approved");
      u.searchParams.set("state", signWpApproveState({ v: venue.id, c: "tg:1001", s: "https://cafe.example", r: "https://cafe.example/wp-json/", e }, KEY));
      u.searchParams.set("site_url", "https://cafe.example");
      u.searchParams.set("user_login", wp.user);
      u.searchParams.set("password", wp.password);
      for (const [k, v] of Object.entries(over)) u.searchParams.set(k, v);
      return new Request(u);
    };
    const d = { store, secretKey: KEY, messenger: new FakeMessenger(), fetch: wp.fetch, now: () => T0 };
    expect((await handleWpApproved(make({}, T0.getTime() - 1), d)).status).toBe(400);
    expect(await (await handleWpApproved(make({ rejected: "1" }), d)).text()).toContain("не е свързан");
    expect(await (await handleWpApproved(make({ site_url: "https://evil.example" }), d)).text()).toContain("Не успях");
    expect(await (await handleWpApproved(make({ password: "wrong" }), d)).text()).toContain("не е свързан");
    wp.canEditPages = false;
    expect(await (await handleWpApproved(make({}), d)).text()).toContain("администратор");
    // A staff chat's state never connects anything.
    const staff = new URL("https://getclaudia.app/api/wp/approved");
    staff.searchParams.set("state", signWpApproveState({ v: venue.id, c: "tg:1002", s: "https://cafe.example", r: "https://cafe.example/wp-json/", e: T0.getTime() + 1000 }, KEY));
    wp.canEditPages = true;
    expect((await handleWpApproved(new Request(staff), d)).status).toBe(400);
    expect(await store.getDestination(venue.id, "wordpress")).toBeNull();
    // A forged state is refused.
    expect(verifyWpApproveState("eyJ2IjoieCJ9.bad", KEY, T0)).toBeNull();
  });

  it("falls back to the plugin when WordPress's approve page is turned off", async () => {
    const { tools, wp } = await setup();
    wp.appPasswordsOn = false;
    const r = await call(tools, "connect_website", { url: "https://cafe.example" });
    expect(r).toMatchObject({ platform: "wordpress", approve_available: false, plugin_zip: "https://getclaudia.app/wp/site-manager.zip" });
  });
});

describe("connect_website → embed for other platforms", () => {
  it("answers a Wix site with the one-line snippet and where to paste it", async () => {
    const wix: typeof fetch = async (input) => {
      const u = new URL(String(input));
      if (u.pathname === "/") return new Response('<html><img src="https://static.wixstatic.com/media/a.jpg"></html>', { headers: { "content-type": "text/html" } });
      return new Response("nope", { status: 404 });
    };
    const { tools, venue } = await setup(wix);
    const r = await call(tools, "connect_website", { url: "www.my-cafe.com" });
    expect(r).toMatchObject({ ok: true, platform: "wix", url: "https://www.my-cafe.com" });
    expect(r.embed_snippet).toBe(`<div data-claudia="menu"></div>\n<script src="https://getclaudia.app/embed.js" data-venue="${venue.slug}" async></script>`);
    expect(String(r.where_to_paste)).toMatch(/Embed HTML/);
  });

  it("refuses private addresses, also behind a redirect, and is owner-only", async () => {
    const redirect: typeof fetch = async () => new Response(null, { status: 302, headers: { location: "http://10.0.0.5/admin" } });
    const { tools } = await setup(redirect);
    expect(await call(tools, "connect_website", { url: "https://cafe.example" })).toMatchObject({ ok: false });
    expect(await call(tools, "connect_website", { url: "http://192.168.1.1" })).toMatchObject({ ok: false });
    const { deps, store } = await setup();
    const staff = (await store.findMember("tg:1002"))!;
    const staffTools = makeTools({ ...deps, chatRef: "tg:1002", member: staff });
    expect((await call(staffTools, "connect_website", { url: "cafe.example" })).error).toMatch(/Only the owner/);
  });
});

describe("Elementor texts", () => {
  const tree = [{ settings: { title: "Studio", align: "center", _css_classes: "big red", link: { url: "https://x.example/a b" }, tabs: [{ tab_title: "Работно време" }], text: { $$type: "string", value: "Open every day" } }, elements: [{ settings: { title: "center stage" } }] }];
  it("lists what visitors read, also in lists and Elementor 4 settings", () => {
    expect(elementorTexts(tree, "Studio center stage")).toEqual(["Studio", "center", "Работно време", "Open every day", "center stage"]);
    expect(elementorTexts(tree, "Studio")).toEqual(["Studio", "Работно време", "Open every day", "center stage"]);
  });
  it("counts every match and leaves layout values alone", () => {
    expect(replaceInElementor(tree, "", "center", "x").count).toBe(1);
    expect(replaceInElementor(tree, "", "red", "x").count).toBe(0);
    expect(parseElementor("{}")).toBeNull();
    expect(parseElementor("nope")).toBeNull();
  });
});

describe("WpCoreClient", () => {
  const client = (wp: FakeWpCore) => new WpCoreClient({ apiRoot: "https://cafe.example/wp-json/", user: wp.user, appPassword: wp.password, fetch: wp.fetch });
  it("uploads a photo once per source id and deletes it by source id", async () => {
    const wp = new FakeWpCore();
    const c = client(wp);
    const a = await c.uploadMedia({ url: wp.photoUrl, source_id: "m1", title: "Window", alt: "Коледна витрина" });
    expect(a).toMatchObject({ existed: false, alt: "Коледна витрина" });
    expect(wp.media.get(a.id)?.slug).toBe("claudia-m1");
    expect(await c.uploadMedia({ url: wp.photoUrl, source_id: "m1" })).toMatchObject({ id: a.id, existed: true });
    expect(await c.deleteMedia({ source_id: "m1" })).toEqual({ ok: true, deleted: true });
    expect(await c.deleteMedia({ source_id: "m1" })).toEqual({ ok: true, deleted: false });
  });
  it("replaces a menu wholesale, keeps page links and nesting, and sets the title and logo", async () => {
    const wp = new FakeWpCore();
    const c = client(wp);
    const before = await c.menu(3);
    expect(before.items.map((i) => [i.title, i.type, i.object_id, i.object])).toEqual([["Home", "custom", null, "custom"], ["About", "post_type", 2, "page"]]);
    const r = await c.setMenu(3, [{ title: "Home", url: "https://cafe.example/" }, ...before.items.slice(1).map((i) => ({ ...i })), { title: "Lunch", url: "https://cafe.example/lunch/", parent_index: 0 }]);
    expect(r.after.map((i) => [i.title, i.parent_index])).toEqual([["Home", null], ["About", null], ["Lunch", 0]]);
    expect([...wp.menuItems.values()].find((i) => i.title === "About")).toMatchObject({ type: "post_type", object: "page", object_id: 2 });
    expect(await c.setOption("blogdescription", "Кафе и баница")).toMatchObject({ before: "Coffee", after: "Кафе и баница" });
    expect(await c.setOption("custom_logo", 42)).toMatchObject({ before: null, after: 42 });
  });
  it("deletes on hosts that block DELETE", async () => {
    const wp = new FakeWpCore();
    wp.blocksDelete = true;
    const c = client(wp);
    await c.uploadMedia({ url: wp.photoUrl, source_id: "m1" });
    expect(await c.deleteMedia({ source_id: "m1" })).toEqual({ ok: true, deleted: true });
    expect(wp.media.size).toBe(0);
  });
  it("says when Elementor's cache could not be cleared, and when WordPress dropped the text", async () => {
    const wp = new FakeWpCore();
    const c = client(wp);
    const el = (text: string) => JSON.stringify([{ id: "a", elType: "widget", settings: { title: text }, elements: [] }]);
    wp.pages.get(5)!.elementor = el("Live jazz");
    wp.cacheAllowed = false;
    expect(await c.applyPage(5, { elementor_data: el("Live blues") })).toMatchObject({ cache_cleared: false });
    Object.defineProperty(wp.pages.get(5)!, "elementor", { get: () => el("Live blues"), set: () => {} });
    await expect(c.applyPage(5, { elementor_data: el("Live rock") })).rejects.toMatchObject({ code: "sm_write_failed" });
  });
  it("reads the shop's currency", async () => {
    const wp = new FakeWpCore();
    expect((await client(wp).site()).currency).toBeUndefined();
    wp.currency = "USD";
    expect(await client(wp).site()).toMatchObject({ woocommerce: true, currency: "USD" });
  });
  it("turns a revoked password into the reconnect error", async () => {
    const wp = new FakeWpCore();
    const c = client(wp);
    wp.password = "revoked";
    await expect(c.site()).rejects.toMatchObject({ code: "sm_unauthorized", status: 401 });
  });
});
