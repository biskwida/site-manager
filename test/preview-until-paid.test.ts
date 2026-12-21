// test/preview-until-paid.test.ts — preview until paid (src/billing/preview.ts): a site built in the chat is a preview with its own change limit
// and a 14-day life; the owner hears before it ends; it goes live when they pay or when the operator says so. Social media is free.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { makeTools, type AgentDeps } from "@/src/agent/tools";
import { billingUrl, effectiveLimit, entitlement, type BillingConfig } from "@/src/billing/entitlements";
import { isPreview, PREVIEW_CHANGE_LIMIT, PREVIEW_DAYS, PREVIEW_LAST_DAYS, PREVIEW_SOON_DAYS, previewDaysLeft, previewEndsAt, previewOver, previewWindow } from "@/src/billing/preview";
import { duePreviewReminder, sendPreviewReminders } from "@/src/billing/preview-reminders";
import { applyStripeEvent, type StripeLike, type StripeSubscription } from "@/src/billing/stripe";
import { handleDecision } from "@/src/bot/approvals";
import type { BotDeps, RunRequest } from "@/src/bot/bot";
import { copy } from "@/src/bot/copy";
import { handleInbound } from "@/src/bot/inbound";
import { goLiveLine, limitReachedLine, usageLine } from "@/src/bot/limit";
import { buildSite, type BuildDeps } from "@/src/builder/build";
import { builderCopy } from "@/src/builder/copy";
import { BUILD_TEMPLATE } from "@/src/builder/flow";
import { FakeDeployer } from "@/src/deploy/fake";
import { startDeploy } from "@/src/deploy/run";
import type { Venue } from "@/src/domain/types";
import { adminOverview } from "@/src/server/admin";
import { afterVenueCreated } from "@/src/server/after-venue-created";
import { announceLive, goLive } from "@/src/server/go-live";
import { publicSiteState } from "@/src/server/site";
import { createDraft, publishDraft, updateDraft } from "@/src/server/wizard";
import type { InMemoryStore } from "@/src/store/memory";
import { changeUsage } from "@/src/store/usage";
import { runTick } from "@/src/tick";
import { FakeMessenger, makeDemo } from "./helpers";
import { call } from "./tool-call";

const T0 = new Date("2026-12-21T09:00:00.000Z"); // Mon 21 Dec 2026, 11:00 Sofia
const DAY = 86_400_000;
const iso = (offsetDays: number, from = T0) => new Date(from.getTime() + offsetDays * DAY).toISOString();
const BASE = "https://getclaudia.app";
const BILLING: BillingConfig = { billingEnabled: true, trialChangeLimit: 20, trialRequiresCard: false, publicBaseUrl: BASE };
const OWNER = "tg:1001";
const STAFF = "tg:1002";

/** An applied set that counts as a change (source text) at `at`; the store refuses it ("limited") past the venue's limit. */
async function applied(store: InMemoryStore, venueId: string, at: string, source: "text" | "undo" | "auto" = "text") {
  const cs = await store.createChangeSet({ venue_id: venueId, chat_ref: OWNER, summary_bg: "x", summary_en: "x", preview_bg: "x", preview_en: "x", source, status: "proposed", changes: [] });
  return store.applyChangeSet(cs.id, at);
}

/** The demo venue as a preview that began `daysAgo` days ago, with `used` counted changes in it. */
async function setup(o: { daysAgo?: number; used?: number; billing?: boolean; preview?: boolean } = {}) {
  const demo = await makeDemo();
  const { store, venue } = demo;
  const since = iso(-(o.daysAgo ?? 5));
  if (o.preview !== false) await store.updateVenue(venue.id, { preview_since: since });
  for (let i = 0; i < (o.used ?? 0); i++) await applied(store, venue.id, new Date(Date.parse(since) + 3_600_000).toISOString());
  if (o.billing) store.billingConfig = BILLING;
  const messenger = new FakeMessenger();
  const member = (await store.findMember(OWNER))!;
  const deps: AgentDeps = { store, venueId: venue.id, chatRef: OWNER, member, messenger, now: () => T0, baseUrl: BASE };
  const tools = makeTools(deps);
  const propose = (to = 3.2) => call(tools, "propose_changes", { summary_bg: `Капучино ${to}`, summary_en: `Cappuccino ${to}`, changes: [{ op: "set_price", item_id: demo.items.Cappuccino.id, price_eur: to }] });
  const fresh = () => store.getVenue(venue.id);
  const texts = (chat = OWNER) => messenger.sent.filter((s) => s.chatRef === chat).map((s) => s.text);
  return { ...demo, since, messenger, tools, propose, fresh, texts };
}

describe("the rules of a preview", () => {
  const v = (preview_since: string | null) => ({ preview_since });

  it("a normal site is no preview: no end, no window, never over", () => {
    expect(isPreview(v(null))).toBe(false);
    expect(previewEndsAt(v(null))).toBeNull();
    expect(previewWindow(v(null))).toBeNull();
    expect(previewOver(v(null), T0)).toBe(false);
    expect(previewDaysLeft(v(null), T0)).toBeNull();
  });

  it("lasts 14 days from the moment it began, to the millisecond", () => {
    const p = v("2026-12-01T10:00:00.000Z");
    expect([PREVIEW_DAYS, PREVIEW_CHANGE_LIMIT, PREVIEW_SOON_DAYS, PREVIEW_LAST_DAYS]).toEqual([14, 20, 3, 1]);
    expect(isPreview(p)).toBe(true);
    expect(previewEndsAt(p)).toBe("2026-12-15T10:00:00.000Z");
    expect(previewWindow(p)).toEqual({ from: "2026-12-01T10:00:00.000Z", to: "2026-12-15T10:00:00.000Z" });
    expect(previewOver(p, new Date("2026-12-15T09:59:59.999Z"))).toBe(false);
    expect(previewOver(p, new Date("2026-12-15T10:00:00.000Z"))).toBe(true);
  });

  it("counts the days left rounded up, and 0 once it is over", () => {
    const p = v("2026-12-01T10:00:00.000Z");
    expect(previewDaysLeft(p, new Date("2026-12-01T10:00:00.000Z"))).toBe(14);
    expect(previewDaysLeft(p, new Date("2026-12-05T09:00:00.000Z"))).toBe(11); // 10 days and an hour
    expect(previewDaysLeft(p, new Date("2026-12-15T09:00:00.000Z"))).toBe(1);
    expect(previewDaysLeft(p, new Date("2026-12-15T10:00:00.000Z"))).toBe(0);
    expect(previewDaysLeft(p, new Date("2027-02-01T10:00:00.000Z"))).toBe(0);
  });
});

describe("the preview's change limit", () => {
  const since = iso(-5);
  const window = { from: since, to: iso(9) };

  it("is 20 changes over the whole preview, with billing off or on, and nothing at all once the preview is over", () => {
    const venue = { change_limit: null, preview_since: since };
    for (const config of [undefined, { billingEnabled: false, trialChangeLimit: 20 }, { billingEnabled: true, trialChangeLimit: 20 }]) {
      expect(effectiveLimit(venue, config, T0)).toEqual({ kind: "preview", limit: 20, window });
      expect(effectiveLimit(venue, config, new Date(Date.parse(window.to)))).toEqual({ kind: "preview", limit: 0, window });
    }
    expect(effectiveLimit(venue, undefined)).toEqual({ kind: "preview", limit: 20, window }); // no clock: the open preview's number
  });

  it("gives way to the venue's own change_limit, and comes before a free trial", () => {
    expect(effectiveLimit({ change_limit: 5, preview_since: since }, undefined, T0)).toEqual({ kind: "override", limit: 5, window: null });
    const trialing = { change_limit: null, preview_since: since, billing_status: "trialing" as const, trial_started_at: iso(-5), trial_ends_at: iso(9), stripe_subscription_id: null };
    expect(effectiveLimit(trialing, { billingEnabled: true, trialChangeLimit: 20 }, T0).kind).toBe("preview");
    expect(effectiveLimit({ ...trialing, preview_since: null }, { billingEnabled: true, trialChangeLimit: 20 }, T0).kind).toBe("trial");
  });

  it("counts from the start of the preview, across the month's end, and never undo or automatic sets", async () => {
    const at = new Date("2026-12-05T09:00:00.000Z");
    const s = await setup({ daysAgo: 25 }); // began on 26 November, read on 5 December
    await applied(s.store, s.venue.id, iso(-24)); // November
    await applied(s.store, s.venue.id, iso(-18)); // December
    await applied(s.store, s.venue.id, iso(-18), "undo");
    await applied(s.store, s.venue.id, iso(-18), "auto");
    expect(await changeUsage(s.store, await s.fresh(), at)).toMatchObject({ used: 2, limit: 20, reached: false, kind: "preview", resets_on: "2026-12-10" });
    expect(await usageLine(s.store, s.venue.id, at, "bg")).toBe("Промени в прегледа: 2/20");
    expect(await usageLine(s.store, s.venue.id, at, "en")).toBe("Changes in your preview: 2/20");
  });

  it("takes the 20th change and refuses the 21st with the go-live line; undo still works", async () => {
    const s = await setup({ used: 19 });
    expect((await s.propose()).status).toBe("proposed");
    await s.store.updateChangeSet((await s.store.listChangeSets(s.venue.id, { status: ["proposed"] }))[0].id, { status: "cancelled" });
    expect(await applied(s.store, s.venue.id, iso(-1))).not.toBe("limited"); // the 20th
    const r = await s.propose(3.3);
    const line = copy("bg").previewLimitReached(20, copy("bg").goLiveAsk);
    expect(r.error).toContain("This site is a preview and takes no more changes (20 used)");
    expect(r.error).toContain(line);
    expect(line).toBe("Използвахте всички 20 промени от прегледа, затова новите промени чакат сайтът да стане истински. Отмяната работи. За да стане сайтът истински, напишете ми /live.");
    expect(await limitReachedLine(s.store, s.venue.id, T0, "en")).toBe("You've used all 20 changes of the preview, so new changes wait until the site is live. Undo still works. To put the site live, write /live to me.");
    expect(await applied(s.store, s.venue.id, iso(0))).toBe("limited"); // the store's own stop, whoever asks
    const last = (await s.store.listChangeSets(s.venue.id, { status: ["applied"] }))[0];
    expect((await call(s.tools, "undo", { change_set_id: last.id })).status).toBe("proposed");
  });

  it("stops an owner's ✅ on an earlier proposal with the same line", async () => {
    const s = await setup({ used: 19 });
    const a = await s.propose();
    await applied(s.store, s.venue.id, iso(-1)); // another change lands meanwhile: 20 of 20
    const r = await handleDecision({ store: s.store, messenger: s.messenger, now: () => T0 }, OWNER, "apply", a.change_set_id as string);
    expect(r.toast).toBe(copy("bg").previewLimitReached(20, copy("bg").goLiveAsk));
    expect((await s.store.getChangeSet(a.change_set_id as string)).status).toBe("cancelled");
  });

  it("with billing on the line sends the owner to the plan page", async () => {
    const s = await setup({ used: 20, billing: true });
    const link = billingUrl(BILLING, "agala");
    expect(goLiveLine(BILLING, "agala", "en")).toBe(`To put the site live, choose a plan: ${link}`);
    expect((await s.propose()).error).toContain(copy("bg").previewLimitReached(20, copy("bg").goLivePlan(link)));
  });

  it("marking a dish sold out is never stopped by the preview", async () => {
    const s = await setup({ used: 20 });
    const r = await call(s.tools, "propose_changes", { summary_bg: "Свърши", summary_en: "Sold out", changes: [{ op: "set_sold_out", item_id: s.items.Cappuccino.id, until: null }] });
    expect(r.status).toBe("applied");
  });

  it("a preview that ran out takes no new change, even with changes left, and says the preview ended", async () => {
    const s = await setup({ daysAgo: 31, used: 2 });
    expect(await changeUsage(s.store, await s.fresh(), T0)).toMatchObject({ used: 2, limit: 0, reached: true, kind: "preview" });
    const r = await s.propose();
    const line = copy("bg").previewEndedRefusal(copy("bg").goLiveAsk);
    expect(r.error).toContain(line);
    expect(line).toBe("Прегледът на сайта ви приключи, затова не приемам нови промени. Всичко е запазено. За да стане сайтът истински, напишете ми /live.");
    expect(copy("en").previewEndedRefusal(copy("en").goLiveAsk)).toBe("Your site preview has ended, so I'm not taking new changes. Everything is saved. To put the site live, write /live to me.");
    expect(await applied(s.store, s.venue.id, iso(0))).toBe("limited");
  });

  it("is gone the moment the site goes live", async () => {
    const s = await setup({ used: 20 });
    expect((await s.propose()).error).toBeDefined();
    await s.store.endPreview(s.venue.id);
    expect(await changeUsage(s.store, await s.fresh(), T0)).toMatchObject({ limit: null, kind: "none" });
    expect((await s.propose()).status).toBe("proposed");
  });

  it("never touches social media: with billing on a preview venue has every feature", async () => {
    const s = await setup({ daysAgo: 31, billing: true });
    const venue = await s.fresh();
    expect(venue.billing_status).toBeNull();
    for (const f of ["site", "social", "comments", "boost"] as const) expect(entitlement(venue, f, T0, BILLING)).toEqual({ ok: true });
  });
});

describe("publishing a site as a preview", () => {
  async function draft(store: InMemoryStore) {
    const { venue } = await createDraft(store, BUILD_TEMPLATE, T0);
    await updateDraft(store, venue, { name: "Кафе Преглед", slug: "kafe-pregled", address: "ул. Пример 1", categories: [{ key: "c", name_bg: "Кафе", name_en: "Coffee", items: [{ key: "e", name_bg: "Еспресо", name_en: "Espresso", desc_bg: "", desc_en: "", price_eur: 2.5, allergens: [], image_media_id: null }] }] });
    return store.getVenue(venue.id);
  }

  it("publishDraft with preview marks the site in the write that puts it live; without it the site is a normal site", async () => {
    const { store } = await makeDemo();
    const live = (await publishDraft(store, await draft(store), T0, { chat: true, preview: true })).venue;
    expect(live).toMatchObject({ status: "live", created_via: "chat", preview_since: T0.toISOString(), preview_reminder_sent: null, billing_status: null, trial_ends_at: null, deploy: null });
    const { store: other } = await makeDemo();
    const normal = (await publishDraft(other, await draft(other), T0, { chat: true })).venue;
    expect(normal).toMatchObject({ status: "live", preview_since: null });
  });

  it("the public feed never says a site is a preview", async () => {
    const s = await setup();
    const pub = publicSiteState(await s.store.getSite(s.venue.id)) as unknown as { venue: Record<string, unknown> };
    expect(pub.venue).not.toHaveProperty("preview_since");
    expect(pub.venue).not.toHaveProperty("preview_reminder_sent");
    expect(JSON.stringify(pub)).not.toContain("preview_since");
  });

  it("a preview gets no project of its own: startDeploy skips it until it is live", async () => {
    const s = await setup();
    const deployer = new FakeDeployer();
    const logs: string[] = [];
    const d = { store: s.store, deployer, feedUrlFor: (slug: string) => `${BASE}/api/site/${slug}`, now: () => T0, log: (l: string) => logs.push(l) };
    await startDeploy(d, s.venue.id);
    expect(deployer.projects.size).toBe(0);
    expect((await s.fresh()).deploy).toBeNull();
    expect(logs).toEqual(["[deploy] agala: preview, skipped"]);
    await s.store.endPreview(s.venue.id);
    await startDeploy(d, s.venue.id);
    expect((await s.fresh()).deploy?.status).toBe("building");
  });

  it("the dashboard shows the days left and the preview's count, then that it ended", async () => {
    const s = await setup({ used: 3 });
    const o = await adminOverview(s.store, await s.fresh(), T0, BASE);
    expect(o.preview).toEqual({ days_left: 9, ends_at: iso(9), over: false });
    expect(o.changes_this_month).toEqual({ used: 3, limit: 20, preview: true });
    const late = await adminOverview(s.store, await s.fresh(), new Date(T0.getTime() + 10 * DAY), BASE);
    expect(late.preview).toMatchObject({ days_left: 0, over: true });
    expect(late.changes_this_month).toEqual({ used: 20, limit: 20, preview: true });
    const normal = await setup({ preview: false });
    const plain = await adminOverview(normal.store, await normal.fresh(), T0, BASE);
    expect(plain.preview).toBeNull();
    expect(plain.changes_this_month).toEqual({ used: 0, limit: null });
  });
});

describe("a site built in the chat", () => {
  const CHAT = "tg:7001";

  /** Answers the builder's questions from a fresh chat; `build()` runs the queued build. */
  async function chatBuild(o: { bd?: Partial<BuildDeps>; billing?: boolean; part?: "1" | "2" | "3" } = {}) {
    const demo = await makeDemo();
    const { store } = demo;
    if (o.billing) store.billingConfig = BILLING;
    const messenger = new FakeMessenger();
    const runs: RunRequest[] = [];
    const queued: [string, string][] = [];
    const deployed: string[] = [];
    const bd: BuildDeps = { store, messenger, client: null, model: "claude-haiku-5-5", baseUrl: BASE, now: () => T0, startDeploy: (id) => void deployed.push(id), ...o.bd };
    const d: BotDeps = {
      token: "t", store, messenger, baseUrl: BASE, now: () => T0, startRun: (r) => runs.push(r), transcribe: null,
      download: async () => ({ bytes: new Uint8Array([1]), contentType: "image/jpeg" }),
      builder: { createDraft: async (t) => (await createDraft(store, BUILD_TEMPLATE, t)).venue, startBuild: (venueId, chatRef) => void queued.push([venueId, chatRef]), maxPerDay: 50, askPart: o.part !== undefined },
    };
    const say = (text: string) => handleInbound(d, { chatRef: CHAT, kind: "text", text, langHint: "bg" });
    await say("/start NEW");
    if (o.part) await say(o.part);
    await say("Кафене Ъгъла");
    if (o.part !== "2") {
      for (const a of ["кафене", "ул. Раковски 5, София", "пон-пет 8-18", "0887 654 321", "Домашни сладкиши и тишина.", "Капучино 3,20", "готово", "готово"]) await say(a);
    }
    for (const [venueId, chatRef] of queued.splice(0)) await buildSite(bd, venueId, chatRef);
    const venue = await store.getVenue((await store.findMember(CHAT))!.venue_id);
    const texts = () => messenger.sent.filter((s) => s.chatRef === CHAT).map((s) => s.text);
    return { store, messenger, venue, texts, deployed, d, say };
  }

  it("is a preview from the start, and the owner is told what that means and how it goes live", async () => {
    const t = await chatBuild();
    expect(t.venue).toMatchObject({ status: "live", created_via: "chat", slug: "kafene-agala", preview_since: T0.toISOString(), billing_status: null });
    const ready = t.texts().at(-1) as string;
    expect(ready).toContain(`${BASE}/kafene-agala`);
    expect(ready).toContain(builderCopy("bg").previewNote(14, 20, copy("bg").goLiveAsk));
    expect(builderCopy("bg").previewNote(14, 20, copy("bg").goLiveAsk)).toBe("Засега това е преглед: всеки с линка може да го отвори, на него има лента „Преглед“, а Google още не го показва. Остава 14 дни и можете да направите до 20 промени. За да стане сайтът истински, напишете ми /live.");
    expect(builderCopy("en").previewNote(14, 20, copy("en").goLiveAsk)).toBe('For now this is a preview: anyone with the link can open it, it carries a "Preview" bar, and Google does not show it yet. It stays for 14 days and you can make up to 20 changes. To put the site live, write /live to me.');
    expect(t.deployed).toEqual([]); // no project of its own while it is a preview
  });

  it("with billing on the ready message links the plan page, and no free trial is started", async () => {
    const t = await chatBuild({ billing: true });
    expect(t.texts().at(-1)).toContain(copy("bg").goLivePlan(`${BASE}/billing/kafene-agala`));
    expect(t.venue).toMatchObject({ billing_status: null, trial_started_at: null });
  });

  it("with CHAT_BUILDER_PREVIEW off it is a normal site, published like a wizard site", async () => {
    const t = await chatBuild({ bd: { preview: false } });
    expect(t.venue).toMatchObject({ status: "live", preview_since: null });
    expect(t.texts().at(-1)).not.toContain("преглед");
    expect(t.deployed).toEqual([t.venue.id]);
  });

  describe("social media is free for now", () => {
    const trial = (store: InMemoryStore, seen: string[]) => async (venue: Venue) => {
      seen.push(venue.id);
      await afterVenueCreated(venue, { store, config: { billingEnabled: true, trialDays: 14 }, now: () => T0 });
    };

    it("social media only, free: the venue is created without a trial, so billing never limits or pauses it", async () => {
      const t = await chatBuild({ part: "2", billing: true });
      expect(t.venue).toMatchObject({ status: "live", site_mode: "none", created_via: "chat", billing_status: null, trial_ends_at: null, preview_since: null });
      for (const f of ["social", "comments", "boost"] as const) expect(entitlement(t.venue, f, new Date(T0.getTime() + 400 * DAY), BILLING)).toEqual({ ok: true });
    });

    it("social media only, not free (CHAT_SOCIAL_FREE=false): the normal free trial starts", async () => {
      const seen: string[] = [];
      const t = await chatBuildWith(seen);
      expect(t.venue).toMatchObject({ site_mode: "none", billing_status: "trialing", trial_started_at: T0.toISOString(), trial_ends_at: iso(14) });
      expect(seen).toEqual([t.venue.id]);
    });

    /** A build whose billing hook (CHAT_SOCIAL_FREE=false) starts the trial on the build's own store. */
    async function chatBuildWith(seen: string[], part: "2" | "3" = "2") {
      const demo = await makeDemo();
      const { store } = demo;
      store.billingConfig = BILLING;
      const messenger = new FakeMessenger();
      const queued: [string, string][] = [];
      const bd: BuildDeps = { store, messenger, client: null, model: "claude-haiku-5-5", baseUrl: BASE, now: () => T0, afterCreated: trial(store, seen) };
      const d: BotDeps = {
        token: "t", store, messenger, baseUrl: BASE, now: () => T0, startRun: () => {}, transcribe: null,
        download: async () => ({ bytes: new Uint8Array([1]), contentType: "image/jpeg" }),
        builder: { createDraft: async (t) => (await createDraft(store, BUILD_TEMPLATE, t)).venue, startBuild: (venueId, chatRef) => void queued.push([venueId, chatRef]), maxPerDay: 50, askPart: true },
      };
      const say = (text: string) => handleInbound(d, { chatRef: CHAT, kind: "text", text, langHint: "bg" });
      for (const a of ["/start NEW", part, "Кафене Ъгъла"]) await say(a);
      if (part === "3") for (const a of ["кафене", "ул. Раковски 5, София", "пон-пет 8-18", "0887 654 321", "Домашни сладкиши и тишина.", "Капучино 3,20", "готово", "готово"]) await say(a);
      for (const [venueId, chatRef] of queued.splice(0)) await buildSite(bd, venueId, chatRef);
      return { store, venue: await store.getVenue((await store.findMember(CHAT))!.venue_id) };
    }

    it("website and social media, free: a preview site, no trial, every social feature open", async () => {
      const t = await chatBuild({ part: "3", billing: true });
      expect(t.venue).toMatchObject({ site_mode: "claudia", preview_since: T0.toISOString(), billing_status: null });
      for (const f of ["site", "social", "comments", "boost"] as const) expect(entitlement(t.venue, f, T0, BILLING)).toEqual({ ok: true });
    });

    it("website and social media, not free: the site is still a preview and the social part follows the trial", async () => {
      const seen: string[] = [];
      const t = await chatBuildWith(seen, "3");
      expect(t.venue).toMatchObject({ site_mode: "claudia", preview_since: T0.toISOString(), billing_status: "trialing", trial_ends_at: iso(14) });
      expect(seen).toEqual([t.venue.id]);
      expect(effectiveLimit(t.venue, BILLING, T0).kind).toBe("preview"); // the site's changes follow the preview, not the trial
    });

    it("a website alone never starts the social trial, even when social media is not free", async () => {
      const seen: string[] = [];
      const demo = await makeDemo();
      const t = await chatBuild({ part: "1", billing: true, bd: { afterCreated: trial(demo.store, seen) } });
      expect(t.venue).toMatchObject({ site_mode: "claudia", preview_since: T0.toISOString(), billing_status: null });
      expect(seen).toEqual([]);
    });
  });
});

describe("/live", () => {
  async function bot(o: Parameters<typeof setup>[0] = {}) {
    const s = await setup(o);
    const asked: string[] = [];
    let now = T0;
    const d: BotDeps = {
      token: "t", store: s.store, messenger: s.messenger, baseUrl: BASE, now: () => now, startRun: () => {}, transcribe: null,
      download: async () => ({ bytes: new Uint8Array([1]), contentType: "image/jpeg" }),
      onLiveAsked: (venue) => void asked.push(venue.slug),
    };
    const say = (text: string, chatRef = OWNER) => handleInbound(d, { chatRef, kind: "text", text });
    return { ...s, d, asked, say, later: (ms: number) => void (now = new Date(now.getTime() + ms)) };
  }

  it("with billing off: the operator is told once a day and the owner hears that it was passed on", async () => {
    const t = await bot();
    await t.say("/live");
    expect(t.texts().at(-1)).toBe("Разбрано. Предадох на екипа на Claudia, че искате сайтът да стане истински. Ще ви пишем тук.");
    expect(t.asked).toEqual(["agala"]);
    await t.say("/live");
    expect(t.asked).toEqual(["agala"]); // asked again the same day: the owner gets the answer, the operator no second note
    expect(t.texts()).toHaveLength(2);
    t.later(DAY + 1);
    await t.say("/live");
    expect(t.asked).toEqual(["agala", "agala"]);
    expect((await t.fresh()).preview_since).toBe(t.since); // asking changes nothing by itself
  });

  it("with billing on: the owner gets the plan page, nobody else is told", async () => {
    const t = await bot({ billing: true });
    await t.say("/live");
    expect(t.texts().at(-1)).toBe(`За да стане сайтът истински, изберете план: ${BASE}/billing/agala`);
    expect(t.asked).toEqual([]);
  });

  it("only the owner may ask; staff are told so in their language", async () => {
    const t = await bot();
    await t.say("/live", STAFF);
    expect(t.texts(STAFF).at(-1)).toBe("Only the owner can put the site live.");
    expect(t.asked).toEqual([]);
  });

  it("a site that is not a preview is already live; a venue without a website has nothing to put live", async () => {
    const t = await bot({ preview: false });
    await t.say("/live");
    expect(t.texts().at(-1)).toBe(`Сайтът ви вече е истински: ${BASE}/agala`);
    await t.store.updateVenue(t.venue.id, { site_mode: "none" });
    await t.say("/live");
    expect(t.texts().at(-1)).toBe("Към този чат няма сайт в преглед.");
    expect(t.asked).toEqual([]);
  });

  it("a chat with no venue gets the no-access line, like for any known command", async () => {
    const t = await bot();
    await t.say("/live", "tg:9999");
    expect(t.texts("tg:9999")).toEqual(["This bot manages one venue's website. Send /start <code> with the code you received from us."]);
    expect(t.asked).toEqual([]);
  });
});

describe("going live", () => {
  it("goLive ends the preview once, tells every owner in their language and starts the site's own project", async () => {
    const s = await setup();
    await s.store.upsertMember({ venue_id: s.venue.id, chat_ref: "tg:1003", role: "owner", lang: "en" });
    const started: string[] = [];
    const d = { store: s.store, messenger: s.messenger, baseUrl: BASE, startDeploy: (id: string) => void started.push(id) };
    expect(await goLive(d, s.venue.id)).toBe(true);
    expect(await s.fresh()).toMatchObject({ preview_since: null, preview_reminder_sent: null, status: "live" });
    expect(s.texts()).toEqual([`Сайтът ви вече е истински: ${BASE}/agala\nЛентата „преглед“ я няма и търсачките могат да го намират.`]);
    expect(s.texts("tg:1003")).toEqual([`Your site is live now: ${BASE}/agala\nThe preview bar is gone and search engines can find it.`]);
    expect(s.texts(STAFF)).toEqual([]);
    expect(s.messenger.sent.every((m) => m.proactive)).toBe(true);
    expect(started).toEqual([s.venue.id]);
    expect(await goLive(d, s.venue.id)).toBe(false); // already live: nothing is said or started twice
    expect(s.messenger.sent).toHaveLength(2);
    expect(started).toHaveLength(1);
  });

  it("goLive on a site that never was a preview does nothing; announceLive never throws", async () => {
    const s = await setup({ preview: false });
    expect(await goLive({ store: s.store, messenger: s.messenger, baseUrl: BASE }, s.venue.id)).toBe(false);
    expect(s.messenger.sent).toEqual([]);
    await expect(announceLive({ store: s.store, messenger: null, baseUrl: BASE, startDeploy: () => { throw new Error("boom"); } }, s.venue.id)).resolves.toBeUndefined();
    await expect(announceLive({ store: s.store, messenger: s.messenger, baseUrl: BASE }, "00000000-0000-0000-0000-000000000000")).resolves.toBeUndefined();
  });

  describe("by paying (the Stripe webhook)", () => {
    const prices = { admin: "price_admin", social: "price_social", both: "price_both", websiteSetup: "price_setup" };
    async function pay(status: StripeSubscription["status"], eventId = "evt_1") {
      const s = await setup({ used: 20, billing: true });
      await s.store.updateVenue(s.venue.id, { stripe_customer_id: "cus_1" });
      const live: string[] = [];
      const subscription: StripeSubscription = { id: "sub_1", status, customer: "cus_1", metadata: {}, items: { data: [{ price: { id: "price_admin" } }] } };
      const stripe = { subscriptions: { retrieve: async () => subscription } } as unknown as StripeLike;
      const session = { id: "cs_1", mode: "subscription", customer: "cus_1", subscription: "sub_1", client_reference_id: s.venue.id, payment_status: "paid", metadata: { venue_id: s.venue.id, plan: "admin", setup_fee: "0" } };
      const ctx = { config: { stripePrices: prices }, stripe, now: () => T0, onLive: async (id: string) => void live.push(id) };
      const send = (id = eventId) => applyStripeEvent(s.store, { id, type: "checkout.session.completed", data: { object: session } }, ctx);
      return { ...s, live, send };
    }

    it("an active subscription ends the preview, tells the server once, and the plan's own limit takes over", async () => {
      const t = await pay("active");
      expect((await t.propose()).error).toContain("takes no more changes");
      expect(await t.send()).toBe("applied");
      expect(await t.fresh()).toMatchObject({ plan: "admin", billing_status: "active", stripe_subscription_id: "sub_1", preview_since: null });
      expect(t.live).toEqual([t.venue.id]);
      expect(await changeUsage(t.store, await t.fresh(), T0)).toMatchObject({ kind: "plan", limit: 40 });
      expect((await t.propose()).status).toBe("proposed");
      expect(await t.send()).toBe("duplicate");
      expect(await t.send("evt_2")).toBe("applied"); // a second event about the same subscription: nothing to end, nobody told twice
      expect(t.live).toHaveLength(1);
    });

    it("a subscription in Stripe's own trial counts as paying; a failed first payment does not", async () => {
      const trialing = await pay("trialing");
      await trialing.send();
      expect((await trialing.fresh()).preview_since).toBeNull();
      const incomplete = await pay("incomplete");
      await incomplete.send();
      expect((await incomplete.fresh()).preview_since).toBe(incomplete.since);
      expect(incomplete.live).toEqual([]);
      const pastDue = await pay("past_due");
      await pastDue.send();
      expect(await pastDue.fresh()).toMatchObject({ billing_status: "past_due", preview_since: pastDue.since });
    });
  });
});

describe("the preview's reminders", () => {
  const v = (daysAgo: number, sent: Venue["preview_reminder_sent"] = null, status: Venue["status"] = "live") => ({ status, preview_since: iso(-daysAgo), preview_reminder_sent: sent });

  it("are due 3 days before the end, the day before, and when it is over", () => {
    expect(duePreviewReminder(v(5), T0)).toBeNull();
    expect(duePreviewReminder(v(10.9), T0)).toBeNull();
    expect(duePreviewReminder(v(11), T0)).toBe("soon");
    expect(duePreviewReminder(v(12.9), T0)).toBe("soon");
    expect(duePreviewReminder(v(11, "soon"), T0)).toBeNull();
    // The last day: due whether or not "soon" went out (the tick's one-time claim sends it once).
    expect(duePreviewReminder(v(13, "soon"), T0)).toBe("tomorrow");
    expect(duePreviewReminder(v(13.9), T0)).toBe("tomorrow");
    expect(duePreviewReminder(v(14), T0)).toBe("ended");
    expect(duePreviewReminder(v(45, "soon"), T0)).toBe("ended");
    expect(duePreviewReminder(v(45, "ended"), T0)).toBeNull();
    expect(duePreviewReminder({ status: "live", preview_since: null, preview_reminder_sent: null }, T0)).toBeNull();
    expect(duePreviewReminder(v(45, null, "draft"), T0)).toBeNull();
  });

  it("the tick tells the owner once 3 days before, once the day before, then once that it ended, with billing off", async () => {
    const s = await setup({ daysAgo: 11.5 });
    const tick = (now: Date) => runTick({ store: s.store, messenger: s.messenger, now });
    expect((await tick(T0)).preview_reminders).toBe(1);
    expect(s.texts()).toEqual(["Прегледът на сайта ви свършва след 3 дни, на 23 декември. След това страницата се скрива, а всичко се пази още 90 дни. За да стане сайтът истински, напишете ми /live."]);
    expect(s.messenger.sent[0].proactive).toBe(true);
    expect(s.texts(STAFF)).toEqual([]);
    expect((await tick(T0)).preview_reminders).toBeUndefined();
    expect((await tick(new Date(T0.getTime() + DAY))).preview_reminders).toBeUndefined(); // 1.5 days left: not the last day yet
    // The day before (22 December 23:14 in Sofia; the preview ends on the 23rd at 23:00): once, however many ticks run in that day.
    const dayBefore = new Date(T0.getTime() + 1.51 * DAY);
    expect((await tick(dayBefore)).preview_reminders).toBe(1);
    expect(s.texts().at(-1)).toBe("Прегледът на сайта ви свършва утре, на 23 декември. След това страницата се скрива, а всичко се пази още 90 дни. За да стане сайтът истински, напишете ми /live.");
    expect((await tick(dayBefore)).preview_reminders).toBeUndefined();
    // The same day as the end: still nothing new.
    expect((await tick(new Date(T0.getTime() + 2.4 * DAY))).preview_reminders).toBeUndefined();
    expect(s.texts()).toHaveLength(2);
    const after = new Date(T0.getTime() + 3 * DAY);
    expect((await tick(after)).preview_reminders).toBe(1);
    expect(s.texts().at(-1)).toBe("Прегледът на сайта ви приключи и страницата е скрита засега. Всичко се пази 90 дни. За да стане сайтът истински, напишете ми /live.");
    expect((await tick(new Date(after.getTime() + 10 * DAY))).preview_reminders).toBeUndefined();
    expect(s.texts()).toHaveLength(3);
    expect((await s.fresh()).preview_reminder_sent).toBe("ended");
  });

  it("a preview first seen on its last day gets the day-before reminder alone, saying \"today\" when the end is the same day", async () => {
    const s = await setup({ daysAgo: 13.9 }); // ends in 2.4 hours, today in Sofia
    expect(await sendPreviewReminders({ store: s.store, messenger: s.messenger }, T0)).toBe(1);
    expect(s.texts()).toEqual(["Прегледът на сайта ви свършва днес, на 21 декември. След това страницата се скрива, а всичко се пази още 90 дни. За да стане сайтът истински, напишете ми /live."]);
    expect(await sendPreviewReminders({ store: s.store, messenger: s.messenger }, T0)).toBe(0);
    // Made a preview again by the operator: a new preview, so its reminders start over.
    await s.store.updateVenue(s.venue.id, { preview_since: iso(-13.5), preview_reminder_sent: null });
    expect(await sendPreviewReminders({ store: s.store, messenger: s.messenger }, T0)).toBe(1);
    expect(s.texts()).toHaveLength(2);
  });

  it("with billing on the reminders carry the plan page, in English for an English owner", async () => {
    const s = await setup({ daysAgo: 12.5, billing: true });
    await s.store.setMemberLang(s.venue.id, OWNER, "en");
    expect(await sendPreviewReminders({ store: s.store, messenger: s.messenger }, T0)).toBe(1);
    expect(s.texts()).toEqual([`Your site preview ends in 2 days, on 22 December. After that the page is hidden, and everything is kept for 90 more days. To put the site live, choose a plan: ${BASE}/billing/agala`]);
    expect(await sendPreviewReminders({ store: s.store, messenger: s.messenger }, new Date(T0.getTime() + 0.51 * DAY))).toBe(1);
    expect(s.texts().at(-1)).toBe(`Your site preview ends tomorrow, on 22 December. After that the page is hidden, and everything is kept for 90 more days. To put the site live, choose a plan: ${BASE}/billing/agala`);
  });

  it("a venue with no owner in a chat is not marked, so a later tick tries again; a site that went live gets nothing", async () => {
    const s = await setup({ daysAgo: 31 });
    await s.store.removeMember(s.venue.id, OWNER);
    expect(await sendPreviewReminders({ store: s.store, messenger: s.messenger }, T0)).toBe(0);
    expect((await s.fresh()).preview_reminder_sent).toBeNull();
    expect(await sendPreviewReminders({ store: s.store, messenger: null }, T0)).toBe(0);
    await s.store.upsertMember({ venue_id: s.venue.id, chat_ref: OWNER, role: "owner", lang: "bg" });
    expect(await sendPreviewReminders({ store: s.store, messenger: s.messenger }, T0)).toBe(1);
    const live = await setup({ daysAgo: 31 });
    await live.store.endPreview(live.venue.id);
    expect(await sendPreviewReminders({ store: live.store, messenger: live.messenger }, T0)).toBe(0);
  });
});

describe("the database", () => {
  const MIGRATION = "supabase/migrations/2026-12-20-chat-built-sites.sql";
  it.each(["supabase/schema.sql", MIGRATION])("%s adds the preview columns and the reminder check", (file) => {
    const sql = readFileSync(file, "utf8");
    expect(sql).toContain("alter table public.venues add column if not exists preview_since timestamptz;");
    expect(sql).toContain("alter table public.venues add column if not exists preview_reminder_sent text;");
    expect(sql).toContain("check (preview_reminder_sent is null or preview_reminder_sent in ('soon', 'ended'))");
    expect(sql).toContain("check (created_via in ('operator', 'wizard', 'start', 'chat'))");
  });
});
