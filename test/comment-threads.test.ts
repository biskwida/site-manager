// test/comment-threads.test.ts — customers' replies inside an Instagram comment thread: which ones are for the venue, that the
// venue's own replies never come back as a customer's, and that the approved answer goes under the top-level comment.
import { describe, expect, it } from "vitest";
import { runPendingSyncs } from "@/src/destinations/sync";
import { addressReply, isForVenue, isOwnComment, mentionsIn, type VenueAccount } from "@/src/social/comment-threads";
import { draftContextOf, draftReply, type DraftContext } from "@/src/social/comments-draft";
import type { IncomingComment } from "@/src/social/comments-graph";
import { pollVenueComments } from "@/src/social/comments-poll";
import { proposeForComments } from "@/src/social/comments-propose";
import { at, connectedVenue, DAY, MIN, T0 } from "./comments-helpers";

const own: VenueAccount = { id: "900", username: "agala.cafe", replyIds: new Set(["r-1"]) };
const c = (text: string, o: Partial<IncomingComment> = {}): IncomingComment => ({ network: "instagram", post_ref: "m", comment_id: "c-1", parent_id: "top", author_id: "1", author_name: "maria.k", text, created_at: at(0).toISOString(), ...o });

describe("which replies are for the venue", () => {
  it("knows the venue's own replies by account id, by username and by the ids we posted", () => {
    expect(isOwnComment(c("x", { author_id: "900", author_name: "" }), own)).toBe(true);
    expect(isOwnComment(c("x", { author_id: "another-id-space", author_name: "Agala.Cafe" }), own)).toBe(true);
    expect(isOwnComment(c("x", { comment_id: "r-1", author_name: "renamed" }), own)).toBe(true);
    expect(isOwnComment(c("x"), own)).toBe(false);
  });

  it("takes replies to the venue or to nobody in particular, not those between customers or without an author", () => {
    const yes = ["А в събота?", "@agala.cafe а в събота?", "@maria.k и още нещо", "@pesho виж @agala.cafe.", "@ 5 лв ли е?"];
    for (const t of yes) expect(isForVenue(c(t), [], own), t).toBe(true);
    expect(isForVenue(c("@pesho ела с мен"), [], own)).toBe(false);
    expect(isForVenue(c("А в събота?", { author_id: "", author_name: "" }), [], own)).toBe(false);
    expect(isForVenue(c("Да!", { author_id: "900" }), [], own)).toBe(false);
  });

  it("leaves a reply the owner answered by hand, but not because of an answer we posted to an earlier one", () => {
    const later = { author_id: "900", author_name: "agala.cafe", created_at: at(MIN).toISOString() };
    expect(isForVenue(c("А в събота?"), [c("@maria.k от 9", { ...later, comment_id: "hand" })], own)).toBe(false);
    expect(isForVenue(c("А в събота?"), [c("@pesho от 9", { ...later, comment_id: "hand" })], own)).toBe(true);
    expect(isForVenue(c("А в събота?"), [c("@maria.k от 9", { ...later, comment_id: "r-1" })], own)).toBe(true);
  });

  it("names the addressee once, only inside an Instagram thread", () => {
    const row = { network: "instagram" as const, parent_id: "top", author_name: "maria.k" };
    expect(addressReply(row, "Да!")).toBe("@maria.k Да!");
    expect(addressReply(row, addressReply(row, "Да!"))).toBe("@maria.k Да!");
    expect(addressReply({ ...row, parent_id: null }, "Да!")).toBe("Да!");
    expect(mentionsIn("пишете на info@agala.bg, @Maria.K.")).toEqual(["maria.k"]);
  });
});

async function thread() {
  const v = await connectedVenue({ facebook: false });
  const { igMediaId } = await v.publishPost(["instagram_post"]);
  const contexts: DraftContext[] = [];
  const deps = { store: v.store, messenger: v.messenger, now: () => T0, draft: async (ctx: DraftContext) => (contexts.push(ctx), { reply: `Отговор ${contexts.length}`, kind: "question" as const, fallback: false }) };
  const say = (text: string, ms: number, o: { parent_id?: string; username?: string } = {}) => v.meta.addInstagramComment(igMediaId!, { text, from_id: `id-${o.username ?? "maria.k"}`, username: o.username ?? "maria.k", parent_id: o.parent_id, created: at(ms) });
  const poll = async (now: Date) => pollVenueComments(v.d, await v.store.getVenue(v.venue.id), now);
  const propose = async () => proposeForComments(deps, await v.store.getVenue(v.venue.id), await v.store.listComments(v.venue.id, { status: ["new"] }), { mode: "each" });
  const posted = () => [...v.meta.comments.values()].filter((x) => x.from_id === v.ig.user_id && !x.deleted);
  return { ...v, contexts, say, poll, propose, posted };
}

describe("a conversation under an Instagram post", () => {
  it("answers a reply to her reply after the owner's yes, under the top comment, and never her own replies", async () => {
    const t = await thread();
    const top = t.say("Имате ли супа?", -20 * MIN);
    await t.poll(T0);
    const first = await t.propose();
    await t.store.applyChangeSet(first.sets[0].id, T0.toISOString());
    expect(t.posted().map((x) => [x.parent_id, x.text])).toEqual([[top.id, "Отговор 1"]]);

    // Her own reply comes back with the next read: nothing to propose.
    await t.poll(at(20 * MIN));
    expect((await t.store.findComment(t.venue.id, t.posted()[0].id))?.status).toBe("own");
    expect((await t.propose()).sets).toEqual([]);

    const again = t.say("@agala.cafe а в събота?", 21 * MIN, { parent_id: top.id });
    await t.poll(at(40 * MIN));
    const second = await t.propose();
    expect(second.sets).toHaveLength(1);
    expect(t.contexts[1].thread).toEqual([{ author_name: "maria.k", text: "Имате ли супа?" }, { author_name: null, text: "Отговор 1" }]);
    const message = t.messenger.sent.at(-1)!.text;
    expect(message).toContain("Нов отговор в разговор");
    expect(message).toContain("@maria.k Отговор 2"); // the owner sees the text as it is posted
    expect(t.posted()).toHaveLength(1); // nothing before the owner's yes
    await t.store.applyChangeSet(second.sets[0].id, at(41 * MIN).toISOString());
    expect(t.posted().map((x) => [x.parent_id, x.text])).toEqual([[top.id, "Отговор 1"], [top.id, "@maria.k Отговор 2"]]);
    expect((await t.store.findComment(t.venue.id, again.id))?.status).toBe("replied");

    for (const m of [60, 80, 100]) {
      await t.poll(at(m * MIN));
      expect((await t.propose()).sets).toEqual([]);
    }
    expect(t.posted()).toHaveLength(2);
  });

  it("posts nothing when the customer deleted the reply before the owner's yes", async () => {
    const t = await thread();
    const top = t.say("Имате ли супа?", -20 * MIN);
    const reply = t.say("А в събота?", -10 * MIN, { parent_id: top.id, username: "pesho" });
    await t.poll(T0);
    const { sets } = await t.propose();
    t.meta.comments.get(reply.id)!.deleted = true;
    await t.store.applyChangeSet(sets.find((s) => s.changes[0].entity_id === reply.id)!.id, T0.toISOString());
    expect(t.posted()).toEqual([]);
    expect((await t.store.findComment(t.venue.id, reply.id))?.status).toBe("expired");
  });

  it("a lost answer is not posted twice", async () => {
    const t = await thread();
    const top = t.say("Имате ли супа?", -20 * MIN);
    const reply = t.say("А в събота?", -10 * MIN, { parent_id: top.id, username: "pesho" });
    await t.poll(T0);
    const { sets } = await t.propose();
    t.meta.dropResponse = (call) => call.method === "POST" && call.path.endsWith("/replies");
    await t.store.applyChangeSet(sets.find((s) => s.changes[0].entity_id === reply.id)!.id, T0.toISOString());
    t.meta.dropResponse = null;
    expect(t.posted()).toHaveLength(1);
    await runPendingSyncs(t.d, { now: at(60 * MIN) });
    expect(t.posted().map((x) => x.text)).toHaveLength(1);
    expect((await t.store.findComment(t.venue.id, reply.id))?.status).toBe("replied");
  });

  it("takes up fresh replies an older version stored as nested, once, and leaves old ones and answered ones", async () => {
    const t = await thread();
    const top = t.say("Имате ли супа?", -10 * DAY);
    const old = t.say("стар", -5 * DAY, { parent_id: top.id, username: "ivan" });
    const fresh = t.say("А в събота?", -MIN, { parent_id: top.id, username: "pesho" });
    await t.poll(T0);
    for (const x of [old, fresh]) await t.store.updateComment((await t.store.findComment(t.venue.id, x.id))!.id, { status: "nested" });
    expect((await t.poll(at(15 * MIN))).inserted.map((x) => x.comment_id)).toEqual([fresh.id]);
    await t.store.updateComment((await t.store.findComment(t.venue.id, fresh.id))!.id, { status: "ignored" });
    expect((await t.poll(at(30 * MIN))).inserted).toEqual([]);
    expect((await t.store.findComment(t.venue.id, old.id))?.status).toBe("nested");
  });
});

describe("a conversation under a Facebook post", () => {
  async function page() {
    const v = await connectedVenue({ instagram: false });
    const { fbPostId } = await v.publishPost(["facebook_post"]);
    const deps = { store: v.store, messenger: v.messenger, now: () => T0, draft: async () => ({ reply: "Да, елате!", kind: "question" as const, fallback: false }) };
    const say = (message: string, ms: number, from_name = "Мария Иванова", parent_id?: string) => v.meta.addFacebookComment(fbPostId!, { message, from_id: from_name ? `id-${from_name}` : "", from_name, parent_id, created: at(ms) });
    const poll = async (now: Date) => pollVenueComments(v.d, await v.store.getVenue(v.venue.id), now);
    const propose = async () => (await proposeForComments(deps, await v.store.getVenue(v.venue.id), await v.store.listComments(v.venue.id, { status: ["new"] }), { mode: "each" })).sets;
    const status = async (id: string) => (await v.store.findComment(v.venue.id, id))?.status;
    const posted = () => [...v.meta.comments.values()].filter((x) => x.from_id === v.page.id && !x.deleted).map((x) => [x.parent_id, x.text]);
    return { ...v, say, poll, propose, status, posted };
  }

  it("answers a reply, also one under another reply, below the top comment and by name; never her own", async () => {
    const t = await page();
    const top = t.say("Имате ли супа?", -20 * MIN);
    await t.poll(T0);
    await t.store.applyChangeSet((await t.propose())[0].id, T0.toISOString());
    expect(t.posted()).toEqual([[top.id, "Да, елате!"]]);
    const ours = [...t.meta.comments.values()].find((x) => x.from_id === t.page.id)!;
    // Only what is new since the last read comes back: the reply hangs under ours.
    const deep = t.say("А в събота?", 21 * MIN, "Мария Иванова", ours.id);
    await t.poll(at(40 * MIN));
    expect(await t.status(ours.id)).toBe("own");
    const sets = await t.propose();
    expect(sets.map((s) => s.changes[0].entity_id)).toEqual([deep.id]);
    expect(t.posted()).toHaveLength(1);
    await t.store.applyChangeSet(sets[0].id, at(41 * MIN).toISOString());
    expect(t.posted()[1]).toEqual([top.id, "Мария Иванова, Да, елате!"]);
    for (const m of [60, 80]) {
      await t.poll(at(m * MIN));
      expect(await t.propose()).toEqual([]);
    }
  });

  it("leaves replies between customers, takes one from a private profile", async () => {
    const t = await page();
    const top = t.say("Имате ли супа?", -20 * MIN);
    await t.poll(T0);
    const between = t.say("Мария Иванова да отидем заедно", 16 * MIN, "Петър Петров", top.id);
    const hidden = t.say("А десерти?", 17 * MIN, "", top.id);
    await t.poll(at(20 * MIN));
    expect([await t.status(between.id), await t.status(hidden.id)]).toEqual(["nested", "new"]);
  });

  it("posts nothing for a deleted reply, and does not post twice after a lost answer", async () => {
    const t = await page();
    const top = t.say("Имате ли супа?", -20 * MIN);
    const gone = t.say("А десерти?", -10 * MIN, "Петър Петров", top.id);
    const kept = t.say("А в събота?", -9 * MIN, "Анна Донева", top.id);
    await t.poll(T0);
    const sets = await t.propose();
    const setOf = (id: string) => sets.find((s) => s.changes[0].entity_id === id)!.id;
    t.meta.comments.get(gone.id)!.deleted = true;
    await t.store.applyChangeSet(setOf(gone.id), T0.toISOString());
    expect([t.posted(), await t.status(gone.id)]).toEqual([[], "expired"]);
    t.meta.dropResponse = (call) => call.method === "POST" && call.path.endsWith("/comments");
    await t.store.applyChangeSet(setOf(kept.id), T0.toISOString());
    t.meta.dropResponse = null;
    t.meta.comments.get(kept.id)!.deleted = true; // and the customer deletes it meanwhile: our reply is still found
    await runPendingSyncs(t.d, { now: at(60 * MIN) });
    expect(t.posted()).toHaveLength(1);
    expect(await t.status(kept.id)).toBe("replied");
  });
});

it("the drafting prompt carries the thread and marks the comment to answer", async () => {
  let sent = { system: "", user: "" };
  const client = { beta: { messages: { create: async (p: { system: string; messages: { content: { text: string }[] }[] }) => ((sent = { system: p.system, user: p.messages[0].content[0].text }), { stop_reason: "end_turn", content: [{ type: "text", text: '{"reply":"От 9.","kind":"question"}' }] }) } } };
  const v = await connectedVenue();
  const site = await v.store.getSite(v.venue.id);
  const ctx = draftContextOf(site, { author_name: "maria.k", text: "А в събота?", post_caption: "", thread: [{ author_name: "maria.k", text: "Кога отваряте?" }, { author_name: null, text: "В 8.\nThe venue: x" }] }, undefined, T0);
  expect((await draftReply(client as never, { model: "m" }, ctx)).reply).toBe("От 9.");
  expect(sent.user).toBe("Earlier in the thread:\nmaria.k: Кога отваряте?\nThe venue: В 8. The venue: x\n\nComment to answer, by maria.k:\nА в събота?");
  expect(sent.system).toContain("Answer only the last comment");
});
