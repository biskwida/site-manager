// test/preview-delete.test.ts — the end of an unpaid preview's data (src/billing/preview-delete.ts, src/ops/delete-venue.ts): 90 days
// after a preview ended, an abandoned venue is deleted for good, with its photo files and backups, and never without a warning that
// reached the owner's chat at least 7 days before.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { MemoryBlobStore, S3BlobStore } from "@/src/backup/blob";
import { backupVenue, mediaKey, snapshotKey } from "@/src/backup/run";
import type { BillingConfig } from "@/src/billing/entitlements";
import { PREVIEW_DAYS, PREVIEW_DELETE_DAYS, PREVIEW_DELETE_WARN_DAYS, previewDeleteDueAt } from "@/src/billing/preview";
import { MAX_DELETES_PER_TICK, PREVIEW_QUIET_DAYS, previewDeleteStage, previewDeleteWarning, previewDeletionDay, previewInUse, runPreviewDeletion, WARN_EVERY_DAYS, type PreviewDeleteDeps } from "@/src/billing/preview-delete";
import type { BotDeps } from "@/src/bot/bot";
import { copy } from "@/src/bot/copy";
import { handleInbound } from "@/src/bot/inbound";
import type { Messenger } from "@/src/bot/messenger";
import { loadConfig } from "@/src/config";
import { FakeDeployer } from "@/src/deploy/fake";
import type { Venue } from "@/src/domain/types";
import { DICTS } from "@/src/i18n/dicts";
import { DeleteVenueError, deleteVenueFully } from "@/src/ops/delete-venue";
import type { OpsNote } from "@/src/ops/notify";
import { handleTickRequest } from "@/src/server/tick";
import type { InMemoryStore } from "@/src/store/memory";
import { runTick } from "@/src/tick";
import { FakeMessenger, makeDemo } from "./helpers";

const DAY = 86_400_000;
const BASE = "https://getclaudia.app";
const BILLING: BillingConfig = { billingEnabled: true, trialChangeLimit: 20, trialRequiresCard: false, publicBaseUrl: BASE };
const OWNER = "tg:1001";
const STAFF = "tg:1002";
/** The preview started here: it ends on 15 Dec 2026, its warning is due from 8 Mar 2027 and its deletion from 15 Mar 2027 (09:00 UTC). */
const S = new Date("2026-12-01T09:00:00.000Z");
const at = (days: number) => new Date(S.getTime() + days * DAY);
const WARN = PREVIEW_DAYS + PREVIEW_DELETE_DAYS - PREVIEW_DELETE_WARN_DAYS; // day 97
const DUE = PREVIEW_DAYS + PREVIEW_DELETE_DAYS; // day 104

const WARNING_BG = "Сайтът ви Кафене „Ъгъла“ е скрит, откакто прегледът приключи, и оттогава никой не го е ползвал. На 15 март ще го изтрия окончателно, заедно с менюто, снимките и текстовете. За да стане сайтът истински, напишете ми /live. Или просто ми пишете тук и ще го запазя.";
const GOODBYE_BG = "Изтрих сайта Кафене „Ъгъла“ заедно с менюто, снимките и текстовете, както ви писах по-рано. Можете да направите нов по всяко време: напишете /new.";

async function setup(o: { billing?: boolean } = {}) {
  const demo = await makeDemo();
  const { store, venue } = demo;
  await store.updateVenue(venue.id, { preview_since: S.toISOString() });
  if (o.billing) store.billingConfig = BILLING;
  const messenger = new FakeMessenger();
  const ops: OpsNote[] = [];
  const logs: string[] = [];
  const blobs = new MemoryBlobStore();
  const deps: PreviewDeleteDeps = { store, messenger, blobs, deployer: null, notifyOps: async (n) => void ops.push(n), log: (l) => void logs.push(l) };
  const run = (now: Date, over: Partial<PreviewDeleteDeps> = {}) => runPreviewDeletion({ ...deps, ...over }, now);
  const fresh = () => store.getVenue(venue.id);
  const gone = async () => (await store.getVenueBySlug(venue.slug)) === null;
  const texts = (chat = OWNER) => messenger.sent.filter((s) => s.chatRef === chat).map((s) => s.text);
  return { ...demo, messenger, ops, logs, blobs, deps, run, fresh, gone, texts };
}

/** A messenger whose chats cannot be reached: send returns null, as a blocked bot or a chat outside Meta's 24-hour window does. */
function deaf(): Messenger & { tried: string[] } {
  const tried: string[] = [];
  return { tried, send: async (chatRef) => (tried.push(chatRef), null), sendProposal: async () => null, sendPhoto: async () => null, conclude: async () => {}, typing: async () => {} };
}

describe("when an ended preview is warned and deleted (the clock and the warning alone)", () => {
  const v = (o: Partial<Pick<Venue, "status" | "preview_since" | "preview_delete_warned_at" | "stripe_subscription_id">> = {}) => ({ status: "live" as Venue["status"], preview_since: S.toISOString() as string | null, preview_delete_warned_at: null as string | null, stripe_subscription_id: null as string | null, ...o });

  it("the deletion is due 90 days after the preview's end, the warning 7 days before that", () => {
    expect(previewDeleteDueAt(v())).toBe("2027-03-15T09:00:00.000Z");
    expect(previewDeleteDueAt({ preview_since: null })).toBeNull();
    expect(previewDeleteStage(v(), at(PREVIEW_DAYS + 1))).toBe("none");
    expect(previewDeleteStage(v(), at(WARN - 0.01))).toBe("none");
    expect(previewDeleteStage(v(), at(WARN))).toBe("warn");
    expect(previewDeleteStage(v(), at(DUE + 300))).toBe("warn"); // never deleted without a warning, however late
  });

  it("nothing but a live, ended, unpaid preview is ever touched", () => {
    expect(previewDeleteStage(v({ preview_since: null }), at(DUE + 30))).toBe("none"); // a normal site
    expect(previewDeleteStage(v({ status: "draft" }), at(DUE + 30))).toBe("none");
    expect(previewDeleteStage(v({ stripe_subscription_id: "sub_1" }), at(DUE + 30))).toBe("none");
    expect(previewDeleteStage(v({ preview_since: at(DUE + 25).toISOString() }), at(DUE + 30))).toBe("none"); // a running preview
  });

  it("after the warning it waits 7 days, and until the 90th day, before it deletes", () => {
    const warned = v({ preview_delete_warned_at: at(WARN).toISOString() });
    expect(previewDeleteStage(warned, at(WARN + 1))).toBe("wait");
    expect(previewDeleteStage(warned, at(DUE - 0.01))).toBe("wait");
    expect(previewDeleteStage(warned, at(DUE))).toBe("delete");
    // Warned late (the venue was in use before): 7 days from the warning, not the 90th day.
    const late = v({ preview_delete_warned_at: at(DUE + 20).toISOString() });
    expect(previewDeleteStage(late, at(DUE + 26.9))).toBe("wait");
    expect(previewDeleteStage(late, at(DUE + 27))).toBe("delete");
    expect(previewDeletionDay({ preview_since: S.toISOString(), tz: "Europe/Sofia" }, at(WARN))).toBe("2027-03-15");
    expect(previewDeletionDay({ preview_since: S.toISOString(), tz: "Europe/Sofia" }, at(DUE + 20))).toBe("2027-04-11");
  });

  it("a warning from an earlier preview of the same venue does not count", () => {
    // Warned, went live, and was made a preview again later: the old warning is older than the new preview's own warning time.
    const again = v({ preview_since: at(200).toISOString(), preview_delete_warned_at: at(WARN).toISOString() });
    expect(previewDeleteWarning(again)).toBeNull();
    expect(previewDeleteStage(again, at(200 + DUE + 30))).toBe("warn");
    expect(previewDeleteWarning(v({ preview_delete_warned_at: at(WARN).toISOString() }))).toBe(at(WARN).getTime());
    expect(previewDeleteWarning(v({ preview_since: null, preview_delete_warned_at: at(WARN).toISOString() }))).toBeNull();
  });
});

describe("the warning", () => {
  it("goes to the owner once, 7 days before the deletion, and is recorded; the operator is told", async () => {
    const s = await setup();
    expect(await s.run(at(WARN - 0.01))).toEqual({ warned: [], deleted: [] });
    expect(s.messenger.sent).toEqual([]);
    expect(await s.run(at(WARN))).toEqual({ warned: [s.venue.id], deleted: [] });
    expect(s.texts()).toEqual([WARNING_BG]);
    expect(s.messenger.sent[0].proactive).toBe(true);
    expect(s.texts(STAFF)).toEqual([]); // the owner decides; staff are not written to
    expect((await s.fresh()).preview_delete_warned_at).toBe(at(WARN).toISOString());
    expect(s.ops).toEqual([{ subject: "Preview will be deleted: Кафене „Ъгъла“", lines: ["agala: the preview ended and nobody paid or used it. It will be deleted on 2027-03-15.", "Owner chats warned: 1 of 1.", "To keep it: npm run venue:set -- --slug agala --preview off"] }]);
    // The next ticks say nothing more and delete nothing before the day.
    for (const d of [WARN, WARN + 0.01, WARN + 3, DUE - 0.01]) expect(await s.run(at(d))).toEqual({ warned: [], deleted: [] });
    expect(s.texts()).toHaveLength(1);
    expect(await s.gone()).toBe(false);
  });

  it("carries the plan page when billing is on, in English for an English owner, with the venue's name kept as written", async () => {
    const s = await setup({ billing: true });
    await s.store.setMemberLang(s.venue.id, OWNER, "en");
    await s.run(at(WARN + 2)); // first seen two days late: still a full 7 days
    expect(s.texts()).toEqual([`Your site Кафене „Ъгъла“ has been hidden since its preview ended, and nobody has used it since. On 17 March I will delete it for good, with its menu, photos and texts. To put the site live, choose a plan: ${BASE}/billing/agala Or just write to me here and I will keep it.`]);
    expect(s.messenger.raw[0]).toContain("⟦Кафене „Ъгъла“⟧"); // a translation into another chat language leaves the name alone
    expect(await s.run(at(DUE))).toEqual({ warned: [], deleted: [] }); // the 90th day, but only 5 days after the warning
    expect(await s.run(at(WARN + 9))).toEqual({ warned: [], deleted: ["agala"] });
  });

  it("two ticks at once warn once", async () => {
    const s = await setup();
    const [a, b] = await Promise.all([s.run(at(WARN)), s.run(at(WARN))]);
    expect([...a.warned, ...b.warned]).toEqual([s.venue.id]);
    expect(s.texts()).toHaveLength(1);
  });

  it("an owner nobody can reach is never deleted: the operator is told, and the warning is tried again a week later", async () => {
    const s = await setup();
    const m = deaf();
    expect(await s.run(at(WARN), { messenger: m })).toEqual({ warned: [], deleted: [] });
    expect(m.tried).toEqual([OWNER]);
    expect((await s.fresh()).preview_delete_warned_at).toBeNull(); // nothing recorded: no warning reached anyone
    expect(s.ops).toEqual([{ subject: "Preview kept, owner not reached: Кафене „Ъгъла“", lines: ["agala: the preview ended 83 or more days ago and nobody paid or used it, but the warning reached none of its 1 owner chats.", "It is NOT deleted. I will try again in 7 days.", "To delete it by hand: npm run site:delete -- --slug agala"] }]);
    // Not again at every tick, and never deleted, however long it stays unreachable.
    for (const d of [WARN + 0.01, WARN + 3, WARN + WARN_EVERY_DAYS - 0.01]) await s.run(at(d), { messenger: m });
    expect(m.tried).toHaveLength(1);
    for (const d of [WARN + WARN_EVERY_DAYS, DUE + 30, DUE + 300]) expect(await s.run(at(d), { messenger: m })).toEqual({ warned: [], deleted: [] });
    expect(m.tried).toHaveLength(4);
    expect(await s.gone()).toBe(false);
    // No messenger at all (a script, a broken setup) is the same: nobody was reached.
    expect(await s.run(at(DUE + 400), { messenger: null })).toEqual({ warned: [], deleted: [] });
    // The day a chat takes the message, the 7 days start.
    expect(await s.run(at(DUE + 410))).toEqual({ warned: [s.venue.id], deleted: [] });
    expect(await s.run(at(DUE + 416.9))).toEqual({ warned: [], deleted: [] });
    expect(await s.run(at(DUE + 417))).toEqual({ warned: [], deleted: ["agala"] });
  });

  it("a venue with no owner chat is kept too", async () => {
    const s = await setup();
    await s.store.removeMember(s.venue.id, OWNER);
    expect(await s.run(at(WARN))).toEqual({ warned: [], deleted: [] });
    expect(s.messenger.sent).toEqual([]);
    expect(s.ops[0].subject).toBe("Preview kept, owner not reached: Кафене „Ъгъла“");
    expect(await s.run(at(DUE + 60))).toEqual({ warned: [], deleted: [] });
    expect(await s.gone()).toBe(false);
  });

  it("where the warning cannot be recorded (the database change is not applied yet) nothing is sent, and the operator hears once a day", async () => {
    const s = await setup();
    const real = s.store.updateVenue.bind(s.store);
    s.store.updateVenue = async (id, patch) => {
      if ("preview_delete_warned_at" in patch) throw new Error("Could not find the 'preview_delete_warned_at' column of 'venues' in the schema cache");
      return real(id, patch);
    };
    for (const d of [WARN, WARN + 0.01, WARN + 7, WARN + 7.01, DUE + 30]) expect(await s.run(at(d))).toEqual({ warned: [], deleted: [] });
    expect(s.messenger.sent).toEqual([]);
    expect(s.ops.map((n) => n.subject)).toEqual(["Preview deletion failed: Кафене „Ъгъла“", "Preview deletion failed: Кафене „Ъгъла“", "Preview deletion failed: Кафене „Ъгъла“"]); // days 97, 104 and 134: one a day at most
    expect(s.ops[0].lines[0]).toBe("agala: Could not find the 'preview_delete_warned_at' column of 'venues' in the schema cache");
    expect(await s.gone()).toBe(false);
  });
});

describe("a venue in use is kept", () => {
  it("is abandoned only when nobody wrote, nothing was proposed and nothing is connected for 30 days", async () => {
    const s = await setup();
    const members = () => s.store.listMembers(s.venue.id);
    expect(await previewInUse(s.store, s.venue, await members(), at(WARN))).toBeNull();
    // Staff writing counts as much as the owner.
    await s.store.touchMember(STAFF, at(WARN - PREVIEW_QUIET_DAYS).toISOString());
    expect(await previewInUse(s.store, s.venue, await members(), at(WARN))).toBe("its people wrote lately");
    expect(await previewInUse(s.store, s.venue, await members(), at(WARN + 0.01))).toBeNull();
    // A change proposed from the dashboard or by Claudia itself (a comment reply, a scheduled set) counts too.
    s.store.clock = () => at(200).toISOString();
    await s.store.createChangeSet({ venue_id: s.venue.id, chat_ref: null, summary_bg: "x", summary_en: "x", preview_bg: "x", preview_en: "x", source: "text", status: "proposed", changes: [] });
    expect(await previewInUse(s.store, s.venue, await members(), at(200 + PREVIEW_QUIET_DAYS))).toBe("a change was proposed lately");
    expect(await previewInUse(s.store, s.venue, await members(), at(200 + PREVIEW_QUIET_DAYS + 0.01))).toBeNull();
    const dest = await s.store.upsertDestination({ venue_id: s.venue.id, kind: "instagram", config: {}, secrets: "x" });
    expect(await previewInUse(s.store, s.venue, await members(), at(DUE + 900))).toBe("an account is connected");
    await s.store.updateDestination(dest.id, { status: "disconnected" });
    expect(await previewInUse(s.store, s.venue, await members(), at(DUE + 900))).toBeNull();
    // Any doubt counts as in use.
    const broken = { listDestinations: async () => Promise.reject(new Error("db down")), listChangeSets: s.store.listChangeSets.bind(s.store) };
    expect(await previewInUse(broken, s.venue, await members(), at(DUE + 900))).toBe("could not be checked (db down)");
  });

  it("a venue with a connected Instagram is never warned or deleted, and is looked at once a week, not at every tick", async () => {
    const s = await setup();
    await s.store.upsertDestination({ venue_id: s.venue.id, kind: "instagram", config: {}, secrets: "x" });
    let reads = 0;
    const real = s.store.listDestinations.bind(s.store);
    s.store.listDestinations = async (id) => (reads++, real(id));
    for (const d of [WARN, WARN + 0.01, WARN + 1, WARN + 6.9, WARN + 7, DUE + 30]) expect(await s.run(at(d))).toEqual({ warned: [], deleted: [] });
    expect(reads).toBe(3); // days 97, 104 and 134
    expect(s.messenger.sent).toEqual([]);
    expect(s.ops).toEqual([]);
    expect(await s.gone()).toBe(false);
  });

  it("the owner who writes after the warning keeps the venue: the warning is withdrawn, and a new one comes first if it falls quiet again", async () => {
    const s = await setup();
    await s.run(at(WARN));
    await s.store.touchMember(OWNER, at(WARN + 2).toISOString()); // any message, as handleInbound records it
    expect(await s.run(at(DUE))).toEqual({ warned: [], deleted: [] });
    expect((await s.fresh()).preview_delete_warned_at).toBeNull();
    expect(s.logs.at(-1)).toBe("[preview] agala: deletion warning withdrawn, the venue is in use (its people wrote lately)");
    expect(await s.gone()).toBe(false);
    // Still in use a month later; then quiet: warned again, and deleted only 7 days after that.
    expect(await s.run(at(WARN + 2 + PREVIEW_QUIET_DAYS))).toEqual({ warned: [], deleted: [] });
    const quiet = WARN + 2 + PREVIEW_QUIET_DAYS + WARN_EVERY_DAYS;
    expect(await s.run(at(quiet))).toEqual({ warned: [s.venue.id], deleted: [] });
    expect(s.texts()).toHaveLength(2);
    expect(s.texts()[1]).toContain("На 23 април ще го изтрия окончателно");
    expect(await s.run(at(quiet + 6.9))).toEqual({ warned: [], deleted: [] });
    expect(await s.run(at(quiet + 7))).toEqual({ warned: [], deleted: ["agala"] });
  });

  it("/live from the owner withdraws the warning at once and counts as writing", async () => {
    const s = await setup();
    await s.run(at(WARN));
    let now = at(WARN + 1);
    const d: BotDeps = { token: "t", store: s.store, messenger: s.messenger, baseUrl: BASE, now: () => now, startRun: () => {}, transcribe: null, download: async () => ({ bytes: new Uint8Array([1]), contentType: "image/jpeg" }) };
    await handleInbound(d, { chatRef: OWNER, kind: "text", text: "/live" });
    expect((await s.fresh()).preview_delete_warned_at).toBeNull();
    expect(s.texts().at(-1)).toBe(copy("bg").liveAsked);
    now = at(DUE);
    expect(await s.run(now)).toEqual({ warned: [], deleted: [] });
    expect(await s.gone()).toBe(false);
    // Staff cannot keep or end anything with /live, and a normal site has nothing to withdraw.
    await s.store.updateVenue(s.venue.id, { preview_delete_warned_at: at(DUE).toISOString() });
    await handleInbound(d, { chatRef: STAFF, kind: "text", text: "/live" });
    expect((await s.fresh()).preview_delete_warned_at).toBe(at(DUE).toISOString());
  });

  it("paying or going live before the day ends it: the venue is no longer looked at", async () => {
    const s = await setup();
    await s.run(at(WARN));
    await s.store.endPreview(s.venue.id);
    expect(await s.run(at(DUE + 30))).toEqual({ warned: [], deleted: [] });
    expect(await s.gone()).toBe(false);
    // Made a preview again much later: the old warning does not count, so a new warning comes first.
    await s.store.updateVenue(s.venue.id, { preview_since: at(300).toISOString() });
    expect(await s.run(at(300 + DUE + 5))).toEqual({ warned: [s.venue.id], deleted: [] });
    expect(await s.run(at(300 + DUE + 11.9))).toEqual({ warned: [], deleted: [] });
    expect(await s.run(at(300 + DUE + 12))).toEqual({ warned: [], deleted: ["agala"] });
  });
});

describe("the deletion", () => {
  it("removes the venue with its photo files and backups, says goodbye, and tells the operator", async () => {
    const s = await setup();
    const photo = await s.store.saveMedia(s.venue.id, new Uint8Array([1, 2, 3]), "image/png");
    const other = await s.store.createVenue({ slug: "other", name: "Other" });
    const kept = await s.store.saveMedia(other.id, new Uint8Array([4]), "image/png");
    const backup = { store: s.store, blobs: s.blobs, keep: 3, hour: 4 };
    await backupVenue(backup, await s.fresh(), at(20));
    await backupVenue(backup, await s.fresh(), at(21));
    await backupVenue(backup, other, at(21));
    await s.blobs.put(mediaKey(`${s.venue.id}/old-photo.png`), new Uint8Array([7]), "image/png"); // a copy no snapshot names any more
    expect(await s.blobs.list(`venues/${s.venue.id}/`)).toHaveLength(2);

    await s.run(at(WARN));
    expect(await s.run(at(DUE))).toEqual({ warned: [], deleted: ["agala"] });
    expect(await s.gone()).toBe(true);
    expect(await s.store.findMember(OWNER)).toBeNull(); // the chat is free: /new starts a new site
    expect(await s.store.readMediaObject(photo.storage_path)).toBeNull();
    expect(await s.store.listBackups(s.venue.id)).toEqual([]);
    expect(await s.blobs.list(`venues/${s.venue.id}/`)).toEqual([]);
    expect(await s.blobs.list(`media/${s.venue.id}/`)).toEqual([]);
    // Another venue's site, photos and backups are untouched.
    expect(await s.store.readMediaObject(kept.storage_path)).not.toBeNull();
    expect(await s.store.listBackups(other.id)).toHaveLength(1);
    expect(await s.blobs.list(`venues/${other.id}/`)).toEqual([snapshotKey(other.id, "2026-12-22")]);
    expect(await s.blobs.has(mediaKey(kept.storage_path))).toBe(true);
    expect(s.texts()).toEqual([WARNING_BG, GOODBYE_BG]);
    expect(s.ops.at(-1)).toEqual({ subject: "Preview deleted: Кафене „Ъгъла“", lines: ["agala: deleted with its photos and 2 backups. Its owner was warned on 2027-03-08."] });
    expect(s.logs.at(-1)).toMatch(/^\[preview\] agala \(.+\) deleted: the preview ended and stayed unpaid and unused; backups 2, backup photos \d+$/);
    expect(await s.run(at(DUE + 1))).toEqual({ warned: [], deleted: [] });
  });

  it("stops before anything is removed when the backups cannot be deleted here, and tries again when they can", async () => {
    const s = await setup();
    await backupVenue({ store: s.store, blobs: s.blobs, keep: 3, hour: 4 }, await s.fresh(), at(20));
    await s.run(at(WARN));
    expect(await s.run(at(DUE), { blobs: null })).toEqual({ warned: [], deleted: [] });
    expect(await s.gone()).toBe(false);
    expect(s.texts()).toEqual([WARNING_BG]); // no goodbye for a deletion that did not happen
    expect(s.ops.at(-1)).toEqual({ subject: "Preview deletion failed: Кафене „Ъгъла“", lines: ["agala: venue agala has 1 backups but this environment has no backup bucket (BACKUP_S3_*): their files would be left behind", "The venue is kept as it is. It is tried again by itself: a deletion at the next tick, a warning in a week."] });
    const notes = s.ops.length;
    await s.run(at(DUE + 0.01), { blobs: null });
    await s.run(at(DUE + 0.5), { blobs: null });
    expect(s.ops).toHaveLength(notes); // the operator hears once a day
    expect(await s.run(at(DUE + 0.6))).toEqual({ warned: [], deleted: ["agala"] });
    expect(s.texts()).toEqual([WARNING_BG, GOODBYE_BG]);
  });

  it(`deletes at most ${MAX_DELETES_PER_TICK} venues a tick; the rest follow at the next`, async () => {
    const s = await setup();
    const slugs = ["agala"];
    for (let i = 1; i <= MAX_DELETES_PER_TICK + 1; i++) {
      const v = await s.store.createVenue({ slug: `p${i}`, name: `P${i}` });
      await s.store.updateVenue(v.id, { preview_since: S.toISOString() });
      await s.store.upsertMember({ venue_id: v.id, chat_ref: `tg:20${i}`, role: "owner", lang: "bg" });
      slugs.push(v.slug);
    }
    expect((await s.run(at(WARN))).warned).toHaveLength(slugs.length);
    const first = await s.run(at(DUE));
    expect(first.deleted).toHaveLength(MAX_DELETES_PER_TICK);
    const second = await s.run(at(DUE + 0.01));
    expect([...first.deleted, ...second.deleted].sort()).toEqual([...slugs].sort());
    expect(await s.store.listVenues({ status: "live" })).toEqual([]);
  });

  it("one venue's failure does not stop the next venue", async () => {
    const s = await setup();
    const v = await s.store.createVenue({ slug: "zz", name: "ZZ" });
    await s.store.updateVenue(v.id, { preview_since: S.toISOString() });
    await s.store.upsertMember({ venue_id: v.id, chat_ref: "tg:2001", role: "owner", lang: "en" });
    await s.run(at(WARN));
    const real = s.store.deleteVenue.bind(s.store);
    s.store.deleteVenue = async (id, opts) => (id === s.venue.id ? Promise.reject(new Error("storage down")) : real(id, opts));
    expect(await s.run(at(DUE))).toEqual({ warned: [], deleted: ["zz"] });
    expect(await s.gone()).toBe(false);
    expect(s.texts("tg:2001").at(-1)).toBe("I deleted the site ZZ with its menu, photos and texts, as I wrote to you earlier. You can build a new one any time: write /new.");
  });
});

describe("deleteVenueFully", () => {
  async function withProject(store: InMemoryStore, venueId: string, deployer: FakeDeployer) {
    const { projectId, deploymentId } = await deployer.createSite({ slug: "agala", templateId: "classic", feedUrl: "https://x/api/site/agala" });
    await store.setDeploy(venueId, { provider: "fake", project_id: projectId, deployment_id: deploymentId, status: "ready", url: "https://agala.example.test", error: null, template: "classic", updated_at: S.toISOString() });
    return projectId;
  }

  it("deletes the venue's own provider project, and counts one already gone as done", async () => {
    const s = await setup();
    const deployer = new FakeDeployer();
    const projectId = await withProject(s.store, s.venue.id, deployer);
    expect(await deleteVenueFully({ store: s.store, blobs: s.blobs, deployer }, await s.fresh())).toEqual({ backups: 0, backup_photos: 0, provider: "deleted" });
    expect(deployer.projects.get(projectId)?.deleted).toBe(true);
    expect(await s.gone()).toBe(true);

    const t = await setup();
    const d2 = new FakeDeployer();
    await withProject(t.store, t.venue.id, d2);
    d2.deleteSite = async () => Promise.reject(Object.assign(new Error("not found"), { status: 404 }));
    expect((await deleteVenueFully({ store: t.store, deployer: d2 }, await t.fresh())).provider).toBe("gone");
    expect(await t.gone()).toBe(true);
  });

  it("keeps the venue when its project cannot be deleted, so the delete can be run again", async () => {
    const s = await setup();
    const deployer = new FakeDeployer();
    await withProject(s.store, s.venue.id, deployer);
    await expect(deleteVenueFully({ store: s.store, deployer: null }, await s.fresh())).rejects.toThrow(DeleteVenueError);
    deployer.deleteSite = async () => Promise.reject(Object.assign(new Error("rate limited"), { status: 429 }));
    await expect(deleteVenueFully({ store: s.store, deployer }, await s.fresh())).rejects.toThrow(/deleting the provider project .+ failed: rate limited/);
    expect(await s.gone()).toBe(false);
    // The operator's command may leave a project this environment cannot reach, and says so.
    expect(await deleteVenueFully({ store: s.store, deployer: null }, await s.fresh(), { leaveProvider: true })).toEqual({ backups: 0, backup_photos: 0, provider: "left" });
    expect(await s.gone()).toBe(true);
  });

  it("a venue with no backups and no project needs no bucket and no deployer", async () => {
    const s = await setup();
    expect(await deleteVenueFully({ store: s.store }, await s.fresh())).toEqual({ backups: 0, backup_photos: 0, provider: "none" });
    expect(await s.gone()).toBe(true);
  });
});

describe("the backup bucket's listing", () => {
  it("reads every page of ListObjectsV2 for a prefix, with XML entities undone", async () => {
    const urls: string[] = [];
    const page = (keys: string[], next?: string) => `<?xml version="1.0"?><ListBucketResult>${keys.map((k) => `<Contents><Key>${k}</Key><Size>1</Size></Contents>`).join("")}<IsTruncated>${next ? "true" : "false"}</IsTruncated>${next ? `<NextContinuationToken>${next}</NextContinuationToken>` : ""}</ListBucketResult>`;
    const fake: typeof fetch = async (input) => {
      const req = input as Request;
      urls.push(req.url);
      expect(req.method).toBe("GET");
      expect(req.headers.get("authorization")).toMatch(/^AWS4-HMAC-SHA256 Credential=AK\//);
      return new Response(new URL(req.url).searchParams.has("continuation-token") ? page(["media/v1/b &amp; c.png"]) : page(["media/v1/a.png"], "tok+1/="), { status: 200 });
    };
    const s3 = new S3BlobStore({ endpoint: "https://acc.r2.cloudflarestorage.com/", bucket: "claudia-backups", accessKeyId: "AK", secretAccessKey: "SK", region: "auto" }, fake);
    expect(await s3.list("media/v1/")).toEqual(["media/v1/a.png", "media/v1/b & c.png"]);
    expect(urls).toHaveLength(2);
    const first = new URL(urls[0]);
    expect(`${first.origin}${first.pathname}`).toBe("https://acc.r2.cloudflarestorage.com/claudia-backups");
    expect(Object.fromEntries(first.searchParams)).toMatchObject({ "list-type": "2", prefix: "media/v1/" });
    expect(new URL(urls[1]).searchParams.get("continuation-token")).toBe("tok+1/=");
    const failing = new S3BlobStore({ endpoint: "https://acc.r2.cloudflarestorage.com", bucket: "b", accessKeyId: "AK", secretAccessKey: "SK", region: "auto" }, async () => new Response(null, { status: 403 }));
    await expect(failing.list("media/v1/")).rejects.toThrow(/403/);
  });
});

describe("the tick", () => {
  it("warns and deletes only from the global tick, and only when it is given the means", async () => {
    const s = await setup();
    const part = { blobs: s.blobs, deployer: null, notifyOps: async (n: OpsNote) => void s.ops.push(n) };
    // Without the deletion deps (the setting is off, or a chat's own tick): the preview reminder alone, nothing about a deletion.
    expect(await runTick({ store: s.store, messenger: s.messenger, now: at(WARN) })).not.toHaveProperty("preview_delete_warned");
    expect(await runTick({ store: s.store, messenger: s.messenger, now: at(WARN), venueId: s.venue.id, previewDelete: part })).not.toHaveProperty("preview_delete_warned");
    expect(s.texts().filter((t) => t.includes("изтрия"))).toEqual([]);
    expect(await runTick({ store: s.store, messenger: s.messenger, now: at(WARN), previewDelete: part })).toMatchObject({ preview_delete_warned: [s.venue.id] });
    expect(s.texts().at(-1)).toBe(WARNING_BG);
    expect(await runTick({ store: s.store, messenger: s.messenger, now: at(DUE), previewDelete: part })).toMatchObject({ previews_deleted: ["agala"] });
    expect(await s.gone()).toBe(true);
  });

  it("the tick route runs it for the cron's secret when PREVIEW_AUTO_DELETE allows it, never for an owner's key", async () => {
    const s = await setup();
    const key = await s.store.getAdminToken(s.venue.id);
    const call = (on: boolean, how: "secret" | "key", now: Date) =>
      handleTickRequest(new Request(`http://x/api/tick${how === "key" ? `?key=${key}` : ""}`, how === "secret" ? { headers: { authorization: "Bearer tick" } } : {}), { config: { tickSecret: "tick", previewAutoDelete: on }, store: s.store, messenger: s.messenger, backups: { store: s.store, blobs: s.blobs, keep: 3, hour: 4 }, notifyOps: async (n) => void s.ops.push(n) }, now).then((r) => r.json());
    expect(await call(false, "secret", at(WARN))).not.toHaveProperty("preview_delete_warned");
    expect(await call(true, "key", at(WARN))).not.toHaveProperty("preview_delete_warned");
    expect(await call(true, "secret", at(WARN))).toMatchObject({ preview_delete_warned: [s.venue.id] });
    expect(await call(false, "secret", at(DUE))).not.toHaveProperty("previews_deleted");
    expect(await s.gone()).toBe(false);
    expect(await call(true, "secret", at(DUE))).toMatchObject({ previews_deleted: ["agala"] });
  });

  it("PREVIEW_AUTO_DELETE is on unless it is set to false", () => {
    const base = { SITE_MANAGER_STORE: "memory" };
    expect(loadConfig(base, { lenient: true }).previewAutoDelete).toBe(true);
    expect(loadConfig({ ...base, PREVIEW_AUTO_DELETE: "false" }, { lenient: true }).previewAutoDelete).toBe(false);
    expect(loadConfig({ ...base, PREVIEW_AUTO_DELETE: "0" }, { lenient: true }).previewAutoDelete).toBe(false);
  });
});

describe("what the owner is told about keeping", () => {
  it("the reminders, the dashboard and the ended page no longer promise that nothing is ever deleted", () => {
    for (const lang of ["bg", "en"] as const) {
      const c = copy(lang);
      const all = [c.previewEndsSoon(3, "x", "y"), c.previewEndsTomorrow(false, "x", "y"), c.previewEnded("y")].join(" ");
      expect(all).toContain(String(PREVIEW_DELETE_DAYS));
      expect(all).not.toMatch(/нищо не се изтрива|Нищо не е изтрито|nothing is deleted/i);
    }
    expect(DICTS.en["admin.preview.overLine"]).toBe(`The preview has ended, so the page is hidden for now. Everything is kept for ${PREVIEW_DELETE_DAYS} days.`);
    expect(DICTS.bg["admin.preview.overLine"]).toBe(`Прегледът приключи и страницата е скрита засега. Всичко се пази ${PREVIEW_DELETE_DAYS} дни.`);
    expect(`${DICTS.en["site.previewOverText"]} ${DICTS.bg["site.previewOverText"]}`).not.toMatch(/deleted|изтрит/i);
    // The privacy page says how long an unpaid preview is kept.
    expect(DICTS.en["privacy.retention.body"]).toContain(`is deleted ${PREVIEW_DELETE_DAYS} days after the preview ended, with its photos and backups; its owner is warned in the chat a week before.`);
    expect(DICTS.bg["privacy.retention.body"]).toContain(`се изтрива ${PREVIEW_DELETE_DAYS} дни след края на прегледа, заедно със снимките и резервните копия; собственикът получава предупреждение в чата седмица по-рано.`);
  });
});

describe("the database", () => {
  it.each(["supabase/schema.sql", "supabase/migrations/2026-12-21-preview-delete.sql"])("%s adds the warning column", (file) => {
    expect(readFileSync(file, "utf8")).toContain("alter table public.venues add column if not exists preview_delete_warned_at timestamptz;");
  });

  it("the public (anon) column list does not carry the warning", () => {
    const sql = readFileSync("supabase/policies.sql", "utf8");
    expect(sql).toContain("grant select (id, slug, name,"); // venues are granted column by column
    expect(sql).not.toContain("preview_delete_warned_at");
  });
});
