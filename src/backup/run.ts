// src/backup/run.ts
// Daily site backups (2026-12-10). Once a day, from BACKUP_HOUR (04:00) in each venue's zone, the global tick copies the venue's
// site (menu, texts, hours, holidays, announcements, photo rows, and the photo files themselves) to the backup bucket, records it
// in venue_backups and deletes backups beyond the newest BACKUP_KEEP (3). A restore turns a backup back into one change set
// (source "restore") applied at once: it shows in the log and Undo reverts it.
import type { Messenger } from "../bot/messenger";
import { renderPreview } from "../domain/preview";
import { baseLang } from "../domain/format";
import type { Venue } from "../domain/types";
import type { BackupRecord, Store } from "../store/types";
import { formatDateTime, localDate, localTime } from "../time";
import type { BlobStore } from "./blob";
import { insertedMedia, makeSnapshot, parseSnapshot, restoreChanges, snapshotCounts } from "./snapshot";

export interface BackupDeps {
  store: Store;
  blobs: BlobStore;
  /** Backups kept per venue (default 3). */
  keep?: number;
  /** Local hour from which the day's backup is due (default 4). */
  hour?: number;
}

export const snapshotKey = (venueId: string, day: string) => `venues/${venueId}/${day}.json`;
/** The folder that holds all of a venue's snapshot files. */
export const snapshotPrefix = (venueId: string) => `venues/${venueId}/`;
/** Photo files are kept once per storage path (a stored photo never changes: a new photo gets a new path). */
export const mediaKey = (storagePath: string) => `media/${storagePath}`;

/** Takes the venue's backup for its current local day (replacing one taken earlier that day) and prunes old ones. */
export async function backupVenue(d: BackupDeps, venue: Venue, now: Date): Promise<BackupRecord> {
  const day = localDate(now, venue.tz);
  const site = await d.store.getSite(venue.id);
  // Photo files first: a snapshot whose photos are not copied yet is never recorded. Eight at a time.
  const queue = [...site.media];
  const copyNext = async (): Promise<void> => {
    for (let m = queue.shift(); m; m = queue.shift()) {
      const key = mediaKey(m.storage_path);
      if (await d.blobs.has(key)) continue;
      const file = await d.store.readMediaObject(m.storage_path);
      if (file) await d.blobs.put(key, file.bytes, file.contentType); // a file already gone from storage cannot be copied; its row still is
    }
  };
  await Promise.all(Array.from({ length: 8 }, copyNext));
  const snap = makeSnapshot(site, now.toISOString(), day);
  const body = JSON.stringify(snap);
  const object_key = snapshotKey(venue.id, day);
  await d.blobs.put(object_key, body, "application/json");
  const rec = await d.store.recordBackup({ venue_id: venue.id, day, taken_at: snap.taken_at, object_key, size_bytes: new TextEncoder().encode(body).length, counts: snapshotCounts(snap) });
  await pruneBackups(d, venue.id);
  return rec;
}

/** Deletes the venue's backups beyond the newest `keep` (file first, then its row, so a failed delete is retried next time). */
export async function pruneBackups(d: BackupDeps, venueId: string): Promise<number> {
  const all = await d.store.listBackups(venueId);
  const old = all.slice(d.keep ?? 3);
  for (const b of old) {
    await d.blobs.delete(b.object_key);
    await d.store.deleteBackupRecord(b.id);
  }
  return old.length;
}

/** Whether the venue's backup for its local day is due at `now`: past the backup hour and not taken yet today. */
export function backupDue(venue: Pick<Venue, "tz">, latestDay: string | undefined, now: Date, hour = 4): boolean {
  const day = localDate(now, venue.tz);
  if (latestDay !== undefined && latestDay >= day) return false;
  return Number(localTime(now, venue.tz).slice(0, 2)) >= hour;
}

export interface DailyBackupReport {
  backed_up: string[];
  failed: string[];
}

/**
 * The global tick's step: backs up every live venue whose backup is due, at most `max` per tick and no new one after `budgetMs`
 * (the tick has 60 s and runs every 5 minutes, so 25 per tick covers 300 venues in an hour). One venue's failure is logged and
 * retried at the next tick; it never stops the others.
 */
export async function runDailyBackups(d: BackupDeps, now: Date, max = 25, budgetMs = 25_000): Promise<DailyBackupReport> {
  const report: DailyBackupReport = { backed_up: [], failed: [] };
  const started = Date.now();
  const [venues, latest] = await Promise.all([d.store.listVenues({ status: "live" }), d.store.latestBackupDays()]);
  for (const v of venues) {
    if (report.backed_up.length + report.failed.length >= max || Date.now() - started > budgetMs) break;
    if (!backupDue(v, latest.get(v.id), now, d.hour ?? 4)) continue;
    try {
      await backupVenue(d, v, now);
      report.backed_up.push(v.id);
    } catch (e) {
      console.error(`[backup] venue ${v.id} failed: ${(e as Error).message}`);
      report.failed.push(v.id);
    }
  }
  return report;
}

export type RestoreResult =
  | { ok: true; change_set_id: string | null; rows: number }
  | { ok: false; code: "not_found" | "missing_file" | "failed"; error: string };

export interface RestoreDeps extends BackupDeps {
  messenger?: Messenger | null;
  now: () => Date;
}

/**
 * Puts the venue's site back to a backup. Missing photo files come back from the backup bucket first, then every difference is
 * applied as ONE change set with source "restore" (never counted against the change limit). `by` decides the chat note: the owner's
 * chats hear about a restore Claudia's team made for them; an owner's own restore from the dashboard is already in front of them.
 * Nothing to change answers ok with change_set_id null.
 */
export async function restoreBackup(d: RestoreDeps, venue: Venue, backupId: string, by: "owner" | "operator"): Promise<RestoreResult> {
  const rec = await d.store.getBackup(backupId);
  if (!rec || rec.venue_id !== venue.id) return { ok: false, code: "not_found", error: "Backup not found." };
  const raw = await d.blobs.get(rec.object_key);
  if (!raw) return { ok: false, code: "missing_file", error: "The backup file is missing from the backup store." };
  let snap;
  try {
    snap = parseSnapshot(new TextDecoder().decode(raw), venue.id);
  } catch (e) {
    return { ok: false, code: "failed", error: (e as Error).message };
  }
  const site = await d.store.getSite(venue.id);
  const changes = restoreChanges(site, snap.site);
  if (changes.length === 0) return { ok: true, change_set_id: null, rows: 0 };
  for (const m of insertedMedia(changes)) {
    if (await d.store.readMediaObject(m.storage_path)) continue;
    const file = await d.blobs.get(mediaKey(m.storage_path));
    if (file) await d.store.writeMediaObject(m.storage_path, file, contentTypeOf(m.storage_path));
  }
  const when = { bg: formatDateTime(rec.taken_at, "bg", venue.tz), en: formatDateTime(rec.taken_at, "en", venue.tz) };
  const nowIso = d.now().toISOString();
  const cs = await d.store.createChangeSet({
    venue_id: venue.id, chat_ref: null,
    summary_bg: `Върнато резервно копие от ${when.bg}`, summary_en: `Restored the backup from ${when.en}`,
    preview_bg: renderPreview(site, changes, "bg", venue.tz, { restore: true }), preview_en: renderPreview(site, changes, "en", venue.tz, { restore: true }),
    source: "restore", status: "proposed", changes,
  });
  const r = await d.store.applyChangeSet(cs.id, nowIso);
  if (r !== "applied") return { ok: false, code: "failed", error: `The restore was not applied (${r}).` };
  if (by === "operator" && d.messenger) {
    for (const m of await d.store.listMembers(venue.id)) {
      if (m.role !== "owner") continue;
      const lang = baseLang(m.lang);
      const text = lang === "en"
        ? `🛟 Claudia's team restored your website to the backup from ${when.en}. If something is not right, send /undo.`
        : `🛟 Екипът на Claudia върна сайта ви към резервното копие от ${when.bg}. Ако нещо не е наред, пратете /undo.`;
      await d.messenger.send(m.chat_ref, text, { proactive: true }).catch((e) => console.error(`[backup] restore note to ${m.chat_ref.split(":")[0]} failed: ${(e as Error).message}`));
    }
  }
  return { ok: true, change_set_id: cs.id, rows: changes.length };
}

function contentTypeOf(path: string): string {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  return ext === "png" ? "image/png" : ext === "webp" ? "image/webp" : ext === "gif" ? "image/gif" : "image/jpeg";
}
