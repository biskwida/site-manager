// test/supabase-storage-cleanup.test.ts
// SupabaseStore.deleteVenue({ withStorage: true }) offline. A storage listing shows a folder as an entry without an id, and the
// cleanup used to delete only the files at the top of the venue's folder. A site built in the chat keeps its photos two folders
// down (build/menu/, build/place/), so the photos of every cancelled or abandoned build stayed in the public bucket for good. The
// in-memory store deletes by path prefix and never showed it.
import { describe, expect, it } from "vitest";
import { SupabaseStore } from "@/src/store/supabase";

const VENUE = "6f1c2a52-6a0b-4d4e-9d55-2f1c0e5a7b11";
const OTHER = "0b0e7d0c-0f3c-4c53-9f0a-1c1b5f1f7a01";

/** A bucket that lists like Supabase Storage: one level at a time, folders as entries with id null, at most `limit` entries. */
function fakeDb(paths: string[], o: { removeError?: string } = {}) {
  const files = new Set(paths);
  const lists: string[] = [];
  const bucket = {
    list: async (folder: string, opts: { limit: number }) => {
      lists.push(folder);
      const seen = new Map<string, { name: string; id: string | null }>();
      for (const p of files) {
        if (!p.startsWith(`${folder}/`)) continue;
        const [head, ...rest] = p.slice(folder.length + 1).split("/");
        if (!seen.has(head)) seen.set(head, { name: head, id: rest.length ? null : `id-${head}` });
      }
      return { data: [...seen.values()].slice(0, opts.limit), error: null };
    },
    remove: async (gone: string[]) => {
      if (o.removeError) return { data: null, error: { message: o.removeError } };
      for (const p of gone) files.delete(p);
      return { data: [], error: null };
    },
  };
  const deleted: string[] = [];
  const db = {
    storage: { from: () => bucket },
    from: () => ({ delete: () => ({ eq: async (_col: string, id: string) => (deleted.push(id), { error: null }) }) }),
  };
  return { db, files, lists, deleted };
}
const store = (db: unknown) => {
  const s = new SupabaseStore("http://localhost:54321", "test-key");
  (s as unknown as { db: unknown }).db = db;
  return s;
};

describe("SupabaseStore.deleteVenue with storage", () => {
  it("removes the photos of a chat build, which sit in folders under the venue's folder", async () => {
    const place = Array.from({ length: 150 }, (_, i) => `${VENUE}/build/place/p${i}.jpg`); // more than one page
    const f = fakeDb([`${VENUE}/cover.jpg`, `${VENUE}/build/menu/m1.jpg`, `${VENUE}/build/menu/m2.jpg`, ...place, `${OTHER}/cover.jpg`, `${OTHER}/build/place/x.jpg`]);
    await store(f.db).deleteVenue(VENUE, { withStorage: true });
    expect([...f.files].sort()).toEqual([`${OTHER}/build/place/x.jpg`, `${OTHER}/cover.jpg`]); // another venue's files are never touched
    expect(f.deleted).toEqual([VENUE]);
    expect(f.lists.every((l) => l === VENUE || l.startsWith(`${VENUE}/`))).toBe(true);
  });

  it("does nothing to storage without the option, and for a venue with no files", async () => {
    const f = fakeDb([`${VENUE}/build/menu/m1.jpg`]);
    await store(f.db).deleteVenue(VENUE);
    expect(f.files.size).toBe(1);
    const empty = fakeDb([]);
    await store(empty.db).deleteVenue(VENUE, { withStorage: true });
    expect(empty.deleted).toEqual([VENUE]);
  });

  it("stops with an error, and keeps the venue, when storage refuses", async () => {
    const f = fakeDb([`${VENUE}/build/menu/m1.jpg`], { removeError: "denied" });
    await expect(store(f.db).deleteVenue(VENUE, { withStorage: true })).rejects.toThrow(/storage remove .*denied/);
    expect(f.deleted).toEqual([]);
  });
});
