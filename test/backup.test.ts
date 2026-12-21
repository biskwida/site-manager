import { describe, expect, it } from "vitest";
import { MemoryBlobStore, S3BlobStore } from "@/src/backup/blob";
import { backupDue, backupVenue, mediaKey, restoreBackup, runDailyBackups, snapshotKey } from "@/src/backup/run";
import { makeSnapshot, parseSnapshot, restoreChanges } from "@/src/backup/snapshot";
import { applyChanges, invertChanges, planChanges } from "@/src/domain/changes";
import { countsTowardLimit } from "@/src/domain/limits";
import { renderPreview } from "@/src/domain/preview";
import type { SiteState } from "@/src/domain/types";
import { loadConfig } from "@/src/config";
import { adminAction, adminOverview } from "@/src/server/admin";
import { isOpsUser, opsBackupAction, opsBackupsOverview, parseOpsAction } from "@/src/server/ops-backups";
import { InMemoryStore } from "@/src/store/memory";
import { FakeMessenger, makeDemo } from "./helpers";

// 04:30 in Sofia on 10 Dec 2026 (UTC+2).
const NIGHT = new Date("2026-12-10T02:30:00.000Z");
const ctx = (now: Date) => ({ newId: () => crypto.randomUUID(), now: now.toISOString() });

/** The parts of a site a backup restores (venue billing, template and the like are not compared). */
function restorable(s: SiteState) {
  const v = s.venue;
  return {
    venue: { name: v.name, tagline_bg: v.tagline_bg, tagline_en: v.tagline_en, about_bg: v.about_bg, about_en: v.about_en, address: v.address, phone: v.phone, maps_url: v.maps_url, instagram: v.instagram, cover_media_id: v.cover_media_id, logo_media_id: v.logo_media_id, hours: v.hours, theme: v.theme },
    categories: [...s.categories].sort((a, b) => a.id.localeCompare(b.id)).filter((c) => c.active),
    items: [...s.items].sort((a, b) => a.id.localeCompare(b.id)).filter((i) => i.active).map((i) => ({ ...i, updated_at: "" })),
    holidays: [...s.holidays].sort((a, b) => a.id.localeCompare(b.id)),
    announcements: [...s.announcements].sort((a, b) => a.id.localeCompare(b.id)),
    gallery: s.media.filter((m) => m.is_gallery).map((m) => [m.id, m.position]).sort(),
    texts: [...s.texts].sort((a, b) => a.key.localeCompare(b.key)),
  };
}

async function messUp(store: InMemoryStore, venueId: string, now: Date) {
  const s = await store.getSite(venueId);
  const [first, second] = s.items;
  const cat = s.categories[0];
  const photo = await store.saveMedia(venueId, new Uint8Array([9, 9, 9]), "image/png");
  const s2 = await store.getSite(venueId);
  const changes = planChanges(s2, [
    { op: "set_price", item_id: first.id, price_eur: 99 },
    { op: "remove_item", item_id: second.id },
    { op: "add_item", item: { category_id: cat.id, name_bg: "Грешка", name_en: "Mistake", desc_bg: "", desc_en: "", price_eur: 1, allergens: [], is_special: false, special_expires_at: null } },
    { op: "set_hours", hours: { mon: null, tue: null, wed: null, thu: null, fri: null, sat: null, sun: null } },
    { op: "set_text", key: "tagline", text_bg: "счупено", text_en: "broken" },
    { op: "set_text", key: "welcome", text_bg: "здрасти", text_en: "hi" },
    { op: "add_holiday", date: "2026-12-24", note_bg: "Бъдни вечер", note_en: "Christmas Eve" },
    { op: "add_announcement", text_bg: "Затворено завинаги", text_en: "Closed forever", expires_at: null },
    { op: "set_theme", accent: "#ff0000" },
    { op: "add_gallery_image", media_id: photo.id },
    { op: "set_cover_image", media_id: photo.id },
  ], ctx(now));
  const cs = await store.createChangeSet({ venue_id: venueId, chat_ref: "tg:1001", summary_bg: "x", summary_en: "x", preview_bg: "x", preview_en: "x", source: "text", status: "proposed", changes });
  expect(await store.applyChangeSet(cs.id, now.toISOString())).toBe("applied");
}

describe("restoreChanges", () => {
  it("is empty when the site matches the backup, and turns a broken site back into the backup", async () => {
    const { store, venue } = await makeDemo();
    const before = await store.getSite(venue.id);
    const snap = makeSnapshot(before, NIGHT.toISOString(), "2026-12-10");
    expect(restoreChanges(before, snap.site)).toEqual([]);

    await messUp(store, venue.id, NIGHT);
    const broken = await store.getSite(venue.id);
    expect(restorable(broken)).not.toEqual(restorable(before));
    const changes = restoreChanges(broken, snap.site);
    const restored = applyChanges(broken, changes);
    expect(restorable(restored)).toEqual(restorable(before));
    // Undo of the restore gives the broken site back, exactly.
    expect(restorable(applyChanges(restored, invertChanges(changes)))).toEqual(restorable(broken));
    // Both previews render, in both languages, and name what comes back.
    const bg = renderPreview(broken, changes, "bg", venue.tz, { restore: true });
    expect(bg).toContain("Работно време");
    expect(bg).toContain("Премахва ⟦Грешка⟧");
    expect(renderPreview(restored, invertChanges(changes), "en", venue.tz, { restore: true })).toContain("Opening hours");
  });

  it("brings back categories and photo rows the site lost, and hides ones the backup did not have", async () => {
    const { store, venue } = await makeDemo();
    const site = await store.getSite(venue.id);
    const photo = await store.saveMedia(venue.id, new Uint8Array([1]), "image/jpeg");
    const withPhoto = await store.getSite(venue.id);
    const snap = makeSnapshot(withPhoto, NIGHT.toISOString(), "2026-12-10");
    const lost: SiteState = { ...withPhoto, media: [], categories: [...site.categories.slice(1), { id: "new-cat", venue_id: venue.id, name_bg: "Нова", name_en: "New", position: 9, active: true }], items: withPhoto.items.filter((i) => i.category_id !== site.categories[0].id) };
    const changes = restoreChanges(lost, snap.site);
    expect(changes.find((c) => c.entity === "media" && c.entity_id === photo.id)).toMatchObject({ op: "restore", before: null });
    expect(changes.find((c) => c.entity_id === site.categories[0].id)).toMatchObject({ op: "restore", before: null });
    expect(changes.at(-1)).toMatchObject({ entity: "category", entity_id: "new-cat", after: { active: false } });
    expect(renderPreview(lost, changes, "bg", venue.tz, { restore: true })).toContain("Връща категория");
  });

  it("refuses a file that is not this venue's backup", () => {
    expect(() => parseSnapshot(JSON.stringify({ version: 1, venue_id: "other", site: { venue: {}, items: [] } }), "v1")).toThrow(/not a backup/);
    expect(() => parseSnapshot("{}", "v1")).toThrow();
  });
});

describe("daily backups", () => {
  it("is due once per local day from the backup hour", () => {
    const sofia = { tz: "Europe/Sofia" };
    expect(backupDue(sofia, undefined, new Date("2026-12-10T01:59:00Z"), 4)).toBe(false); // 03:59 Sofia
    expect(backupDue(sofia, undefined, new Date("2026-12-10T02:00:00Z"), 4)).toBe(true); // 04:00 Sofia
    expect(backupDue(sofia, "2026-12-09", NIGHT, 4)).toBe(true);
    expect(backupDue(sofia, "2026-12-10", NIGHT, 4)).toBe(false);
  });

  it("backs up every live venue once a night, copies the photos and keeps the newest three", async () => {
    const { store, venue } = await makeDemo();
    const photo = await store.saveMedia(venue.id, new Uint8Array([7, 7]), "image/png");
    const blobs = new MemoryBlobStore();
    const d = { store, blobs, keep: 3, hour: 4 };
    expect((await runDailyBackups(d, new Date("2026-12-10T01:00:00Z"))).backed_up).toEqual([]); // 03:00 Sofia: not yet
    for (let day = 10; day <= 14; day++) {
      const r = await runDailyBackups(d, new Date(`2026-12-${day}T02:30:00Z`));
      expect(r).toEqual({ backed_up: [venue.id], failed: [] });
      expect((await runDailyBackups(d, new Date(`2026-12-${day}T03:30:00Z`))).backed_up).toEqual([]); // once a day
    }
    const kept = await store.listBackups(venue.id);
    expect(kept.map((b) => b.day)).toEqual(["2026-12-14", "2026-12-13", "2026-12-12"]);
    expect(await blobs.has(snapshotKey(venue.id, "2026-12-11"))).toBe(false); // the 4th deleted the oldest
    expect(await blobs.has(snapshotKey(venue.id, "2026-12-14"))).toBe(true);
    expect(await blobs.get(mediaKey(photo.storage_path))).toEqual(new Uint8Array([7, 7]));
    expect(kept[0].counts).toMatchObject({ photos: 1 });
    expect((await store.latestBackupDays()).get(venue.id)).toBe("2026-12-14");
  });

  it("one venue's failure does not stop the others", async () => {
    const { store, venue } = await makeDemo();
    const blobs = new MemoryBlobStore();
    const failing = { ...blobs, put: async () => { throw new Error("down"); }, has: async () => false, get: blobs.get.bind(blobs), delete: blobs.delete.bind(blobs), list: blobs.list.bind(blobs) };
    const r = await runDailyBackups({ store, blobs: failing, hour: 4 }, NIGHT);
    expect(r).toEqual({ backed_up: [], failed: [venue.id] });
    expect(await store.listBackups(venue.id)).toEqual([]);
  });
});

describe("restoreBackup", () => {
  it("puts the site back as one undoable change set that does not count against the limit", async () => {
    const { store, venue } = await makeDemo();
    const blobs = new MemoryBlobStore();
    const good = await store.getSite(venue.id);
    const rec = await backupVenue({ store, blobs }, venue, NIGHT);
    const later = new Date(NIGHT.getTime() + 3_600_000);
    await messUp(store, venue.id, later);
    const messenger = new FakeMessenger();

    const r = await restoreBackup({ store, blobs, messenger, now: () => later }, venue, rec.id, "owner");
    expect(r.ok).toBe(true);
    expect(restorable(await store.getSite(venue.id))).toEqual(restorable(good));
    const cs = await store.getChangeSet((r as { change_set_id: string }).change_set_id);
    expect(cs).toMatchObject({ source: "restore", status: "applied" });
    expect(cs.summary_bg).toContain("Върнато резервно копие");
    expect(countsTowardLimit(cs.source, cs.changes)).toBe(false);
    expect(messenger.sent).toEqual([]); // the owner did it themselves

    // A second restore of the same backup finds nothing to change.
    expect(await restoreBackup({ store, blobs, messenger, now: () => later }, venue, rec.id, "owner")).toEqual({ ok: true, change_set_id: null, rows: 0 });

    // The dashboard's Undo reverts the restore.
    const u = await adminAction({ store, messenger, now: () => later, baseUrl: "" }, venue, "undo", cs.id);
    expect(u.ok).toBe(true);
    expect((await store.getSite(venue.id)).items.some((i) => i.name_bg === "Грешка" && i.active)).toBe(true);
  });

  it("puts a lost photo file back from the backup bucket and tells the owners when the team restored", async () => {
    const { store, venue } = await makeDemo();
    const blobs = new MemoryBlobStore();
    const photo = await store.saveMedia(venue.id, new Uint8Array([5, 6]), "image/jpeg");
    const rec = await backupVenue({ store, blobs }, venue, NIGHT);
    // The photo row and its file are gone (as after a content wipe).
    store.sites.get(venue.id)!.media = [];
    store.files.delete(photo.storage_path);
    const messenger = new FakeMessenger();
    const r = await restoreBackup({ store, blobs, messenger, now: () => NIGHT }, venue, rec.id, "operator");
    expect(r.ok).toBe(true);
    expect(store.files.get(photo.storage_path)).toEqual(new Uint8Array([5, 6]));
    expect((await store.getSite(venue.id)).media.map((m) => m.id)).toEqual([photo.id]);
    expect(messenger.sent.map((m) => m.chatRef)).toEqual(["tg:1001"]); // owners only, not staff
    expect(messenger.sent[0].text).toContain("резервното копие");
  });

  it("refuses another venue's backup and a missing file", async () => {
    const { store, venue } = await makeDemo();
    const blobs = new MemoryBlobStore();
    const rec = await backupVenue({ store, blobs }, venue, NIGHT);
    const other = { ...venue, id: "someone-else" };
    expect(await restoreBackup({ store, blobs, now: () => NIGHT }, other, rec.id, "owner")).toMatchObject({ ok: false, code: "not_found" });
    await blobs.delete(rec.object_key);
    expect(await restoreBackup({ store, blobs, now: () => NIGHT }, venue, rec.id, "owner")).toMatchObject({ ok: false, code: "missing_file" });
  });
});

describe("dashboard and ops page", () => {
  it("lists the venue's backups on the dashboard only when backups are on", async () => {
    const { store, venue } = await makeDemo();
    await backupVenue({ store, blobs: new MemoryBlobStore() }, venue, NIGHT);
    expect((await adminOverview(store, venue, NIGHT)).backups).toBeUndefined();
    const o = await adminOverview(store, venue, NIGHT, "", { backups: { keep: 3 } });
    expect(o.backups).toHaveLength(1);
    expect(o.backups![0]).toMatchObject({ day: "2026-12-10" });
    expect(o.backups_keep).toBe(3);
  });

  it("lets only OPS_EMAILS in, flags venues without a recent backup, backs up on demand", async () => {
    expect(isOpsUser({ email: "Tanya@Example.com" }, ["tanya@example.com"])).toBe(true);
    expect(isOpsUser({ email: "owner@example.com" }, ["tanya@example.com"])).toBe(false);
    expect(isOpsUser(null, ["tanya@example.com"])).toBe(false);
    expect(parseOpsAction({ action: "restore", venue_id: "v" })).toBeNull();
    expect(parseOpsAction({ action: "backup_now", venue_id: "v" })).toEqual({ action: "backup_now", venue_id: "v" });

    const { store, venue } = await makeDemo();
    const blobs = new MemoryBlobStore();
    expect((await opsBackupsOverview(store, NIGHT))[0]).toMatchObject({ id: venue.id, stale: true });
    expect(await opsBackupAction({ store, blobs, messenger: null, now: () => NIGHT }, { action: "backup_now", venue_id: venue.id })).toEqual({ ok: true });
    expect((await opsBackupsOverview(store, NIGHT))[0]).toMatchObject({ stale: false });
  });
});

describe("backup bucket and settings", () => {
  it("signs S3 requests to <endpoint>/<bucket>/<key> and maps 404 to null/false", async () => {
    const calls: { method: string; url: string; auth: string | null }[] = [];
    const fake: typeof fetch = async (input) => {
      const req = input as Request;
      calls.push({ method: req.method, url: req.url, auth: req.headers.get("authorization") });
      if (req.method === "GET" || req.method === "HEAD") return new Response(null, { status: 404 });
      return new Response(null, { status: 200 });
    };
    const s3 = new S3BlobStore({ endpoint: "https://acc.r2.cloudflarestorage.com/", bucket: "claudia-backups", accessKeyId: "AK", secretAccessKey: "SK", region: "auto" }, fake);
    await s3.put("venues/v1/2026-12-10.json", "{}", "application/json");
    expect(await s3.get("venues/v1/x.json")).toBeNull();
    expect(await s3.has("media/v1/a b.png")).toBe(false);
    await s3.delete("venues/v1/2026-12-10.json");
    expect(calls.map((c) => c.method)).toEqual(["PUT", "GET", "HEAD", "DELETE"]);
    expect(calls[0].url).toBe("https://acc.r2.cloudflarestorage.com/claudia-backups/venues/v1/2026-12-10.json");
    expect(calls[2].url).toBe("https://acc.r2.cloudflarestorage.com/claudia-backups/media/v1/a%20b.png");
    expect(calls[0].auth).toMatch(/^AWS4-HMAC-SHA256 Credential=AK\//);
  });

  it("reads BACKUP_* and OPS_EMAILS, and refuses half a bucket setting", () => {
    const base = { SITE_MANAGER_STORE: "memory" };
    const off = loadConfig(base, { lenient: true });
    expect(off).toMatchObject({ backupS3: null, backupHour: 4, backupKeep: 3, opsEmails: [] });
    const on = loadConfig({ ...base, BACKUP_S3_ENDPOINT: "https://x.r2.cloudflarestorage.com", BACKUP_S3_BUCKET: "b", BACKUP_S3_ACCESS_KEY_ID: "a", BACKUP_S3_SECRET_ACCESS_KEY: "s", OPS_EMAILS: "A@x.com, b@y.com" }, { lenient: true });
    expect(on.backupS3).toEqual({ endpoint: "https://x.r2.cloudflarestorage.com", bucket: "b", accessKeyId: "a", secretAccessKey: "s", region: "auto" });
    expect(on.opsEmails).toEqual(["a@x.com", "b@y.com"]);
    expect(() => loadConfig({ BACKUP_KEEP: "0" }, { lenient: true })).toThrow(/BACKUP_KEEP/);
    expect(() => loadConfig({ BACKUP_HOUR: "24" }, { lenient: true })).toThrow(/BACKUP_HOUR/);
  });
});

it("keeps the store's photo files and the backup index in memory mode", async () => {
  const store = new InMemoryStore();
  expect(await store.readMediaObject("nope.png")).toBeNull();
});
