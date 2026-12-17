// test/post-ideas.test.ts — the weekly post ideas: the Bulgarian calendar, the model answer's checks, the Monday schedule, the
// proposals (source "idea") with their cards, the 24-hour wait, ✅ publishing, and the set_post_ideas tool.
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { makeTools } from "@/src/agent/tools";
import { handleDecision } from "@/src/bot/approvals";
import { countsTowardLimit } from "@/src/domain/limits";
import type { SocialPostRow } from "@/src/domain/types";
import { eventsOn, orthodoxEaster, seasonOf, upcomingEvents } from "@/src/social/post-ideas/calendar";
import { parseIdeas, type IdeasContext, type PostIdea } from "@/src/social/post-ideas/ideas";
import { ideasDue, runPostIdeas, weekStart } from "@/src/social/post-ideas/run";
import { runTick } from "@/src/tick";
import { renderCardJpeg } from "@/src/visual/render";
import { colours } from "@/src/visual/palette";
import { connectedVenue } from "./comments-helpers";
import { call } from "./tool-call";

const Z = (s: string) => new Date(s);
// Monday 21 Dec 2026, 09:00 in Sofia (EET, UTC+2).
const MON_9 = Z("2026-12-21T07:00:00.000Z");

describe("calendar", () => {
  it("computes Orthodox Easter", () => {
    expect(orthodoxEaster(2025)).toBe("2025-04-20");
    expect(orthodoxEaster(2026)).toBe("2026-04-12");
    expect(orthodoxEaster(2027)).toBe("2027-05-02");
  });
  it("lists name days, holidays and the movable feasts", () => {
    expect(eventsOn("2026-12-06").map((e) => e.bg)).toEqual(["Никулден"]);
    expect(eventsOn("2026-12-06")[0].names).toContain("Николай");
    expect(eventsOn("2026-04-05").map((e) => e.bg)).toEqual(["Цветница"]); // Easter 12 Apr 2026 − 7
    expect(eventsOn("2026-04-13").map((e) => e.en)).toEqual(["Easter Monday"]);
    expect(upcomingEvents("2026-12-21", 7).map((e) => e.date)).toEqual(["2026-12-24", "2026-12-25", "2026-12-26", "2026-12-27"]);
    expect(eventsOn("2026-07-01")).toEqual([]);
    expect(seasonOf("2026-12-21")).toBe("winter");
  });
});

describe("parseIdeas", () => {
  const week = { today: "2026-12-21", until: "2026-12-27" };
  const idea = (over: Record<string, unknown> = {}) => ({ kind: "tip", format: "post", headline: "Топло кафе", kicker: null, caption: "Нещо топло за студените сутрини.", publish_on: null, photo_tip: null, ...over });
  it("keeps valid ideas, drops broken ones and dates outside the week", () => {
    const raw = `Ето:\n${JSON.stringify({ ideas: [idea({ kind: "seasonal", publish_on: "2026-12-27", kicker: "27 декември · Стефановден" }), idea({ headline: "x".repeat(61) }), idea({ publish_on: "2027-01-07", format: "story" }), idea({ kind: "weird" })] })}`;
    const out = parseIdeas(raw, week) as PostIdea[];
    expect(out).toHaveLength(3);
    expect(out[0]).toMatchObject({ kind: "seasonal", publish_on: "2026-12-27", kicker: "27 декември · Стефановден" });
    expect(out[1]).toMatchObject({ format: "story", publish_on: null });
    expect(out[2].kind).toBe("fun");
  });
  it("needs at least two ideas and at least one feed post", () => {
    expect(parseIdeas(JSON.stringify({ ideas: [idea()] }), week)).toBeNull();
    expect(parseIdeas("no json", week)).toBeNull();
    const stories = parseIdeas(JSON.stringify({ ideas: [idea({ format: "story" }), idea({ format: "story" })] }), week) as PostIdea[];
    expect(stories.map((i) => i.format)).toEqual(["post", "story"]);
  });
});

describe("ideasDue", () => {
  const base = { post_ideas: true, last_post_ideas_at: null, tz: "Europe/Sofia" };
  it("is due from 09:00 on Monday, until Wednesday, once per local week", () => {
    expect(weekStart("2026-12-23", "wed")).toBe("2026-12-21");
    expect(ideasDue(base, Z("2026-12-21T06:59:00.000Z"))).toBe(false); // 08:59
    expect(ideasDue(base, MON_9)).toBe(true);
    expect(ideasDue(base, Z("2026-12-23T20:00:00.000Z"))).toBe(true); // Wednesday evening, nothing sent yet
    expect(ideasDue(base, Z("2026-12-24T07:00:00.000Z"))).toBe(false); // Thursday
    expect(ideasDue({ ...base, last_post_ideas_at: MON_9.toISOString() }, Z("2026-12-22T07:00:00.000Z"))).toBe(false);
    expect(ideasDue({ ...base, last_post_ideas_at: MON_9.toISOString() }, Z("2026-12-28T07:00:00.000Z"))).toBe(true);
    expect(ideasDue({ ...base, post_ideas: false }, MON_9)).toBe(false);
  });
});

const IDEAS: PostIdea[] = [
  { kind: "seasonal", format: "post", headline: "Весела Коледа!", kicker: "25 декември", caption: "Весела Коледа от нашия екип! 🎄", publish_on: "2026-12-25", photo_tip: "Снимка на украсата ще стои още по-добре." },
  { kind: "question", format: "story", headline: "Капучино или флат уайт?", kicker: null, caption: "Кое е вашето?", publish_on: null, photo_tip: null },
  { kind: "tip", format: "post", headline: "Как да пазите кафето свежо", kicker: "Съвет", caption: "Дръжте зърната в затворен буркан, далеч от светлина.", publish_on: null, photo_tip: null },
];

async function ideasVenue(opts: { facebook?: boolean; instagram?: boolean } = {}) {
  const v = await connectedVenue({ ...opts, now: () => MON_9 });
  const contexts: IdeasContext[] = [];
  const deps = (now: Date) => ({
    store: v.store, messenger: v.messenger, now,
    ideas: async (ctx: IdeasContext) => (contexts.push(ctx), IDEAS),
    render: async () => new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
    log: (s: string) => v.logs.push(s),
  });
  return { ...v, contexts, deps };
}

describe("runPostIdeas", () => {
  it("sends each idea as its own proposal with its card, schedules the calendar one for its day, once a week", async () => {
    const v = await ideasVenue();
    expect(await runPostIdeas(v.deps(MON_9))).toEqual({ sent: [v.venue.id] });
    expect(v.contexts[0]).toMatchObject({ today: "2026-12-21", until: "2026-12-27" });
    expect(v.contexts[0].events.map((e) => e.date)).toEqual(["2026-12-24", "2026-12-25", "2026-12-26", "2026-12-27"]);
    expect(v.messenger.sent[0]).toMatchObject({ chatRef: "tg:1001", proactive: true });
    expect(v.messenger.sent[0].text).toMatch(/^💡 Идеи за публикации за тази седмица: 3\./);
    const proposals = v.messenger.sent.filter((m) => m.setId);
    expect(proposals).toHaveLength(3);
    expect(proposals[0].text).toContain("💡 Снимка на украсата");
    expect(proposals[0].text).toContain("⏰ Ще се приложи на");
    expect(v.messenger.photos).toHaveLength(3);
    const sets = await Promise.all(proposals.map((p) => v.store.getChangeSet(p.setId as string)));
    expect(sets.map((s) => s.source)).toEqual(["idea", "idea", "idea"]);
    expect(sets[0].apply_at).toBe("2026-12-25T07:00:00.000Z");
    expect(sets[1].apply_at ?? null).toBeNull();
    const rows = sets.map((s) => s.changes[0].after as unknown as SocialPostRow);
    expect(rows[0].targets).toEqual(["facebook_post", "instagram_post"]);
    expect(rows[1].targets).toEqual(["facebook_story", "instagram_story"]);
    expect(rows[1].story_image_url).toBe(rows[1].image_url);
    expect(rows[2].caption).toBe(IDEAS[2].caption);
    expect((await v.store.getVenue(v.venue.id)).last_post_ideas_at).toBe(MON_9.toISOString());
    // Same week: nothing more.
    expect(await runPostIdeas(v.deps(Z("2026-12-22T07:00:00.000Z")))).toEqual({ sent: [] });
    expect(v.contexts).toHaveLength(1);
  });
  it("uses only the connected networks, and skips venues without Facebook or Instagram or with ideas turned off", async () => {
    const ig = await ideasVenue({ facebook: false });
    await runPostIdeas(ig.deps(MON_9));
    const set = await ig.store.getChangeSet(ig.messenger.sent.find((m) => m.setId)?.setId as string);
    expect((set.changes[0].after as unknown as SocialPostRow).targets).toEqual(["instagram_post"]);

    const none = await ideasVenue({ facebook: false, instagram: false });
    expect(await runPostIdeas(none.deps(MON_9))).toEqual({ sent: [] });
    expect((await none.store.getVenue(none.venue.id)).last_post_ideas_at).toBeNull();

    const off = await ideasVenue();
    await off.store.updateVenue(off.venue.id, { post_ideas: false });
    expect(await runPostIdeas(off.deps(MON_9))).toEqual({ sent: [] });
  });
  it("marks the week even when the model gives nothing, so it is not called again every tick", async () => {
    const v = await ideasVenue();
    const d = { ...v.deps(MON_9), ideas: async () => null };
    expect(await runPostIdeas(d)).toEqual({ sent: [] });
    expect((await v.store.getVenue(v.venue.id)).last_post_ideas_at).toBe(MON_9.toISOString());
    expect(v.messenger.sent).toHaveLength(0);
  });
  it("runs from the global tick, waits 24 hours, and does not use up a change", async () => {
    const v = await ideasVenue();
    const d = v.deps(MON_9);
    const r = await runTick({ store: v.store, messenger: v.messenger, now: MON_9, postIdeas: { ideas: d.ideas, render: d.render } });
    expect(r.post_ideas).toEqual([v.venue.id]);
    const ids = v.messenger.sent.filter((m) => m.setId).map((m) => m.setId as string);
    expect((await runTick({ store: v.store, messenger: v.messenger, now: Z("2026-12-21T10:00:00.000Z") })).expired).toEqual([]);
    expect((await runTick({ store: v.store, messenger: v.messenger, now: Z("2026-12-22T07:01:00.000Z") })).expired.sort()).toEqual([...ids].sort());
    expect(countsTowardLimit("idea")).toBe(false);
  });
  it("publishes on ✅ (the undated ones at once, the calendar one is scheduled)", async () => {
    const v = await ideasVenue();
    await runPostIdeas(v.deps(MON_9));
    const [dated, story] = v.messenger.sent.filter((m) => m.setId).map((m) => m.setId as string);
    const dd = { store: v.store, messenger: v.messenger, now: () => MON_9 };
    await handleDecision(dd, "tg:1001", "apply", dated);
    expect((await v.store.getChangeSet(dated)).status).toBe("scheduled");
    await handleDecision(dd, "tg:1001", "apply", story);
    expect((await v.store.getChangeSet(story)).status).toBe("applied");
  });
  it("never blocks the owner's own proposals", async () => {
    const v = await ideasVenue();
    await runPostIdeas(v.deps(MON_9));
    const tools = makeTools({ store: v.store, messenger: v.messenger, venueId: v.venue.id, chatRef: "tg:1001", member: { venue_id: v.venue.id, chat_ref: "tg:1001", role: "owner", lang: "bg" } as never, now: () => MON_9 } as never);
    const item = (await v.store.getSite(v.venue.id)).items[0];
    const out = await call(tools, "propose_changes", { summary_bg: "Цена", summary_en: "Price", changes: [{ op: "set_price", item_id: item.id, price_eur: 9.9 }] });
    expect(JSON.stringify(out)).toContain('"status":"proposed"');
  });
});

describe("set_post_ideas", () => {
  it("turns the ideas off and on for the owner only", async () => {
    const v = await ideasVenue();
    const social = { facebook: true, instagram: true, google: false };
    const tools = (chatRef: string, role: "owner" | "staff") => makeTools({ store: v.store, messenger: v.messenger, venueId: v.venue.id, chatRef, member: { venue_id: v.venue.id, chat_ref: chatRef, role, lang: "bg" } as never, now: () => MON_9, social } as never);
    expect(JSON.stringify(await call(tools("tg:1002", "staff"), "set_post_ideas", { on: false }))).toContain("Only the owner");
    expect((await v.store.getVenue(v.venue.id)).post_ideas).toBe(true);
    await call(tools("tg:1001", "owner"), "set_post_ideas", { on: false });
    expect((await v.store.getVenue(v.venue.id)).post_ideas).toBe(false);
    await call(tools("tg:1001", "owner"), "set_post_ideas", { on: true });
    expect((await v.store.getVenue(v.venue.id)).post_ideas).toBe(true);
  });
});

describe("card", () => {
  it("draws a 4:5 post and a 9:16 story card as JPEG with Bulgarian text", async () => {
    const c = colours("#f4ece0");
    const post = await renderCardJpeg({ format: "post", venueName: "Кафе Агала", headline: "Честит имен ден на всички Николаи!", kicker: "6 декември · Никулден", colours: c });
    const story = await renderCardJpeg({ format: "story", venueName: "Кафе Агала", headline: "Капучино или флат уайт?", colours: c });
    expect(await sharp(post).metadata()).toMatchObject({ format: "jpeg", width: 1080, height: 1350 });
    expect(await sharp(story).metadata()).toMatchObject({ format: "jpeg", width: 1080, height: 1920 });
  }, 30_000);
});
