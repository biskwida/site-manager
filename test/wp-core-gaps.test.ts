// test/wp-core-gaps.test.ts
// What the one-tap WordPress connection does without our plugin on Divi and WPBakery pages, block themes' menus and the
// live menu block: from the agent's tool to ✅ and undo, against the fake core WordPress.
import { describe, expect, it } from "vitest";
import { makeTools } from "@/src/agent/tools";
import { handleDecision } from "@/src/bot/approvals";
import { encryptSecrets, parseSecretKey } from "@/src/destinations/secrets";
import { withDestinationSync } from "@/src/destinations/store-hook";
import { blockJson, topLevelBlocks } from "@/src/destinations/wp-blocks";
import { WpCoreClient } from "@/src/destinations/wp-core-client";
import { navigationItems, writeNavigation } from "@/src/destinations/wp-navigation";
import { builderPhotos, builderTexts, replaceInBuilder } from "@/src/destinations/wp-shortcodes";
import { FakeWpCore } from "./fake-wp-core";
import { FakeMessenger, makeDemo } from "./helpers";
import { call } from "./tool-call";

const T0 = new Date("2027-01-01T09:00:00.000Z");
const KEY = parseSecretKey("ab".repeat(32));
const S = { summary_bg: "x", summary_en: "x" };
const DIVI4 = '[et_pb_section fb_built="1"][et_pb_row][et_pb_column type="4_4"][et_pb_blurb title="Супа от леща" image="https://cafe.example/a.jpg"]<p>Отворено до 22:00</p>[/et_pb_blurb][et_pb_image src="https://cafe.example/old.jpg" /][/et_pb_column][/et_pb_row][/et_pb_section]';
const DIVI5 = '<!-- wp:divi/section {"builderVersion":"5.0.0"} --><!-- wp:divi/text {"content":{"innerContent":{"desktop":{"value":"\\u003cp\\u003eОтворено до 22:00\\u003c/p\\u003e"}}}} /--><!-- /wp:divi/section -->';
const WPB = "[vc_row][vc_column][vc_column_text]Отворено до 22:00[/vc_column_text][/vc_column][/vc_row]";

async function setup(prepare: (wp: FakeWpCore) => void) {
  const demo = await makeDemo();
  const wp = new FakeWpCore();
  prepare(wp);
  const apiRoot = `${wp.siteUrl}/wp-json/`;
  await demo.store.upsertDestination({ venue_id: demo.venue.id, kind: "wordpress", config: { site_url: wp.siteUrl, mode: "app_password", api_root: apiRoot }, secrets: encryptSecrets({ user: wp.user, app_password: wp.password }, KEY) });
  const store = withDestinationSync(demo.store, { store: demo.store, secretKey: KEY, fetch: wp.fetch, log: () => undefined }, () => T0);
  const messenger = new FakeMessenger();
  const member = (await store.findMember("tg:1001"))!;
  const wordpress = new WpCoreClient({ apiRoot, user: wp.user, appPassword: wp.password, fetch: wp.fetch });
  const tool = (name: string, input: unknown) => call(makeTools({ store, venueId: demo.venue.id, chatRef: "tg:1001", member, messenger, now: () => T0, baseUrl: "https://getclaudia.app", wordpress }), name, input);
  const approve = async (r: Record<string, unknown>) => {
    expect(r.error).toBeUndefined();
    const d = await handleDecision({ store, messenger, now: () => T0 }, "tg:1001", "apply", r.change_set_id as string);
    return d.edit?.full ?? "";
  };
  const undo = async (r: Record<string, unknown>) => approve(await tool("undo", { change_set_id: r.change_set_id }));
  const photo = await store.saveMedia(demo.venue.id, new Uint8Array([1, 2, 3]), "image/jpeg");
  return { ...demo, wp, tool, approve, undo, photo };
}
const withPage = (content: string) => (wp: FakeWpCore) => void (wp.pages.get(2)!.content = content);

describe("Divi and WPBakery pages", () => {
  it.each([["divi", DIVI4], ["divi", DIVI5], ["wpbakery", WPB]])("%s: reads, changes and restores a text", async (builder, content) => {
    const { wp, tool, approve, undo } = await setup(withPage(content));
    const page = await tool("wp_read_page", { page_id: 2 });
    expect(page).toMatchObject({ builder, editable: true });
    expect((page.texts as string[]).some((t) => t.includes("Отворено до 22:00"))).toBe(true);
    const r = await tool("wp_edit_page", { ...S, page_id: 2, replacements: [{ find: "Отворено до 22:00", replace: "Отворено до 23:00" }] });
    await approve(r);
    expect(wp.pages.get(2)!.content).toBe(content.replace("22:00", "23:00"));
    await undo(r);
    expect(wp.pages.get(2)!.content).toBe(content);
  });
  it("refuses a text that breaks the layout, an ambiguous one and a whole new page", async () => {
    const { tool } = await setup(withPage(DIVI4));
    expect((await tool("wp_edit_page", { ...S, page_id: 2, replacements: [{ find: "Супа от леща", replace: 'Супа "Леща"' }] })).error).toMatch(/would break the page's layout/);
    expect((await tool("wp_edit_page", { ...S, page_id: 2, replacements: [{ find: "et_pb", replace: "x" }] })).error).toMatch(/occurs \d+ times/);
    expect((await tool("wp_edit_page", { ...S, page_id: 2, content: "<p>x</p>" })).error).toMatch(/send replacements/);
  });
  it("keeps quotes and markup in Divi 5 JSON valid and finds only what visitors read", () => {
    const r = replaceInBuilder(DIVI5, "<p>Отворено до 22:00</p>", '<p>До "23:00" -- <b>вкл.</b></p>');
    expect(r).toMatchObject({ count: 1, broken: false });
    expect(builderTexts(r.content)).toEqual(['<p>До "23:00" -- <b>вкл.</b></p>']);
    expect(builderTexts(DIVI4)).toEqual(["Супа от леща", "<p>Отворено до 22:00</p>"]);
  });
  it("swaps a Divi photo for one the owner sent", async () => {
    const { wp, tool, photo } = await setup(withPage(DIVI4));
    void wp;
    expect((await tool("wp_read_page", { page_id: 2 })).photos).toEqual(["https://cafe.example/old.jpg"]);
    const r = await tool("wp_edit_page", { ...S, page_id: 2, replacements: [{ find: "https://cafe.example/old.jpg", replace: `{{sm_media_url:${photo.id}}}` }], photos: [{ media_id: photo.id, alt_bg: "Супа", alt_en: "Soup" }] });
    expect(r.preview).toContain("сменя снимка: old.jpg");
    expect(builderPhotos('<!-- wp:divi/image {"image":{"innerContent":{"desktop":{"value":{"src":"https://cafe.example/b.jpg"}}}}} /-->')).toEqual(["https://cafe.example/b.jpg"]);
  });
});

describe("block theme menus", () => {
  const LINKS = '<!-- wp:navigation-link {"label":"About","type":"page","id":2,"url":"https://cafe.example/about/","kind":"post-type","className":"big"} /-->\n<!-- wp:search {"label":"Search"} /-->';
  const blockTheme = (content: string, header = "<!-- wp:navigation /-->") => (wp: FakeWpCore) => void (wp.blockTheme = { navigation: new Map([[7, { id: 7, title: "Navigation", content }]]), fallback: 7, header });

  it("lists the menu with its items, adds a link and puts the stored menu back on undo", async () => {
    const { wp, tool, approve, undo } = await setup(blockTheme(LINKS));
    const site = await tool("wp_list_site", {});
    expect(site.menus).toEqual([{ id: "nav:7", name: "Navigation", locations: ["default"], count: 1, items: [{ title: "About", url: "https://cafe.example/about/", parent_index: null }] }]);
    const r = await tool("wp_edit_menu", { ...S, menu_id: "nav:7", items: [{ title: "About", url: "https://cafe.example/about/" }, { title: "Lunch & more", url: "https://cafe.example/lunch/" }, { title: "Soups", url: "https://cafe.example/soups/", parent_index: 1 }] });
    await approve(r);
    const now = wp.blockTheme!.navigation.get(7)!.content;
    expect(now.startsWith(LINKS.split("\n")[0])).toBe(true); // the kept link is untouched
    expect(now).toContain("wp:search");
    expect(now).toContain("<!-- wp:navigation-submenu");
    expect(navigationItems(now, [], "https://cafe.example/")?.map((i) => [i.title, i.parent_index])).toEqual([["About", null], ["Lunch & more", null], ["Soups", 1]]);
    await undo(r);
    expect(wp.blockTheme!.navigation.get(7)!.content).toBe(LINKS);
  });
  it("shows an automatic page list as its pages and says that it stops being automatic", async () => {
    const { wp, tool, approve, undo } = await setup(blockTheme("<!-- wp:page-list /-->"));
    const menu = ((await tool("wp_list_site", {})).menus as { items: { title: string; url: string }[]; note: string }[])[0];
    expect(menu.items.map((i) => i.title)).toEqual(["About", "Events"]);
    expect(menu.note).toMatch(/adds every new page/);
    const r = await tool("wp_edit_menu", { ...S, menu_id: "nav:7", items: [menu.items[0]] });
    expect(r.preview).toContain("новите страници вече няма да влизат сами в менюто");
    await approve(r);
    expect(wp.blockTheme!.navigation.get(7)!.content).toContain('"type":"page","id":2');
    await undo(r);
    expect(wp.blockTheme!.navigation.get(7)!.content).toBe("<!-- wp:page-list /-->");
  });
  it("does not rewrite a menu it cannot read fully", () => {
    expect(writeNavigation('<!-- wp:navigation-submenu {"label":"A","url":"/a"} --><!-- wp:image /--><!-- /wp:navigation-submenu -->', [], [], "/")).toBeNull();
    expect(navigationItems("<!-- wp:navigation-link {broken} /-->", [], "/")).toBeNull();
  });
  it("shows a classic theme's items too, so a full new list can keep them", async () => {
    const { tool } = await setup(() => undefined);
    expect(((await tool("wp_list_site", {})).menus as { id: number; items: { title: string }[] }[])[0]).toMatchObject({ id: 3, items: [{ title: "Home" }, { title: "About" }] });
  });
});

describe("wp_add_live_block", () => {
  it("puts the live menu after the chosen heading, once, and undo removes it", async () => {
    const content = "<!-- wp:heading --><h2>Our menu</h2><!-- /wp:heading -->\n\n<!-- wp:paragraph --><p>Welcome</p><!-- /wp:paragraph -->";
    const { wp, venue, tool, approve, undo } = await setup(withPage(content));
    const r = await tool("wp_add_live_block", { ...S, page_id: 2, block: "menu", place: "after_text", after_text: "Our menu" });
    expect(r.preview).toContain("добавя живото меню с цените");
    await approve(r);
    const now = wp.pages.get(2)!.content;
    expect(now).toContain(`<div data-claudia="menu"></div>\n<script src="https://getclaudia.app/embed.js" data-venue="${venue.slug}" async></script>`);
    expect(topLevelBlocks(now)!.map((b) => b.name)).toEqual(["heading", "html", "paragraph"]);
    expect((await tool("wp_add_live_block", { ...S, page_id: 2, block: "menu", place: "end" })).error).toMatch(/already has/);
    await undo(r);
    expect(wp.pages.get(2)!.content).toBe(content);
  });
  it("gives the snippet on a page builder page and asks for an administrator when scripts are not allowed", async () => {
    const { tool } = await setup(withPage(DIVI4));
    expect((await tool("wp_add_live_block", { ...S, page_id: 2, block: "menu", place: "end" })).error).toMatch(/page builder[\s\S]*embed\.js/);
    const other = await setup((wp) => void (wp.unfilteredHtml = false));
    expect((await other.tool("wp_add_live_block", { ...S, page_id: 2, block: "menu", place: "end" })).error).toMatch(/not an administrator/);
  });
  it("puts the page back when WordPress strips the script anyway", async () => {
    const wp = new FakeWpCore();
    wp.unfilteredHtml = false;
    const client = new WpCoreClient({ apiRoot: `${wp.siteUrl}/wp-json/`, user: wp.user, appPassword: wp.password, fetch: wp.fetch });
    const before = wp.pages.get(2)!.content;
    await expect(client.applyPage(2, { content: `${before}<div data-claudia="menu"></div><script src="x"></script>` })).rejects.toMatchObject({ code: "sm_script_refused" });
    expect(wp.pages.get(2)!.content).toBe(before);
  });
});

it("writes block JSON the way WordPress does", () => {
  const v = { a: 'x "y" <b>&</b> -- \\', b: "Обяд" };
  const json = blockJson(v);
  expect(json).not.toMatch(/--|[<>&]/);
  expect(JSON.parse(json)).toEqual(v);
});
