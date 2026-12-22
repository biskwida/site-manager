// test/campaigns.test.ts — campaigns: which date is brought up when, the checks on the model's answer, the proposal, what one ✅ sets
// up, how it stops, how it ends, the report, and the chat tools.
import { describe, expect, it } from "vitest";
import { makeTools } from "@/src/agent/tools";
import { runTurn } from "@/src/agent/run";
import { handleDecision } from "@/src/bot/approvals";
import { occasionToPropose, upcomingOccasions } from "@/src/campaigns/occasions";
import { offerAllergens, separatePrice, type CampaignContent } from "@/src/campaigns/package";
import { reportText, resultOf } from "@/src/campaigns/report";
import { runCampaigns } from "@/src/campaigns/run";
import { settleOpenCampaigns } from "@/src/campaigns/settle";
import { parseCampaign, pastLine, writerSystemPrompt, writerUserText, type WriterContext, type WrittenCampaign } from "@/src/campaigns/writer";
import { visibleItems } from "@/src/domain/effective";
import { countsTowardLimit } from "@/src/domain/limits";
import type { SocialPostRow } from "@/src/domain/types";
import { adminAction, type AdminActionName } from "@/src/server/admin";
import { runPostIdeas } from "@/src/social/post-ideas/run";
import { runTick } from "@/src/tick";
import { connectedVenue } from "./comments-helpers";
import { call } from "./tool-call";

const Z = (s: string) => new Date(s);
const dashboard = (v: Pick<Awaited<ReturnType<typeof connectedVenue>>, "store" | "messenger" | "venue">, setId: string, action: AdminActionName, now: Date) =>
  adminAction({ store: v.store, messenger: v.messenger, now: () => now, baseUrl: "https://x.example" }, v.venue, action, setId);
/** 22 Jan 2027, 12:00 in Sofia: Valentine's Day (from 10 Feb) is 19 days away. */
const NOON = Z("2027-01-22T10:00:00.000Z");
const cafe = { business_type: "cafe" as const, tz: "Europe/Sofia" };

describe("occasions", () => {
  it("lists the dates of a venue's kind and country, across the new year", () => {
    expect(upcomingOccasions(cafe, "2026-12-22", 90).map((o) => `${o.occasion.key} ${o.starts_on}`)).toEqual(["ivanovden 2027-01-07", "valentines 2027-02-10", "baba-marta 2027-03-01", "womens-day 2027-03-06"]);
    expect(upcomingOccasions({ business_type: "bar", tz: "Europe/Berlin" }, "2026-12-22", 90).map((o) => o.occasion.key)).toEqual(["new-year", "valentines"]);
    expect(upcomingOccasions(cafe, "2027-04-20", 10).map((o) => [o.starts_on, o.ends_on])).toEqual([["2027-04-26", "2027-05-03"]]); // Easter 2 May 2027
  });
  it("opens 21 days before and closes 7 days before", () => {
    const key = (day: string) => occasionToPropose(cafe, day, () => false)?.occasion.key ?? null;
    expect(key("2027-01-19")).toBeNull();
    expect(key("2027-01-20")).toBe("valentines");
    expect(key("2027-02-03")).toBe("valentines");
    expect(key("2027-02-04")).toBeNull();
  });
  it("holds a minor date back when a major one opens within two weeks, and puts the major one first", () => {
    const bar = { business_type: "bar" as const, tz: "Europe/Sofia" };
    expect(occasionToPropose(bar, "2027-01-12", () => false)).toBeNull(); // Trifon Zarezan is open, Valentine's opens on the 20th
    expect(occasionToPropose(bar, "2027-01-21", () => false)?.occasion.key).toBe("valentines");
    expect(occasionToPropose(bar, "2027-01-21", (o) => o.occasion.key === "valentines")?.occasion.key).toBe("trifon-zarezan");
  });
});

/** A venue with two dishes the fake writer combines, and the deps of the tick. */
async function campaignVenue(opts: { facebook?: boolean; instagram?: boolean; now?: () => Date } = {}) {
  const v = await connectedVenue({ now: () => NOON, ...opts });
  // Meta fetches pictures by a public address; the memory store has none.
  const save = v.raw.saveMedia.bind(v.raw);
  v.raw.saveMedia = async (...a) => {
    const m = await save(...a);
    return { ...m, public_url: `https://media.example/${m.id}.jpg` };
  };
  const site = await v.store.getSite(v.venue.id);
  const [a, b] = site.items.filter((i) => i.active && !i.is_special && !i.sold_out_until);
  const sum = Math.round((a.price_eur + b.price_eur) * 100) / 100;
  const written: WrittenCampaign = {
    offer: { name_bg: "Закуска за двама", name_en: "Breakfast for two", desc_bg: "Двете ни любими", desc_en: "Our two favourites", price_eur: Math.floor(sum * 9) / 10, items: [{ item_id: a.id, quantity: 1 }, { item_id: b.id, quantity: 1 }], allergens: [] },
    banner: { bg: "Закуска за двама до 14 февруари", en: "Breakfast for two until 14 February" },
    posts: [
      { date: "2027-02-10", time: "10:00", format: "post", headline: "Закуска за двама", kicker: "10–14 февруари", caption: "Елате двама.", photo_media_id: null },
      { date: "2027-02-14", time: "09:00", format: "story", headline: "Последен ден", kicker: null, caption: "Днес е последният ден.", photo_media_id: null },
    ],
    pitch: "Празникът е в неделя.",
  };
  const contexts: WriterContext[] = [];
  const deps = (now: Date) => ({ store: v.store, messenger: v.messenger, now, write: async (c: WriterContext) => (contexts.push(c), written), render: async () => new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), log: (s: string) => v.logs.push(s) });
  const tap = (setId: string, decision: "apply" | "cancel" | "change", now = NOON) => handleDecision({ store: v.store, messenger: v.messenger, now: () => now }, "tg:1001", decision, setId);
  const campaign = async () => (await v.store.listCampaigns({ venueId: v.venue.id }))[0];
  const proposed = async () => {
    expect((await runCampaigns(deps(NOON))).proposed).toEqual([v.venue.id]);
    return (await campaign()).main_set_id as string;
  };
  const tools = (now = NOON, role: "owner" | "staff" = "owner") =>
    makeTools({ store: v.store, messenger: v.messenger, venueId: v.venue.id, chatRef: "tg:1001", member: { venue_id: v.venue.id, chat_ref: "tg:1001", role, lang: "bg" } as never, now: () => now, renderCard: deps(now).render } as never);
  return { ...v, a, b, sum, written, contexts, deps, tap, campaign, proposed, tools };
}

describe("the writer's answer", () => {
  it("is taken only when dishes, price and dates hold", async () => {
    const v = await campaignVenue();
    const site = await v.store.getSite(v.venue.id);
    const occurrence = upcomingOccasions(cafe, "2027-01-22", 21)[0];
    const ctx = { site, occurrence, now: NOON, parts: { site: true, facebook: true, instagram: true } };
    const raw = (over: Record<string, unknown> = {}) => `Here: ${JSON.stringify({ ...v.written, ...over })}`;
    const offer = v.written.offer!;
    expect(parseCampaign(raw(), ctx)?.offer?.price_eur).toBe(offer.price_eur);
    expect(parseCampaign(raw({ offer: null }), ctx)?.offer).toBeNull();
    expect(parseCampaign(raw({ offer: { ...offer, items: [{ item_id: "nope", quantity: 1 }] } }), ctx)).toBeNull();
    expect(parseCampaign(raw({ offer: { ...offer, price_eur: v.sum + 1 } }), ctx)).toBeNull();
    expect(parseCampaign(raw({ offer: { ...offer, price_eur: 0.1 } }), ctx)).toBeNull();
    expect(parseCampaign(raw({ posts: [{ ...v.written.posts[0], date: "2027-02-15" }] }), ctx)).toBeNull();
    expect(parseCampaign(raw({ posts: [{ ...v.written.posts[0], date: "2027-02-31" }] }), ctx)).toBeNull();
    expect(parseCampaign(raw(), { ...ctx, parts: { site: true, facebook: false, instagram: false } })).toBeNull(); // nowhere to post
    expect(parseCampaign("sorry", ctx)).toBeNull();
    const full: WriterContext = { ...ctx, ownerLang: "bg", bestPosts: [{ caption: "Торта", reach: 900 }], past: ["Valentine's Day 2026: sold 10-30"] };
    expect(writerSystemPrompt(full)).toContain("2027-02-10 to 2027-02-14");
    expect(writerUserText(full)).toContain(v.a.id);
    expect(writerUserText(full)).toContain("900: Торта");
    expect(writerUserText(full)).toContain("sold 10-30");
  });
  it("adds up the parts and every allergen in code", async () => {
    const v = await campaignVenue();
    const site = await v.store.getSite(v.venue.id);
    const offer = { ...v.written.offer!, items: [{ item_id: v.a.id, quantity: 2 }, { item_id: v.b.id, quantity: 1 }], allergens: [14] };
    expect(separatePrice(offer, site)).toBeCloseTo(v.a.price_eur * 2 + v.b.price_eur, 2);
    expect(offerAllergens(offer, site)).toEqual([...new Set([14, ...v.a.allergens, ...v.b.allergens])].sort((x, y) => x - y));
  });
});

describe("runCampaigns", () => {
  it("sends the intro, the pictures and one proposal, once", async () => {
    const v = await campaignVenue();
    const setId = await v.proposed();
    expect(v.messenger.sent[0]).toMatchObject({ chatRef: "tg:1001", proactive: true });
    expect(v.messenger.sent[0].text).toContain("До Свети Валентин остават 19 дни");
    expect(v.messenger.photos.length).toBeGreaterThanOrEqual(2);
    const proposals = v.messenger.sent.filter((m) => m.setId);
    expect(proposals.map((p) => p.setId)).toEqual([setId]);
    for (const part of ["Кампания: Свети Валентин", "Закуска за двама", "отделно", "Алергени", "до 14 февруари", "1. 10.02.2027, 10:00", "2. 14.02.2027, 09:00", "след 14.02.2027"]) expect(proposals[0].text).toContain(part);
    const cs = await v.store.getChangeSet(setId);
    expect(cs).toMatchObject({ source: "campaign", status: "proposed", apply_at: "2027-02-10T05:00:00.000Z" });
    expect(cs.changes.map((c) => c.op)).toEqual(["add_item", "add_announcement"]);
    expect(cs.changes[0].after).toMatchObject({ is_special: true, special_expires_at: "2027-02-14T22:00:00.000Z" });
    expect(await v.campaign()).toMatchObject({ occasion: "valentines", year: 2027, status: "proposed" });
    expect((await runCampaigns(v.deps(Z("2027-01-23T10:00:00.000Z")))).proposed).toEqual([]);
    expect(v.contexts).toHaveLength(1);
    expect(countsTowardLimit("campaign")).toBe(false);
  });
  it("two ticks at once propose it once", async () => {
    const v = await campaignVenue();
    const r = await Promise.all([runCampaigns(v.deps(NOON)), runCampaigns(v.deps(NOON))]);
    expect(r.flatMap((x) => x.proposed)).toHaveLength(1);
    expect(v.messenger.sent.filter((m) => m.setId)).toHaveLength(1);
  });
  it("keeps quiet at night, when switched off, for a preview, and with nowhere to run", async () => {
    const v = await campaignVenue({ facebook: false, instagram: false });
    expect((await runCampaigns(v.deps(Z("2027-01-22T03:00:00.000Z")))).proposed).toEqual([]);
    await v.store.updateVenue(v.venue.id, { campaigns: false });
    expect((await runCampaigns(v.deps(NOON))).proposed).toEqual([]);
    await v.store.updateVenue(v.venue.id, { campaigns: true, preview_since: NOON.toISOString() });
    expect((await runCampaigns(v.deps(NOON))).proposed).toEqual([]);
    await v.store.updateVenue(v.venue.id, { preview_since: null, site_mode: "none" });
    expect((await runCampaigns(v.deps(NOON))).proposed).toEqual([]);
    // An online shop is not offered a set of dishes.
    await v.store.updateVenue(v.venue.id, { site_mode: "claudia" });
    await v.store.upsertDestination({ venue_id: v.venue.id, kind: "shopify", config: {}, secrets: "" });
    expect((await runCampaigns(v.deps(NOON))).proposed).toEqual([]);
    expect(await v.campaign()).toBeUndefined();
  });
  it("in a trial only the listed venue gets campaigns and post ideas, even as a preview; an empty list means nobody", async () => {
    const v = await campaignVenue();
    await v.store.updateVenue(v.venue.id, { preview_since: NOON.toISOString() });
    for (const venues of [[], ["someone-else"]]) expect((await runCampaigns({ ...v.deps(NOON), venues })).proposed).toEqual([]);
    let asked = 0;
    const ideas = (venues: string[]) => runPostIdeas({ store: v.store, messenger: v.messenger, now: Z("2027-01-25T08:00:00.000Z"), ideas: async () => (asked++, null), render: v.deps(NOON).render, venues, log: () => undefined });
    await ideas([]);
    await ideas(["someone-else"]);
    expect(asked).toBe(0);
    expect(v.messenger.sent).toEqual([]);
    expect((await runCampaigns({ ...v.deps(NOON), venues: [v.venue.slug] })).proposed).toEqual([v.venue.id]);
    await ideas([v.venue.slug]);
    expect(asked).toBe(1);
  });
  it("tries again the next day when the model gives nothing or the chat cannot be reached", async () => {
    const v = await campaignVenue();
    v.raw.clock = () => NOON.toISOString();
    expect((await runCampaigns({ ...v.deps(NOON), write: async () => null })).proposed).toEqual([]);
    expect((await v.campaign()).status).toBe("failed");
    expect((await runCampaigns(v.deps(Z("2027-01-22T12:00:00.000Z")))).proposed).toEqual([]);
    const next = Z("2027-01-23T10:00:00.000Z");
    v.raw.clock = () => next.toISOString();
    const send = v.messenger.sendProposal;
    v.messenger.sendProposal = async () => null as never;
    expect((await runCampaigns(v.deps(next))).proposed).toEqual([]);
    expect((await v.campaign()).status).toBe("failed");
    expect((await v.store.listChangeSets(v.venue.id, { status: ["proposed"] })).filter((c) => c.source === "campaign")).toEqual([]);
    v.messenger.sendProposal = send;
    expect((await runCampaigns(v.deps(Z("2027-01-24T10:00:00.000Z")))).proposed).toEqual([v.venue.id]);
  });
});

describe("the owner's decision", () => {
  it("✅ schedules the site part and every post; the tick runs them and takes the offer down by itself", async () => {
    let clock = NOON;
    const v = await campaignVenue({ now: () => clock });
    const setId = await v.proposed();
    const r = await v.tap(setId, "apply");
    expect(r.edit?.full).toContain("✅ Кампанията е готова.");
    expect(r.edit?.full).toContain("Насрочени публикации: 10.02.2027, 14.02.2027.");
    const c = await v.campaign();
    expect(c.status).toBe("approved");
    const posts = await Promise.all(c.plan!.posts.map((p) => v.store.getChangeSet(p.set_id as string)));
    expect(posts.map((p) => [p.status, p.apply_at])).toEqual([["scheduled", "2027-02-10T08:00:00.000Z"], ["scheduled", "2027-02-14T07:00:00.000Z"]]);
    expect(posts.map((p) => (p.changes[0].after as unknown as SocialPostRow).targets)).toEqual([["facebook_post", "instagram_post"], ["facebook_story", "instagram_story"]]);

    const names = async (now: Date) => visibleItems((await v.store.getSite(v.venue.id)).items, now.getTime()).map((i) => i.name_bg);
    const tick = (now: Date) => ((clock = now), runTick({ store: v.store, messenger: v.messenger, now, sync: v.d }));
    expect(await names(NOON)).not.toContain("Закуска за двама");
    await tick(Z("2027-02-10T08:01:00.000Z"));
    expect(await names(clock)).toContain("Закуска за двама");
    expect((await v.store.getChangeSet(posts[0].id)).status).toBe("applied");
    expect(v.meta.igMedia.size).toBeGreaterThan(0);
    await tick(Z("2027-02-14T07:01:00.000Z"));
    expect((await v.store.getChangeSet(posts[1].id)).status).toBe("applied");
    expect(await names(Z("2027-02-14T22:00:01.000Z"))).not.toContain("Закуска за двама");
  });
  it("a double tap, or a tick in the middle, never makes a post twice", async () => {
    const v = await campaignVenue();
    const setId = await v.proposed();
    await Promise.all([v.tap(setId, "apply"), v.tap(setId, "apply"), settleOpenCampaigns({ store: v.store, messenger: v.messenger, now: NOON })]);
    await runTick({ store: v.store, messenger: v.messenger, now: Z("2027-01-23T10:00:00.000Z") });
    const sets = (await v.store.listChangeSets(v.venue.id, { limit: 100 })).filter((c) => c.source === "campaign" && c.id !== setId);
    expect(sets).toHaveLength(2);
  });
  it("the tick finishes posts that a crash after ✅ left out", async () => {
    const v = await campaignVenue();
    const setId = await v.proposed();
    const c = await v.campaign();
    await v.store.updateChangeSet(setId, { status: "scheduled" });
    await v.store.claimCampaign(c.id, "proposed", "approved");
    await settleOpenCampaigns({ store: v.store, messenger: v.messenger, now: Z("2027-01-22T10:05:00.000Z") });
    expect((await v.campaign()).plan!.posts.every((p) => p.set_id === null)).toBe(true); // the tap may still be at work
    await settleOpenCampaigns({ store: v.store, messenger: v.messenger, now: Z("2027-01-22T10:30:00.000Z") });
    expect((await v.campaign()).plan!.posts.every((p) => p.set_id !== null)).toBe(true);
  });
  it("❌ closes it for the year; no answer in 72 hours expires it", async () => {
    const no = await campaignVenue();
    const r = await no.tap(await no.proposed(), "cancel");
    expect(r.edit?.short).toContain("тази година");
    expect((await no.campaign()).status).toBe("declined");
    expect((await runCampaigns(no.deps(Z("2027-02-03T10:00:00.000Z")))).proposed).toEqual([]);

    const quiet = await campaignVenue();
    const setId = await quiet.proposed();
    const tick = (now: string) => runTick({ store: quiet.store, messenger: quiet.messenger, now: Z(now) });
    expect((await tick("2027-01-25T09:00:00.000Z")).expired).toEqual([]);
    expect((await tick("2027-01-25T10:30:00.000Z")).expired).toEqual([setId]);
    expect((await quiet.campaign()).status).toBe("expired");
  });
  it("decided on the dashboard, the tick schedules the posts; taking the offer back stops the rest", async () => {
    const v = await campaignVenue();
    const setId = await v.proposed();
    expect(await dashboard(v, setId, "apply", NOON)).toMatchObject({ ok: true, status: "scheduled" });
    await runTick({ store: v.store, messenger: v.messenger, now: NOON });
    expect((await v.campaign()).plan!.posts.every((p) => p.set_id)).toBe(true);
    const live = Z("2027-02-10T08:01:00.000Z");
    await runTick({ store: v.store, messenger: v.messenger, now: live });
    expect(await dashboard(v, setId, "undo", live)).toMatchObject({ ok: true });
    await runTick({ store: v.store, messenger: v.messenger, now: Z("2027-02-14T07:01:00.000Z") });
    const c = await v.campaign();
    expect(c.status).toBe("cancelled");
    expect((await v.store.getChangeSet(c.plan!.posts[1].set_id as string)).status).toBe("cancelled"); // due that very tick, still not sent
    expect(v.messenger.sent.at(-1)?.text).toContain("е спряна. Отменени публикации: 1");
  });
  it("without a website only the posts are set up, on ✅ at once", async () => {
    const v = await campaignVenue();
    await v.store.updateVenue(v.venue.id, { site_mode: "none" });
    const setId = await v.proposed();
    expect((await v.store.getChangeSet(setId)).changes).toEqual([]);
    const r = await v.tap(setId, "apply");
    expect(r.edit?.short).toContain("Насрочени публикации");
    expect(r.edit?.short).not.toContain("В сайта");
    expect((await v.store.getChangeSet(setId)).status).toBe("applied");
    expect((await v.campaign()).status).toBe("approved");
  });
});

describe("the report", () => {
  it("compares with the usual posts only when there are enough of them", () => {
    const p = (reach: number, saved = 1) => ({ id: "x", caption: "", type: "image" as const, at: "", permalink: "", reach, saved, shares: 0 });
    expect(resultOf(2, [p(150), p(150, 4)], [p(100), p(100), p(100)])).toMatchObject({ reach: 300, saved: 5, reach_vs_usual_pct: 50 });
    expect(resultOf(1, [p(150)], [p(100)]).reach_vs_usual_pct).toBeNull();
    expect(resultOf(1, [], [])).toMatchObject({ published: 1, reach: null });
  });
  it("goes out once, two days after the end, asks about sales, and the answer reaches next year's writer", async () => {
    let clock = NOON;
    const v = await campaignVenue({ now: () => clock });
    await v.tap(await v.proposed(), "apply");
    for (const at of ["2027-02-10T08:01:00.000Z", "2027-02-14T07:01:00.000Z"]) {
      clock = Z(at);
      await runTick({ store: v.store, messenger: v.messenger, now: clock, sync: v.d });
    }
    clock = Z("2027-02-15T10:00:00.000Z");
    expect((await runCampaigns(v.deps(clock))).reported).toEqual([]);
    clock = Z("2027-02-16T10:00:00.000Z");
    const n = v.messenger.sent.length;
    expect((await runCampaigns(v.deps(clock))).reported).toEqual([v.venue.id]);
    const text = v.messenger.sent.slice(n).map((m) => m.text).find((t) => t.startsWith("📊")) as string;
    expect(text).toContain("Публикувани: 2.");
    expect(text).toContain("Колко „Закуска за двама“ продадохте");
    expect((await runCampaigns(v.deps(clock))).reported).toEqual([]);

    // The next message in the chat is read with the question in mind.
    let seen = "";
    const client = { beta: { messages: { toolRunner: async (p: { messages: { content: { text?: string }[] }[] }) => ((seen = p.messages[0].content.map((c) => c.text ?? "").join("\n")), { stop_reason: "end_turn", content: [{ type: "text", text: "Благодаря!" }] }) } } };
    const member = (await v.store.findMember("tg:1001"))!;
    await runTurn({ store: v.store, messenger: v.messenger, venueId: v.venue.id, chatRef: "tg:1001", member, now: () => clock, baseUrl: "https://x.example" }, { text: "около 20", source: "text" }, { model: "m", effort: "low" }, client as never);
    const c = (await v.store.listCampaigns({ venueId: v.venue.id, status: ["reported"] }))[0];
    expect(seen).toContain(`save_campaign_sales with campaign_id ${c.id}`);
    expect(await call(v.tools(clock), "save_campaign_sales", { campaign_id: c.id, sales: "10-30", note: "Свърши тортата" })).toMatchObject({ saved: true });
    const saved = (await v.store.getCampaign(c.id))!;
    expect(pastLine(saved)).toContain("sold 10-30; owner's note: Свърши тортата");
  });
  it("shows the comparison in words", async () => {
    const v = await campaignVenue();
    await v.proposed();
    const text = reportText(await v.campaign(), { published: 2, reach: 1240, saved: 12, shares: 5, reach_vs_usual_pct: 35, sales: null, note: null }, "bg");
    expect(text).toContain("Обхват в Instagram: 1240 (с 35% повече на публикация от обичайното)");
    expect(text).toContain("Запазвания: 12");
  });
});

describe("chat tools", () => {
  const input = (c: CampaignContent, over: Record<string, unknown> = {}) => ({ title_bg: "Рожден ден", title_en: "Birthday", starts_on: "2027-01-25", ends_on: "2027-01-27", offer: c.offer, banner: c.banner, posts: [], ...over });

  it("proposes the owner's own idea, and ✏️ replaces the waiting version", async () => {
    const v = await campaignVenue();
    const first = await call(v.tools(), "propose_campaign", input(v.written));
    expect(first).toMatchObject({ status: "proposed" });
    await v.tap(first.change_set_id as string, "change");
    let seen = "";
    const client = { beta: { messages: { toolRunner: async (p: { messages: { content: { text?: string }[] }[] }) => ((seen = p.messages[0].content.map((c) => c.text ?? "").join("\n")), { stop_reason: "end_turn", content: [] }) } } };
    await runTurn({ store: v.store, messenger: v.messenger, venueId: v.venue.id, chatRef: "tg:1001", member: (await v.store.findMember("tg:1001"))!, now: () => NOON, baseUrl: "https://x.example" }, { text: "до 28-и", source: "text" }, { model: "m", effort: "low" }, client as never);
    expect(seen).toContain(`propose_campaign with campaign_id ${first.campaign_id}`);
    expect(seen).toContain('"ends_on":"2027-01-27"');

    const second = await call(v.tools(), "propose_campaign", input(v.written, { campaign_id: first.campaign_id, ends_on: "2027-01-28" }));
    expect(second.campaign_id).toBe(first.campaign_id);
    expect((await v.store.getChangeSet(first.change_set_id as string)).status).toBe("cancelled");
    await runTick({ store: v.store, messenger: v.messenger, now: NOON });
    expect(await v.campaign()).toMatchObject({ status: "proposed", main_set_id: second.change_set_id, ends_on: "2027-01-28" });
    // The old message's buttons no longer do anything.
    await v.tap(first.change_set_id as string, "apply");
    expect((await v.campaign()).status).toBe("proposed");
  });
  it("can bring back a date the owner declined, but not start a second one on a running date", async () => {
    const v = await campaignVenue();
    await v.tap(await v.proposed(), "cancel");
    const dates = { occasion: "valentines", starts_on: "2027-02-10", ends_on: "2027-02-14" };
    const again = await call(v.tools(), "propose_campaign", input(v.written, dates));
    expect(again.status).toBe("proposed");
    expect(await v.store.listCampaigns({ venueId: v.venue.id })).toHaveLength(1);
    await v.tap(again.change_set_id as string, "apply");
    expect(String((await call(v.tools(), "propose_campaign", input(v.written, dates))).error)).toContain("already running");
  });
  it("tells the agent what is wrong, and leaves nothing waiting", async () => {
    const v = await campaignVenue();
    const err = async (over: Record<string, unknown>) => String((await call(v.tools(), "propose_campaign", input(v.written, over))).error);
    expect(await err({ ends_on: "2027-01-20" })).toContain("before starts_on");
    expect(await err({ offer: null, banner: null })).toContain("empty");
    expect(await err({ posts: [{ ...v.written.posts[0], date: "2027-01-25", photo_media_id: "nope" }] })).toContain("not found");
    expect((await v.store.listChangeSets(v.venue.id, { status: ["proposed"] })).filter((c) => c.source === "campaign")).toEqual([]);
    expect(String((await call(v.tools(NOON, "staff"), "propose_campaign", input(v.written))).error)).toContain("only the owner's decision");
  });
  it("stops a running campaign, and never blocks the owner's own changes", async () => {
    const v = await campaignVenue();
    const setId = await v.proposed();
    expect(await call(v.tools(), "propose_changes", { summary_bg: "Цена", summary_en: "Price", changes: [{ op: "set_price", item_id: v.a.id, price_eur: 9.9 }] })).toMatchObject({ status: "proposed" });
    await v.tap(setId, "apply");
    const c = await v.campaign();
    expect(await call(v.tools(), "stop_campaign", { campaign_id: c.id })).toMatchObject({ status: "stopped", posts_cancelled: 2, offer_still_on_site: false });
    expect((await v.store.getChangeSet(setId)).status).toBe("cancelled");
    expect((await v.campaign()).status).toBe("cancelled");
  });
  it("cancel_change_set on the site part takes the posts with it", async () => {
    const v = await campaignVenue();
    const setId = await v.proposed();
    await v.tap(setId, "apply");
    await call(v.tools(), "cancel_change_set", { change_set_id: setId });
    const c = await v.campaign();
    expect(c.status).toBe("cancelled");
    for (const p of c.plan!.posts) expect((await v.store.getChangeSet(p.set_id as string)).status).toBe("cancelled");
  });
  it("lists what is there and what is coming, and turns the proposals off", async () => {
    const v = await campaignVenue();
    await v.proposed();
    const l = (await call(v.tools(), "list_campaigns", {})) as { campaigns: unknown[]; coming_up: { occasion: string }[]; proposals: string };
    expect(l.campaigns).toHaveLength(1);
    expect(l.coming_up.map((o) => o.occasion)).toContain("womens-day");
    await call(v.tools(), "set_campaigns", { on: false });
    expect((await v.store.getVenue(v.venue.id)).campaigns).toBe(false);
  });
});
