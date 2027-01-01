// test/wp-posts.test.ts
// News posts on a connected WordPress site, over the one-tap connection (core REST) and over the plugin.
import { describe, expect, it } from "vitest";
import { makeTools } from "@/src/agent/tools";
import { handleDecision } from "@/src/bot/approvals";
import { wpApiFor } from "@/src/destinations/connect";
import { encryptSecrets, parseSecretKey } from "@/src/destinations/secrets";
import { withDestinationSync } from "@/src/destinations/store-hook";
import { runPendingSyncs } from "@/src/destinations/sync";
import { draftSlug } from "@/src/destinations/wp-core-posts";
import { publishedPostUrl } from "@/src/destinations/wp-post-push";
import { postBlocks } from "@/src/domain/wp-post-content";
import { FakeWordPress } from "./fake-wordpress";
import { FakeWpCore } from "./fake-wp-core";
import { FakeMessenger, makeDemo } from "./helpers";
import { call } from "./tool-call";

const T0 = new Date("2026-10-09T09:00:00.000Z");
const KEY = parseSecretKey("ef".repeat(32));
const S = { summary_bg: "Новина", summary_en: "News" };

async function setup(mode: "core" | "plugin", role: "owner" | "staff" = "owner") {
  const demo = await makeDemo();
  const core = new FakeWpCore();
  const plugin = new FakeWordPress();
  const site = mode === "core" ? core : plugin;
  const config = mode === "core" ? { mode: "app_password", api_root: `${core.siteUrl}/wp-json/`, site_url: core.siteUrl } : { site_url: plugin.siteUrl };
  const secrets: Record<string, string> = mode === "core" ? { user: core.user, app_password: core.password } : { token: (plugin.connected() as unknown as { o: { token: string } }).o.token };
  // The owner's photo lives on our storage, whatever the site is.
  const bodies: string[] = [];
  const fetchImpl: typeof fetch = async (u, i) => (typeof i?.body === "string" && bodies.push(i.body), String(u).startsWith("https://photos.example/") ? new Response(new Uint8Array([0xff, 0xd8]), { headers: { "content-type": "image/jpeg" } }) : site.fetch(u, i));
  await demo.store.upsertDestination({ venue_id: demo.venue.id, kind: "wordpress", config, secrets: encryptSecrets(secrets, KEY) });
  const getMedia = demo.store.getMedia.bind(demo.store);
  demo.store.getMedia = async (id) => {
    const m = await getMedia(id);
    return m ? { ...m, public_url: `https://photos.example/${m.id}.jpg` } : m;
  };
  const sync = { store: demo.store, secretKey: KEY, fetch: fetchImpl, log: () => undefined };
  const store = withDestinationSync(demo.store, sync, () => T0);
  const messenger = new FakeMessenger();
  const chatRef = role === "owner" ? "tg:1001" : "tg:1002";
  const member = { ...(await store.findMember("tg:1001"))!, chat_ref: chatRef, role };
  // Each call is a new message from the owner (a fresh turn).
  const ask = (tool: string, input: object) => call(makeTools({ store, venueId: demo.venue.id, chatRef, member, messenger, now: () => T0, baseUrl: "https://getclaudia.app", wordpress: wpApiFor(config, secrets, fetchImpl) }), tool, input);
  const yes = async (r: Record<string, unknown>) => {
    expect(r.error).toBeUndefined();
    return (await handleDecision({ store, messenger, now: () => T0 }, "tg:1001", "apply", String(r.change_set_id))).edit?.full ?? "";
  };
  const photo = async () => (await store.saveMedia(demo.venue.id, new Uint8Array([1]), "image/jpeg")).id;
  return { bodies, core, plugin, store, sync, ask, yes, photo };
}

describe("postBlocks", () => {
  it("turns plain text into WordPress blocks and escapes everything", () => {
    expect(postBlocks("Супа & <b>хляб</b>\nЕла!\n\n## Кога\n- петък\n- събота\nВиж https://a.bg/x?a=1&b=2.")).toBe([
      "<!-- wp:paragraph -->\n<p>Супа &amp; &lt;b&gt;хляб&lt;/b&gt;<br>Ела!</p>\n<!-- /wp:paragraph -->",
      '<!-- wp:heading -->\n<h2 class="wp-block-heading">Кога</h2>\n<!-- /wp:heading -->',
      '<!-- wp:list -->\n<ul class="wp-block-list"><!-- wp:list-item -->\n<li>петък</li>\n<!-- /wp:list-item -->\n<!-- wp:list-item -->\n<li>събота</li>\n<!-- /wp:list-item --></ul>\n<!-- /wp:list -->',
      '<!-- wp:paragraph -->\n<p>Виж <a href="https://a.bg/x?a=1&amp;b=2">https://a.bg/x?a=1&amp;b=2</a>.</p>\n<!-- /wp:paragraph -->',
    ].join("\n\n"));
  });
});

describe.each(["core", "plugin"] as const)("news posts (%s)", (mode) => {
  it("shows the owner the whole text, publishes with its photos after ✅ with the link, and undo takes it down", async () => {
    const { core, plugin, ask, yes, photo } = await setup(mode);
    const [main, second] = [await photo(), await photo()];
    const r = await ask("wp_add_post", { ...S, title: "Есенно меню", text: "Тиквена супа от днес.\n\n## Кога\n\nВсеки ден.", excerpt: "Ново меню", category_id: 1, photos: [{ media_id: main, alt_bg: "Супа", alt_en: "Soup" }, { media_id: second, alt_bg: "Пай", alt_en: "Pie" }] });
    expect(r.preview).toContain("• WordPress: нова новина: „Есенно меню“\n  Тиквена супа от днес.\n\n  Кога\n\n  Всеки ден.");
    const posts = () => (mode === "core" ? [...core.posts.values()] : [...plugin.newsPosts!.values()]);
    expect(posts()).toEqual([]);
    expect(await yes(r)).toMatch(/WordPress: публикувано ✅ https:\/\/cafe\.example\//);
    expect(posts()).toHaveLength(1);
    const p = posts()[0];
    expect(p).toMatchObject({ title: "Есенно меню", status: "publish", excerpt: "Ново меню" });
    expect(p.featured_media).toBeGreaterThan(0);
    expect(p.content).toContain('alt="Пай"');
    expect(p.content).not.toContain("{{sm_media");
    expect(p.content).not.toContain("photos.example"); // the site's own copy, not ours
    const undo = await ask("undo", { change_set_id: r.change_set_id });
    expect(undo.preview).toContain("сваля новината „Есенно меню“");
    await yes(undo);
    expect(posts()[0].status).toBe("trash");
  });

  it("takes an existing post down and brings it back", async () => {
    const { core, plugin, ask, yes } = await setup(mode);
    await yes(await ask("wp_add_post", { ...S, title: "Промоция", text: "До петък." }));
    const post = mode === "core" ? [...core.posts.values()][0] : [...plugin.newsPosts!.values()][0];
    const rm = await ask("wp_remove_post", { ...S, post_id: post.id });
    expect(post.status).toBe("publish");
    await yes(rm);
    expect(post.status).toBe("trash");
    await yes(await ask("undo", { change_set_id: rm.change_set_id }));
    expect(post.status).toBe("publish");
    expect((await ask("wp_remove_post", { ...S, post_id: 99999 })).error).toMatch(/no post 99999/);
  });

  it("refuses staff, a second post with the same headline and an unknown category", async () => {
    const { ask, yes } = await setup(mode);
    await yes(await ask("wp_add_post", { ...S, title: "Джаз", text: "В събота." }));
    expect((await ask("wp_add_post", { ...S, title: "джаз", text: "Пак." })).error).toMatch(/already has a post named "Джаз"/);
    expect((await ask("wp_add_post", { ...S, title: "Друго", text: "x", category_id: 55 })).error).toMatch(/no category 55/);
    const staff = await setup(mode, "staff");
    expect((await staff.ask("wp_add_post", { ...S, title: "x", text: "x" })).error).toMatch(/only the owner/);
  });
});

describe("news posts over core REST", () => {
  it("closes comments on the new post", async () => {
    const { ask, yes, bodies } = await setup("core");
    await yes(await ask("wp_add_post", { ...S, title: "Джаз", text: "В събота." }));
    expect(bodies.find((b) => b.includes("Джаз"))).toContain('"comment_status":"closed"');
  });
  it.each([1, 2])("never publishes the same news twice when answer %i is lost", async (n) => {
    const { core, ask, yes, sync } = await setup("core");
    const r = await ask("wp_add_post", { ...S, title: "Джаз вечер", text: "В събота." });
    core.loseAnswer = n;
    expect(await yes(r)).toContain("ще опитам пак");
    await runPendingSyncs(sync, { now: new Date(T0.getTime() + 24 * 3600_000) });
    expect([...core.posts.values()].map((p) => [p.status, p.slug])).toEqual([["publish", "джаз-вечер"]]);
  });
  it("says when the site has no page that lists news, and keeps a draft hidden", async () => {
    const { core, ask, yes } = await setup("core"); // static front page, no posts page
    const r = await ask("wp_add_post", { ...S, title: "Чернова", text: "Тайно.", draft: true });
    expect(r.news_url).toBeNull();
    expect(r.preview).toContain("скрита чернова");
    expect(r.preview).toContain("няма страница с новини");
    expect(await yes(r)).toContain("WordPress: обновено ✅");
    expect([...core.posts.values()][0].status).toBe("draft");
    Object.assign(core.settings, { page_for_posts: 2 });
    expect((await ask("wp_list_posts", {})).news_url).toBe("https://cafe.example/about/");
  });
  it("corrects a post with the page tools", async () => {
    const { core, ask, yes } = await setup("core");
    await yes(await ask("wp_add_post", { ...S, title: "Джаз", text: "В събота." }));
    const post = [...core.posts.values()][0];
    const e = await ask("wp_edit_page", { ...S, page_id: post.id, replacements: [{ find: "събота", replace: "неделя" }] });
    expect(e.preview).toContain("новина „Джаз“");
    await yes(e);
    expect(post.content).toContain("В неделя.");
    expect((await ask("wp_read_page", { page_id: 777 })).error).toBe("Invalid post ID.");
  });
  it("names the draft after our id and shows Bulgarian addresses in letters", () => {
    expect(draftSlug("new:AB-12")).toBe("claudia-new-ab-12");
    expect(publishedPostUrl({ pushed: [{ entity: "wp_post", status: "publish", url: "https://a.bg/%d0%b4%d0%b0/" }] })).toBe("https://a.bg/да/");
    expect(publishedPostUrl({ pushed: [{ entity: "wp_post", status: "draft", url: "https://a.bg/x/" }] })).toBeNull();
  });
});

describe("news posts over an older plugin", () => {
  it("tells the owner where to get the new one", async () => {
    const { plugin, ask } = await setup("plugin");
    plugin.newsPosts = null;
    expect((await ask("wp_list_posts", {})).error).toContain("https://getclaudia.app/wp/site-manager.zip");
  });
});
