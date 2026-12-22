// src/backup/snapshot.ts
// Daily site backups (2026-12-10): what one venue's backup holds, and how a restore turns it back into ordinary change rows.
// Pure: no store, no network. A restore is one change set of these rows (source "restore"), so it shows in the log like any
// change, pushes the hours to Google like any change, and /undo or the dashboard's Undo reverts it.
import type { Announcement, Category, Change, Holiday, Item, Media, Row, SiteState, SiteText, Venue } from "../domain/types";

export const SNAPSHOT_VERSION = 1;

/** The venue's columns a backup holds and a restore puts back. Billing, template, deploy, members, comment settings stay as they are. */
export const RESTORED_VENUE_KEYS = [
  "name", "tagline_bg", "tagline_en", "about_bg", "about_en", "address", "phone", "maps_url", "instagram",
  "cover_media_id", "logo_media_id", "hours", "theme",
] as const satisfies readonly (keyof Venue)[];
type RestoredVenueKey = (typeof RESTORED_VENUE_KEYS)[number];

export interface SnapshotSite {
  venue: Pick<Venue, "id" | "slug" | "tz" | RestoredVenueKey>;
  categories: Category[];
  items: Item[];
  holidays: Holiday[];
  announcements: Announcement[];
  media: Media[];
  texts: SiteText[];
}

/** One backup file: `venues/<venue id>/<day>.json` in the backup bucket. */
export interface Snapshot {
  version: typeof SNAPSHOT_VERSION;
  taken_at: string;
  /** YYYY-MM-DD in the venue's zone. */
  day: string;
  venue_id: string;
  slug: string;
  site: SnapshotSite;
}

export interface SnapshotCounts {
  items: number;
  categories: number;
  photos: number;
}

const clone = <T>(v: T): T => structuredClone(v);

export function makeSnapshot(site: SiteState, takenAt: string, day: string): Snapshot {
  const v = site.venue;
  const venue = { id: v.id, slug: v.slug, tz: v.tz } as SnapshotSite["venue"];
  for (const k of RESTORED_VENUE_KEYS) (venue as Record<string, unknown>)[k] = clone(v[k]);
  return {
    version: SNAPSHOT_VERSION, taken_at: takenAt, day, venue_id: v.id, slug: v.slug,
    site: { venue, categories: clone(site.categories), items: clone(site.items), holidays: clone(site.holidays), announcements: clone(site.announcements), media: clone(site.media), texts: clone(site.texts) },
  };
}

export function snapshotCounts(s: Snapshot): SnapshotCounts {
  return { items: s.site.items.filter((i) => i.active).length, categories: s.site.categories.filter((c) => c.active).length, photos: s.site.media.length };
}

/** Throws on a file that is not a backup of this venue (a wrong key, a damaged upload): a restore never guesses. */
export function parseSnapshot(raw: string, venueId: string): Snapshot {
  const s = JSON.parse(raw) as Snapshot;
  if (!s || s.version !== SNAPSHOT_VERSION || s.venue_id !== venueId || !s.site || !s.site.venue || !Array.isArray(s.site.items)) {
    throw new Error("not a backup of this venue");
  }
  return s;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** The keys of `want` whose value differs in `have`, as a before/after patch; null when nothing differs. */
function patch(have: Row, want: Row, keys: readonly string[]): { before: Row; after: Row } | null {
  const before: Row = {};
  const after: Row = {};
  for (const k of keys) {
    if (same(have[k], want[k])) continue;
    before[k] = clone(have[k] ?? null);
    after[k] = clone(want[k] ?? null);
  }
  return Object.keys(after).length ? { before, after } : null;
}

const byId = <T extends { id: string }>(list: T[]) => new Map(list.map((x) => [x.id, x]));

const ITEM_TEXT_KEYS = ["name_bg", "name_en", "desc_bg", "desc_en", "price_eur", "allergens", "category_id", "position", "is_special", "special_expires_at"] as const;

/**
 * The rows that turn `current` into the backed-up site, in an order every row can be written in: categories and photos first (items
 * point at them), deletions of holidays and announcements before their inserts (one holiday per date), dishes the backup does not
 * have are taken off the menu (active = false, like "remove") rather than deleted, and categories the backup does not have are hidden
 * last. Photos the backup does not have stay stored but leave the gallery. Empty when the site already matches the backup.
 * `missingMedia`: photo rows the backup has and the site does not; the caller puts their files back before applying.
 */
export function restoreChanges(current: SiteState, snap: SnapshotSite): Change[] {
  const out: Omit<Change, "position">[] = [];
  const push = (op: Change["op"], entity: Change["entity"], entity_id: string, before: Row | null, after: Row | null) => out.push({ op, entity, entity_id, before, after });

  // 1. Categories the backup has: put back or bring back to how they were.
  const curCats = byId(current.categories);
  for (const c of snap.categories) {
    const now = curCats.get(c.id);
    if (!now) push("restore", "category", c.id, null, { ...clone(c) });
    else {
      const p = patch(now as unknown as Row, c as unknown as Row, ["name_bg", "name_en", "position", "active"]);
      if (p) push("restore", "category", c.id, p.before, p.after);
    }
  }

  // 2. Photos: rows the backup has and the site lost come back; the gallery is set as it was.
  const curMedia = byId(current.media);
  const snapMedia = byId(snap.media);
  for (const m of snap.media) {
    const now = curMedia.get(m.id);
    if (!now) {
      push("restore", "media", m.id, null, { ...clone(m) });
      continue;
    }
    if (now.is_gallery !== m.is_gallery) {
      push(m.is_gallery ? "add_gallery_image" : "remove_gallery_image", "media", m.id, { is_gallery: now.is_gallery, position: now.position }, { is_gallery: m.is_gallery, position: m.position });
    } else if (m.is_gallery && now.position !== m.position) {
      push("restore", "media", m.id, { position: now.position }, { position: m.position });
    }
  }
  for (const m of current.media) {
    if (!snapMedia.has(m.id) && m.is_gallery) push("remove_gallery_image", "media", m.id, { is_gallery: true, position: m.position }, { is_gallery: false, position: m.position });
  }

  // 3. The venue's own fields, grouped the way the chat's ops write them (so the preview and the Google push read them as usual).
  const v = current.venue as unknown as Row;
  const w = snap.venue as unknown as Row;
  const venueRow = (op: Change["op"], keys: readonly string[]) => {
    const p = patch(v, w, keys);
    if (p) push(op, "venue", current.venue.id, p.before, p.after);
  };
  venueRow("restore", ["name"]);
  for (const key of ["tagline", "about"]) venueRow("set_text", [`${key}_bg`, `${key}_en`]);
  for (const key of ["address", "phone", "maps_url", "instagram"]) venueRow("set_text", [key]);
  venueRow("set_cover_image", ["cover_media_id"]);
  venueRow("set_logo_image", ["logo_media_id"]);
  venueRow("set_hours", ["hours"]);
  venueRow("set_theme", ["theme"]);

  // 4. Site texts (welcome, footer note).
  const curTexts = new Map(current.texts.map((t) => [t.key, t]));
  const snapTexts = new Map(snap.texts.map((t) => [t.key, t]));
  for (const t of snap.texts) {
    const now = curTexts.get(t.key);
    if (!now) push("set_text", "site_text", t.key, null, { ...clone(t) });
    else {
      const p = patch(now as unknown as Row, t as unknown as Row, ["text_bg", "text_en"]);
      if (p) push("set_text", "site_text", t.key, p.before, p.after);
    }
  }
  for (const t of current.texts) if (!snapTexts.has(t.key)) push("set_text", "site_text", t.key, { ...clone(t) }, null);

  // 5. Dishes.
  const curItems = byId(current.items);
  const snapItems = byId(snap.items);
  for (const it of snap.items) {
    const now = curItems.get(it.id);
    if (!now) {
      push("add_item", "item", it.id, null, { ...clone(it) });
      continue;
    }
    const n = now as unknown as Row;
    const t = it as unknown as Row;
    const text = patch(n, t, ITEM_TEXT_KEYS);
    if (text) push("update_item", "item", it.id, text.before, text.after);
    if (!same(now.image_media_id, it.image_media_id)) push("set_item_image", "item", it.id, { image_media_id: now.image_media_id }, { image_media_id: it.image_media_id });
    if (!same(now.sold_out_until, it.sold_out_until)) push("set_sold_out", "item", it.id, { sold_out_until: now.sold_out_until }, { sold_out_until: it.sold_out_until });
    if (now.active !== it.active) push("remove_item", "item", it.id, { active: now.active }, { active: it.active });
  }
  for (const it of current.items) {
    if (!snapItems.has(it.id) && it.active) push("remove_item", "item", it.id, { active: true }, { active: false });
  }

  // 6. Holidays and announcements: deletions first (a holiday's date is unique), then what the backup had.
  const rows = <T extends { id: string }>(cur: T[], want: T[], removeOp: Change["op"], addOp: Change["op"], entity: Change["entity"]) => {
    const curMap = byId(cur);
    const wantMap = byId(want);
    const adds: T[] = [];
    for (const x of cur) {
      const target = wantMap.get(x.id);
      if (!target || !same(x, target)) push(removeOp, entity, x.id, { ...clone(x) }, null);
    }
    for (const x of want) {
      const now = curMap.get(x.id);
      if (!now || !same(now, x)) adds.push(x);
    }
    for (const x of adds) push(addOp, entity, x.id, null, { ...clone(x) });
  };
  rows(current.holidays, snap.holidays, "remove_holiday", "add_holiday", "holiday");
  rows(current.announcements, snap.announcements, "remove_announcement", "add_announcement", "announcement");

  // 7. Categories the backup does not have: hidden last, after their dishes left the menu.
  const snapCats = byId(snap.categories);
  for (const c of current.categories) {
    if (!snapCats.has(c.id) && c.active) push("restore", "category", c.id, { active: true }, { active: false });
  }

  return out.map((c, position) => ({ ...c, position }));
}

/** Photo rows the restore inserts (their files must be back in storage first). */
export function insertedMedia(changes: Change[]): Media[] {
  return changes.filter((c) => c.entity === "media" && c.before === null && c.after !== null).map((c) => c.after as unknown as Media);
}
