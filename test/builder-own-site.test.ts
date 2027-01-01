// test/builder-own-site.test.ts — an owner who starts in the new-site chat but already has a website: it is connected, not rebuilt.
import { describe, expect, it } from "vitest";
import type { BotDeps, RunRequest } from "@/src/bot/bot";
import { handleInbound } from "@/src/bot/inbound";
import { findSiteUrl, parsePart, wantsOwnSite } from "@/src/builder/answers";
import { buildSite, type BuildDeps } from "@/src/builder/build";
import { BUILD_TEMPLATE, chatBuildOf } from "@/src/builder/flow";
import { parseSecretKey } from "@/src/destinations/secrets";
import { inspectWebsite } from "@/src/destinations/site-inspect";
import { verifyWpApproveState, WP_APPROVE_TTL_MS, wpConnectLink } from "@/src/destinations/wp-approve";
import { createDraft } from "@/src/server/wizard";
import { handleWpApproved, handleWpConnect } from "@/src/server/wp-approved";
import { FakeWpCore } from "./fake-wp-core";
import { FakeMessenger, makeDemo } from "./helpers";

const T0 = new Date("2027-01-02T09:00:00.000Z");
const CHAT = "tg:7001";
const BASE = "https://getclaudia.app";
const KEY = parseSecretKey("cd".repeat(32));

async function setup(o: { fetch?: typeof fetch; lang?: string; approve?: boolean; moderate?: BuildDeps["moderate"]; askPart?: boolean } = {}) {
  const { store } = await makeDemo();
  const wp = new FakeWpCore();
  const messenger = new FakeMessenger();
  const runs: RunRequest[] = [];
  const queued: [string, string][] = [];
  const f = o.fetch ?? wp.fetch;
  const bd: BuildDeps = {
    store, messenger, client: null, model: "m", baseUrl: BASE, now: () => T0, moderate: o.moderate,
    websites: {
      inspect: (url) => inspectWebsite({ store, secretKey: KEY, fetch: f, resolve: async () => ["93.184.216.34"] }, url),
      approveLink: (state, authorizeUrl) => (o.approve === false ? null : wpConnectLink({ authorizeUrl, baseUrl: BASE, secretKey: KEY, state: { ...state, e: T0.getTime() + WP_APPROVE_TTL_MS } })),
    },
  };
  const d: BotDeps = {
    token: "t", store, messenger, baseUrl: BASE, now: () => T0, startRun: (r) => runs.push(r), transcribe: null,
    download: async () => ({ bytes: new Uint8Array([1]), contentType: "image/jpeg" }),
    builder: { createDraft: async (t) => (await createDraft(store, BUILD_TEMPLATE, t)).venue, startBuild: (v, c) => void queued.push([v, c]), maxPerDay: 50, askPart: o.askPart ?? true },
  };
  const say = async (text: string) => {
    await handleInbound(d, { chatRef: CHAT, kind: "text", text, langHint: o.lang ?? "en" });
    while (queued.length) await buildSite(bd, ...(queued.shift() as [string, string]));
  };
  const mine = () => messenger.sent.filter((s) => s.chatRef === CHAT).map((s) => s.text);
  const venueOf = async () => store.getVenue((await store.findMember(CHAT))!.venue_id);
  return { store, wp, messenger, runs, say, mine, last: () => mine().at(-1) ?? "", venueOf };
}
type Ctx = Awaited<ReturnType<typeof setup>>;
const html = (body: string): typeof fetch => async (u) => (String(u).includes("json") || String(u).includes("rest_route") ? new Response("no", { status: 404 }) : new Response(body, { status: 200 }));

async function expectConnectLink(t: Ctx, name: string) {
  const venue = await t.venueOf();
  expect(venue).toMatchObject({ status: "live", name, site_mode: "own", site_url: "https://cafe.example", site_platform: "wordpress", created_via: "chat", preview_since: null, wizard_draft: null });
  const short = t.last().match(/https:\S+\/api\/wp\/connect\S+/)![0];
  expect(short.length).toBeLessThan(260); // a few lines on a phone, not a screenful
  const go = (url: string, now = T0) => handleWpConnect(new Request(url), { secretKey: KEY, baseUrl: BASE, now: () => now });
  expect(go(`${short}x`).status).toBe(400);
  expect(go(short, new Date(T0.getTime() + WP_APPROVE_TTL_MS)).status).toBe(400);
  const res = go(short);
  expect(res.status).toBe(302);
  const link = new URL(res.headers.get("location")!);
  expect(link.origin + link.pathname).toBe("https://cafe.example/wp-admin/authorize-application.php");
  return { venue, link };
}

describe("an owner who already has a WordPress site", () => {
  it("is offered to connect it, and one tap connects it", async () => {
    const t = await setup();
    await t.say("/start NEW");
    expect(t.last()).toContain("4. I already have a website (for example WordPress) and want to connect it");
    await t.say("4");
    expect(t.last()).toBe("What is the address of your website? For example “my-cafe.com”.");
    await t.say("cafe.example");
    expect(t.last()).toBe("Noted your website: https://cafe.example\n\nWhat is your business called?");
    await t.say("Smoke Café");
    expect(t.mine().at(-3)).toBe("Thank you! I'm looking at your website.");
    expect(t.mine().at(-2)).toMatch(/^Nice to meet you, Smoke Café! One step left: it's in the next message\.\n\nDashboard .*https:\/\/getclaudia\.app\//);
    const { venue, link } = await expectConnectLink(t, "Smoke Café");

    const back = new URL(link.searchParams.get("success_url")!);
    back.searchParams.set("site_url", "https://cafe.example");
    back.searchParams.set("user_login", t.wp.user);
    back.searchParams.set("password", t.wp.password);
    const page = await handleWpApproved(new Request(back), { store: t.store, secretKey: KEY, messenger: t.messenger, fetch: t.wp.fetch, now: () => T0 });
    expect(page.status).toBe(200);
    expect(t.last()).toMatch(/^✅ Connected the site/);
    expect((await t.store.getDestination(venue.id, "wordpress"))?.status).toBe("connected");
    await t.say("Change the opening line on my home page"); // from here on it is the normal Claudia chat
    expect(t.runs).toHaveLength(1);
  });

  it.each(["Connect my WordPress site: https://cafe.example", "I already have a website, cafe.example", "https://cafe.example/", "/connect https://cafe.example"])("takes the address from the first answer: %s", async (first) => {
    const t = await setup();
    await t.say("/new");
    await t.say(first);
    expect(t.last()).toMatch(/^Noted your website: https:\/\/cafe\.example\n/);
    await t.say("Smoke Café");
    await expectConnectLink(t, "Smoke Café");
  });

  it("is heard at the name question and in the middle of the questions of a new site", async () => {
    const atName = await setup();
    await atName.say("/new");
    await atName.say("1");
    await atName.say("connect my wordpress");
    expect(atName.last()).toBe("OK, we'll connect the website you have.\n\nWhat is the address of your website? For example “my-cafe.com”.");
    await atName.say("cafe.example");
    await atName.say("Smoke Café");
    await expectConnectLink(atName, "Smoke Café");

    const later = await setup({ askPart: false });
    await later.say("/new");
    await later.say("Smoke Café");
    await later.say("café");
    await later.say("12 Shipka St"); // the town is being asked
    await later.say("Actually connect my WordPress site https://cafe.example");
    await expectConnectLink(later, "Smoke Café"); // the name is known: nothing more to ask
  });

  it("gets the plugin steps where one-tap approving is turned off", async () => {
    const t = await setup({ approve: false });
    for (const m of ["/new", "4", "cafe.example", "Smoke Café"]) await t.say(m);
    expect(t.last()).toContain("https://getclaudia.app/wp/site-manager.zip");
  });

  it("speaks Bulgarian", async () => {
    const t = await setup({ lang: "bg" });
    await t.say("/new");
    await t.say("Вече имаме сайт");
    expect(t.last()).toBe("Какъв е адресът на сайта ви? Например „moeto-kafene.bg“.");
    await t.say("cafe.example");
    await t.say("Кафене Ъгъла");
    expect(t.last()).toMatch(/^Свържете сайта https:\/\/cafe\.example с едно докосване:/);
  });
});

describe("when it does not go straight", () => {
  it("asks for the address again, creating nothing, when the site does not answer; the name is not asked twice", async () => {
    const wp = new FakeWpCore();
    const t = await setup({ fetch: async (u, i) => { if (String(u).includes("cafe.exmple")) throw new Error("ENOTFOUND"); return wp.fetch(u, i); } });
    for (const m of ["/new", "4", "cafe.exmple", "Smoke Café"]) await t.say(m);
    expect(t.last()).toBe("The site does not answer. Check the address.\n\nSend me the address of the website once more. If you'd rather have a new website, write 1.");
    expect((await t.venueOf()).status).toBe("draft");
    await t.say("cafe.example");
    await expectConnectLink(t, "Smoke Café");
  });

  it("goes back to a new website, or explains what it needs", async () => {
    const t = await setup();
    for (const m of ["/new", "4", "hmm"]) await t.say(m);
    expect(t.last()).toMatch(/^I need the address of the website/);
    await t.say("instagram.com/mycafe");
    expect(t.last()).toMatch(/^I need the address of the website/);
    await t.say("I don't know my website address");
    expect(t.last()).toMatch(/^I need the address of the website/);
    await t.say("make me a new website");
    expect(t.last()).toMatch(/^OK, a website\. You can answer any question after the first with “skip”\.\n\nQuestion 1 of 7/);
    expect(chatBuildOf(await t.venueOf())).toMatchObject({ part: "site", step: "name" });
  });

  it("says what is possible on a site that is not WordPress", async () => {
    const wix = await setup({ fetch: html("<img src=https://static.wixstatic.com/x.png>") });
    for (const m of ["/new", "4", "cafe.example", "Smoke Café"]) await wix.say(m);
    expect(wix.last()).toMatch(/^https:\/\/cafe\.example isn't a WordPress site/);
    expect(await wix.venueOf()).toMatchObject({ site_mode: "own", site_platform: "wix" });
    const shop = await setup({ fetch: html('<script src="//cdn.shopify.com/s.js">') });
    for (const m of ["/new", "4", "cafe.example", "Smoke Café"]) await shop.say(m);
    expect(shop.last()).toMatch(/is a Shopify store/);
  });

  it("shows the site's address to the check for new sites, and creates nothing when it is refused", async () => {
    const seen: unknown[] = [];
    const t = await setup({ moderate: async (i) => { seen.push(i); return { ok: false, by: "model", reason: "bank" } as never; } });
    for (const m of ["/new", "4", "cafe.example", "Big Bank"]) await t.say(m);
    expect(seen).toMatchObject([{ name: "Big Bank", texts: ["https://cafe.example"] }]);
    expect((await t.venueOf()).status).toBe("draft");
  });
});

describe("the short link", () => {
  it("carries the addresses of a WordPress in a subfolder", () => {
    const url = wpConnectLink({ authorizeUrl: "https://cafe.example/blog/wp-admin/authorize-application.php", baseUrl: BASE, secretKey: KEY, state: { v: "v1", c: CHAT, s: "https://cafe.example", r: "https://cafe.example/blog/wp-json/", e: T0.getTime() + 60_000 } });
    const to = handleWpConnect(new Request(url), { secretKey: KEY, baseUrl: BASE, now: () => T0 }).headers.get("location")!;
    expect(to).toMatch(/^https:\/\/cafe\.example\/blog\/wp-admin\/authorize-application\.php\?/);
    const state = new URL(new URL(to).searchParams.get("success_url")!).searchParams.get("state");
    expect(verifyWpApproveState(state, KEY, T0)).toMatchObject({ r: "https://cafe.example/blog/wp-json/", c: CHAT });
  });
});

describe("reading the words", () => {
  it("finds a website address, never an e-mail or a profile", () => {
    expect(findSiteUrl("виж http://www.Moeto-Kafene.bg/menu/.")).toBe("https://www.moeto-kafene.bg/menu");
    expect(findSiteUrl("кафене.бг")).toMatch(/^https:\/\/xn--/);
    for (const no of ["me@cafe.com", "instagram.com/cafe", "www.facebook.com/cafe", "Капучино 3.20", "Здравей.Искам сайт", "0888.123.456"]) expect(findSiteUrl(no), no).toBeNull();
  });
  it("tells a site the owner has from one they want", () => {
    for (const own of ["4", "4.", "I already have a website", "we have our own site", "имам си сайт", "Вече имаме WordPress сайт", "connect my wordpress", "свържи сайта ми", "искам да свържа уебсайта си", "my existing website", "my wordpress", "WordPress"]) expect(parsePart(own), own).toBe("own");
    for (const site of ["1", "a website", "I want a WordPress website", "нямам сайт, искам сайт", "I don't have a website, make me a website", "I have a website but want a new one", "имам сайт, но искам нов", "искам да имам сайт"]) expect(parsePart(site), site).toBe("site");
    for (const social of ["2", "social media", "instagram"]) expect(parsePart(social), social).toBe("social");
  });
  it("does not take another answer for a request to connect", () => {
    for (const no of ["0888 123 456, our website is cafe.bg", "Connect Café", "Свързани", "We connect people over coffee", "don't connect my site", "имаме сайт и тераса"]) expect(wantsOwnSite(no), no).toBe(false);
  });
});
