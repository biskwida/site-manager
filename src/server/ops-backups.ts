// src/server/ops-backups.ts
// Server-only. Claudia's own backups page (/ops/backups, 2026-12-10): every live venue with its daily backups, "Back up now" and
// "Put back". Only signed-in accounts whose email is in OPS_EMAILS get in; everyone else sees the same 404 as a missing page.
import { backupVenue, restoreBackup, type BackupDeps, type RestoreResult } from "../backup/run";
import type { Messenger } from "../bot/messenger";
import type { BackupRecord, Store } from "../store/types";
import { localDate } from "../time";
import type { SessionUser } from "./session";

export function isOpsUser(user: Pick<SessionUser, "email"> | null, opsEmails: readonly string[]): boolean {
  return !!user && !!user.email && opsEmails.includes(user.email.trim().toLowerCase());
}

export interface OpsVenueRow {
  id: string;
  slug: string;
  name: string;
  tz: string;
  backups: Pick<BackupRecord, "id" | "day" | "taken_at" | "counts" | "size_bytes">[];
  /** No backup for the venue's current local day or the one before: the nightly run missed it. */
  stale: boolean;
}

export async function opsBackupsOverview(store: Store, now: Date): Promise<OpsVenueRow[]> {
  const venues = await store.listVenues({ status: "live" });
  const rows: OpsVenueRow[] = [];
  for (const v of venues) {
    const backups = (await store.listBackups(v.id)).map((b) => ({ id: b.id, day: b.day, taken_at: b.taken_at, counts: b.counts, size_bytes: b.size_bytes }));
    const today = localDate(now, v.tz);
    const yesterday = localDate(new Date(now.getTime() - 86_400_000), v.tz);
    rows.push({ id: v.id, slug: v.slug, name: v.name, tz: v.tz, backups, stale: !backups.some((b) => b.day === today || b.day === yesterday) });
  }
  // Venues without a recent backup first: those are the ones to look at.
  return rows.sort((a, b) => Number(b.stale) - Number(a.stale) || a.name.localeCompare(b.name));
}

export type OpsAction = { action: "backup_now"; venue_id: string } | { action: "restore"; venue_id: string; backup_id: string };

export function parseOpsAction(body: unknown): OpsAction | null {
  const b = body as Record<string, unknown> | null;
  if (!b || typeof b.venue_id !== "string") return null;
  if (b.action === "backup_now") return { action: "backup_now", venue_id: b.venue_id };
  if (b.action === "restore" && typeof b.backup_id === "string") return { action: "restore", venue_id: b.venue_id, backup_id: b.backup_id };
  return null;
}

export async function opsBackupAction(d: BackupDeps & { messenger: Messenger | null; now: () => Date }, a: OpsAction): Promise<{ ok: boolean; error?: string } & Partial<RestoreResult>> {
  const venue = await d.store.findVenueById(a.venue_id);
  if (!venue) return { ok: false, error: "Venue not found." };
  if (a.action === "backup_now") {
    try {
      await backupVenue(d, venue, d.now());
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  }
  return restoreBackup(d, venue, a.backup_id, "operator");
}
