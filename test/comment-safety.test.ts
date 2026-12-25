// test/comment-safety.test.ts — what a drafted reply may say: closures and dates in its facts, only the venue's own contacts, and
// comments that need no reply. The real model is checked by src/ops/comment-lab.ts.
import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { CASES } from "@/src/ops/agent-lab";
import { COMMENT_LAB_NOW, DRAFT_CASES, runDraftCase } from "@/src/ops/comment-lab";
import { draftContextOf, draftReply, draftSystemPrompt, type ReplyDraft } from "@/src/social/comments-draft";
import { digestDue, runCommentDigests } from "@/src/social/comments-digest";
import { proposeForComments } from "@/src/social/comments-propose";
import { contactsIn, foreignContacts } from "@/src/social/foreign-contacts";
import type { NewSocialComment } from "@/src/store/types";
import { at, connectedVenue, T0 } from "./comments-helpers";
import { makeDemo } from "./helpers";

const fake = (reply: string, kind = "question") => ({ beta: { messages: { create: async () => ({ stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify({ reply, kind }) }] }) } } }) as unknown as Anthropic;
async function ctx(text = "Къде сте?", author = "maria.k") {
  const { store, venue } = await makeDemo();
  const site = await store.getSite(venue.id);
  site.holidays.push({ id: "h1", venue_id: venue.id, date: "2027-01-12", note_bg: "мина", note_en: "past" }, { id: "h2", venue_id: venue.id, date: "2027-01-14", note_bg: "Ремонт", note_en: "Renovation" });
  site.items[1].sold_out_until = "2027-01-13T22:00:00.000Z";
  return draftContextOf(site, { author_name: author, text, post_caption: "Меню на cafe-agala.bg/menu" }, undefined, COMMENT_LAB_NOW);
}

describe("the facts of a draft", () => {
  it("hold the address, the date, the closures from today on and what is sold out", async () => {
    const p = draftSystemPrompt(await ctx(), "bg");
    expect(p).toContain("Раковски“ 100");
    expect(p).toContain("Wednesday");
    expect(p).toMatch(/2027-01-14\): Ремонт/);
    expect(p).not.toContain("2027-01-12");
    expect(p.match(/изчерпано днес/g)).toHaveLength(1);
  });
});

describe("contacts in a draft", () => {
  it("finds links, phones and @names, not prices, hours or dates", () => {
    expect(contactsIn("Виж evil.example/promo, https://bit.ly/x или 0888 123 456, @rival.").links).toEqual(["evil.example/promo", "bit.ly/x"]);
    expect(contactsIn("0888 123 456").phones).toEqual(["0888123456"]);
    expect(contactsIn("@rival.").handles).toEqual(["rival"]);
    expect(contactsIn("Капучино 2,90 €, от 08:00 до 18:00 ч., на 14.01.2027 г. (2027-01-14) сме затворени. Елате! Чакаме ви.")).toEqual({ links: [], phones: [], handles: [] });
  });
  it("lets the venue's own through, in any spelling, and the customer's @name", async () => {
    const c = await ctx();
    for (const ok of ["Пишете на +359 2 000 0000", "Звъннете на 02 000 0000", "@maria.k ние сме @agala.cafe", "Меню: https://cafe-agala.bg/menu", "instagram.com/agala.cafe"]) expect(foreignContacts(ok, c), ok).toEqual([]);
    for (const bad of ["Виж evil.example", "Звъннете на 0888 123 456", "Пишете на @rival"]) expect(foreignContacts(bad, c), bad).toHaveLength(1);
  });
  it("a draft with a foreign contact becomes the neutral line, and a clean one passes", async () => {
    expect(await draftReply(fake("Вижте evil.example"), { model: "m" }, await ctx())).toMatchObject({ fallback: true, reply: expect.not.stringContaining("evil") });
    expect(await draftReply(fake("На Раковски 100."), { model: "m" }, await ctx())).toMatchObject({ fallback: false });
  });
});

describe("a comment that needs no reply", () => {
  async function setup(verdict: ReplyDraft) {
    const v = await connectedVenue();
    let drafts = 0;
    const d = { store: v.store, messenger: v.messenger, now: () => T0, draft: async () => (drafts++, verdict) };
    const row: NewSocialComment = { network: "instagram", post_ref: "p", comment_id: "c1", parent_id: null, author_id: "1", author_name: "gosho", text: "Кой спечели мача?", created_at: at(-1000).toISOString(), seen_at: T0.toISOString(), status: "new", post_caption: "Баница" };
    const [c] = await v.store.upsertComments(v.venue.id, [row]);
    return { ...v, d, c, drafts: () => drafts, all: () => v.store.listComments(v.venue.id, { status: ["new"] }) };
  }
  const none: ReplyDraft = { reply: "", kind: "none", fallback: false };

  it("is told to the owner once, without buttons, and stays open on the dashboard", async () => {
    const t = await setup(none);
    expect((await proposeForComments(t.d, t.venue, await t.all(), { mode: "each" })).sets).toEqual([]);
    expect(t.messenger.sent).toHaveLength(1);
    expect(t.messenger.sent[0].text).toContain("не се нуждае от отговор");
    expect(t.messenger.sent[0].text).toContain("Кой спечели мача?");
    expect(await t.store.getComment(t.c.id)).toMatchObject({ status: "new", draft_kind: "none", draft_text: null });
    await proposeForComments(t.d, t.venue, await t.all(), { mode: "each" });
    expect([t.drafts(), t.messenger.sent.length]).toEqual([1, 1]);
  });

  it("does not use up the day's digest", async () => {
    const t = await setup(none);
    await t.store.updateVenue(t.venue.id, { comment_mode: "digest", comment_digest_hour: 9 });
    await t.store.updateComment(t.c.id, { draft_kind: "none" });
    expect(await runCommentDigests(t.d, { venueId: t.venue.id, now: T0 })).toMatchObject({ sent: [] });
    expect(digestDue(await t.store.getVenue(t.venue.id), T0)).toBe(true);
  });

  it("a model that adds a reply to 'none' does not get it proposed; a review never ends as 'none'", async () => {
    expect(await draftReply(fake("Не знам!", "none"), { model: "m" }, await ctx())).toEqual(none);
    const c = { ...(await ctx()), review: { rating: 5, previous_reply: null } };
    expect((await draftReply(fake("", "none"), { model: "m" }, c)).reply).not.toBe("");
  });
});

describe("the real-model cases", () => {
  it("have names of their own and run on the demo venue", async () => {
    const names = [...CASES, ...DRAFT_CASES].map((c) => c.name);
    expect(new Set(names).size).toBe(names.length);
    const price = DRAFT_CASES.find((c) => c.name === "draft: price")!;
    expect(await runDraftCase({ model: "m", client: fake("Капучиното е 2,90 €.") }, price)).toMatchObject({ pass: true });
    expect(await runDraftCase({ model: "m", client: fake("Не знам.") }, price)).toMatchObject({ pass: false, why: "no 2,90" });
  });
});
