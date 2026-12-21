// scripts/site-delete.mts
// npm run site:delete [-- --slug my-cafe]
// Deletes a venue (typically one created by the wizard or in the chat) with everything that belongs to it (src/ops/delete-venue.ts):
// its backups, its provider project, its photo files and its rows. Asks for the slug, prints what will go, asks for the slug again.
// Never prints secrets: no admin token, no invite codes, no env values.
import { stdin, stdout } from "node:process";
import { createInterface } from "node:readline/promises";
import { DeleteVenueError, deleteVenueFully } from "../src/ops/delete-venue";
import { makeServerDeps } from "../src/server/deps";

const i = process.argv.indexOf("--slug");
const slugArg = i > 0 ? (process.argv[i + 1] ?? "") : "";
const rl = createInterface({ input: stdin, output: stdout });
// Read answers through the line iterator, not rl.question: it buffers lines, so piped input (and EOF) behave like typing.
const lines = rl[Symbol.asyncIterator]();
async function ask(q: string): Promise<string> {
  stdout.write(q);
  const r = await lines.next();
  return r.done ? "" : String(r.value);
}

const slug = (slugArg || (await ask("Slug of the site to delete: "))).trim();
if (!slug) {
  rl.close();
  console.error("No slug given; nothing deleted.");
  process.exit(1);
}
// The memory store logs the demo venue's admin link (with its key) on start: drop any log line that carries a key.
const deps = await makeServerDeps({ defer: (fn) => void fn(), log: (line) => void (line.includes("key=") || console.log(line)) });
const venue = await deps.store.getVenueBySlug(slug);
if (!venue) {
  rl.close();
  console.error(`No venue "${slug}"; nothing deleted.`);
  process.exit(1);
}
const deploy = venue.deploy;
console.log(`venue:          ${venue.name || "(unnamed draft)"} (${venue.id}), status ${venue.status}, template ${venue.template}${deps.isMemory ? " [MEMORY store]" : ""}`);
console.log(`vercel project: ${deploy ? `${deploy.project_id} (${deploy.provider}, ${deploy.status}${deploy.url ? `, ${deploy.url}` : ""})` : "none"}`);
console.log(`site:           ${deps.config.publicBaseUrl}/${venue.slug}`);
const backups = await deps.store.listBackups(venue.id);
console.log(`backups:        ${backups.length}${backups.length > 0 && !deps.backups ? " (this environment has no backup bucket, BACKUP_S3_*: the delete will stop before anything is removed)" : ""}`);
console.log(
  "This deletes the venue, its menu, texts, members, invites, admin token, change log, photos (rows and files) and backups" +
    (deploy ? ", and the provider project above" : "") +
    ". It cannot be undone.",
);
const again = (await ask("Type the slug again to confirm: ")).trim();
rl.close();
if (again !== slug) {
  console.error("Slug did not match; nothing deleted.");
  process.exit(1);
}
try {
  const r = await deleteVenueFully({ store: deps.store, blobs: deps.backups?.blobs ?? null, deployer: deps.deployer }, venue, { leaveProvider: true });
  if (deploy && !deploy.project_id) console.log(`deploy record has no provider project id (status ${deploy.status}); nothing to delete at the provider`);
  else if (r.provider === "deleted") console.log(`provider project ${deploy?.project_id} deleted (${deploy?.provider})`);
  else if (r.provider === "gone") console.log(`provider project ${deploy?.project_id} was already gone (404)`);
  else if (r.provider === "left")
    console.log(`provider project ${deploy?.project_id} NOT deleted: it was created with "${deploy?.provider}" but this environment's deployer is "${deps.deployer?.provider ?? "none (no VERCEL_TOKEN)"}". Delete it in the Vercel dashboard if it exists.`);
  console.log(`venue "${slug}" deleted, with its photo files, ${r.backups} backups and ${r.backup_photos} photo copies in the backup bucket.`);
} catch (e) {
  // DeleteVenueError and VercelError messages are short and secret-free. The venue's rows go last, so the delete can be run again.
  console.error(`${e instanceof Error ? e.message : String(e)}. ${e instanceof DeleteVenueError ? "The venue was NOT deleted" : "The delete did not finish"}; fix the cause and run again.`);
  process.exit(1);
}
