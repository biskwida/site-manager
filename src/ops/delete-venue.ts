// src/ops/delete-venue.ts
// Server-only. Deletes a venue with everything that belongs to it, in an order that can be run again after a failure:
//   1. its backups: every snapshot file and every photo copy under the venue's folders in the backup bucket, and the venue_backups rows;
//   2. its own Vercel project, when it has one (a preview has none);
//   3. the photo files in storage and the venue's rows (members, menu, texts, change log, connections go with the venue).
// The venue's rows go last: while they exist the delete can be repeated, and nothing that names the venue is left behind.
// Used by the end of an unpaid preview (src/billing/preview-delete.ts) and by `npm run site:delete`.
import { mediaKey, snapshotPrefix } from "../backup/run";
import type { BlobStore } from "../backup/blob";
import type { Deployer } from "../deploy/types";
import type { Venue } from "../domain/types";
import type { Store } from "../store/types";

export interface DeleteVenueDeps {
  store: Store;
  /** The backup bucket; null/undefined = this environment keeps no backups (BACKUP_S3_* not set). */
  blobs?: BlobStore | null;
  /** Deletes the venue's own provider project; null/undefined = this environment cannot (no VERCEL_TOKEN). */
  deployer?: Deployer | null;
}

export interface DeleteVenueReport {
  /** Backup snapshots removed (file and row). */
  backups: number;
  /** Photo copies removed from the backup bucket. */
  backup_photos: number;
  /** "deleted" / "gone" (404 at the provider) / "none" (the venue had no project) / "left" (leaveProvider: this environment could not delete it). */
  provider: "deleted" | "gone" | "none" | "left";
}

/** Thrown before anything of the venue's own is deleted, so the caller can fix the cause and run the delete again. */
export class DeleteVenueError extends Error {}

/**
 * `leaveProvider` (the operator's command only): go on when this environment cannot delete the venue's provider project, which is
 * then left where it is ("left" in the report) for the operator to delete by hand. Without it that case throws.
 */
export async function deleteVenueFully(d: DeleteVenueDeps, venue: Venue, opts: { leaveProvider?: boolean } = {}): Promise<DeleteVenueReport> {
  const report: DeleteVenueReport = { backups: 0, backup_photos: 0, provider: "none" };

  // 1. Backups: everything under the venue's two folders in the backup bucket (photo copies are keyed by storage path, and a venue's
  //    photos live under "<venue id>/"), listed from the bucket itself so a copy no snapshot names any more goes too. Then the rows.
  const records = await d.store.listBackups(venue.id);
  if (records.length > 0 && !d.blobs) throw new DeleteVenueError(`venue ${venue.slug} has ${records.length} backups but this environment has no backup bucket (BACKUP_S3_*): their files would be left behind`);
  if (d.blobs) {
    for (const key of await d.blobs.list(mediaKey(`${venue.id}/`))) {
      await d.blobs.delete(key);
      report.backup_photos++;
    }
    const snapshots = new Set([...(await d.blobs.list(snapshotPrefix(venue.id))), ...records.map((r) => r.object_key)]);
    for (const key of snapshots) await d.blobs.delete(key);
    for (const r of records) await d.store.deleteBackupRecord(r.id);
    report.backups = snapshots.size;
  }

  // 2. The venue's own provider project.
  const deploy = venue.deploy;
  if (deploy?.project_id) {
    if (!d.deployer || d.deployer.provider !== deploy.provider) {
      if (!opts.leaveProvider) throw new DeleteVenueError(`venue ${venue.slug} has a ${deploy.provider} project (${deploy.project_id}) that this environment cannot delete (its deployer is ${d.deployer?.provider ?? "none"})`);
      report.provider = "left";
    } else {
      try {
        await d.deployer.deleteSite(deploy.project_id);
        report.provider = "deleted";
      } catch (e) {
        if ((e as { status?: unknown }).status !== 404) throw new DeleteVenueError(`deleting the provider project ${deploy.project_id} failed: ${e instanceof Error ? e.message : String(e)}`);
        report.provider = "gone";
      }
    }
  }

  // 3. The photo files and the rows.
  await d.store.deleteVenue(venue.id, { withStorage: true });
  return report;
}
