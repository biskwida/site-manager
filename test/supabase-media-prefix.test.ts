// test/supabase-media-prefix.test.ts
// SupabaseStore.listMediaByPathPrefix offline. The live contract (test/store-supabase.test.ts) runs only with SUPABASE_CONTRACT=1, and
// the in-memory store never threw here, so this pins what production does with an empty answer: an empty list, never an error. Seen
// live twice: every first restyle failed (2026-10-24), and every site built in the chat failed at its first photo and at the build
// itself (2026-12-21), with "listMediaByPathPrefix: not found".
import { describe, expect, it } from "vitest";
import { SupabaseStore } from "@/src/store/supabase";

type Result = { data: unknown; error: { message: string } | null };

/** Chainable stand-in for the Supabase client: records the steps of the one query, answers with `result`. */
function fakeClient(result: Result) {
  const steps: [string, unknown[]][] = [];
  const q: Record<string, unknown> = {};
  for (const m of ["select", "eq", "like", "gte", "lt", "order"]) q[m] = (...args: unknown[]) => (steps.push([m, args]), q);
  q.then = (ok: (r: Result) => unknown, fail: (e: unknown) => unknown) => Promise.resolve(result).then(ok, fail);
  return { steps, client: { from: (table: string) => (steps.push(["from", [table]]), q) } };
}
const VENUE = "6f1c2a52-6a0b-4d4e-9d55-2f1c0e5a7b11";
const store = (client: unknown) => {
  const s = new SupabaseStore("http://localhost:54321", "test-key");
  (s as unknown as { db: unknown }).db = client;
  return s;
};

describe("SupabaseStore.listMediaByPathPrefix", () => {
  it("answers an empty list when no file is under the prefix", async () => {
    const { steps, client } = fakeClient({ data: [], error: null });
    expect(await store(client).listMediaByPathPrefix(VENUE, "build/menu/")).toEqual([]);
    expect(steps).toEqual([
      ["from", ["media"]],
      ["select", ["*"]],
      ["eq", ["venue_id", VENUE]],
      ["like", ["storage_path", `${VENUE}/build/menu/%`]],
      ["order", ["created_at", { ascending: true }]],
    ]);
  });

  it("returns the rows it gets, oldest first as asked", async () => {
    const row = { id: "0b0e7d0c-0f3c-4c53-9f0a-1c1b5f1f7a01", venue_id: VENUE, storage_path: `${VENUE}/build/place/a.jpg`, public_url: "https://x.supabase.co/a.jpg", content_type: "image/jpeg", created_at: "2026-12-21T00:23:16Z" };
    const { client } = fakeClient({ data: [row], error: null });
    const got = await store(client).listMediaByPathPrefix(VENUE, "build/place/");
    expect(got.map((m) => m.storage_path)).toEqual([`${VENUE}/build/place/a.jpg`]);
  });

  it("still throws on a database error", async () => {
    const { client } = fakeClient({ data: null, error: { message: "boom" } });
    await expect(store(client).listMediaByPathPrefix(VENUE, "build/menu/")).rejects.toThrow(/listMediaByPathPrefix: boom/);
  });
});
