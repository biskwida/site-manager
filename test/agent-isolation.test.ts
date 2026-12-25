// test/agent-isolation.test.ts — anyone with the link can build a site and write to Claudia, so one business must never reach another.
// Two businesses in one store: the agent of the first gets the second one's ids and must read, change, cancel and undo nothing of it.
import { expect, it } from "vitest";
import { makeTools } from "@/src/agent/tools";
import { seedDemo } from "@/src/seed/demo";
import { FakeMessenger, makeDemo } from "./helpers";

const NOW = new Date("2027-01-13T08:00:00.000Z");

async function twoBusinesses() {
  const a = await makeDemo();
  const other = await seedDemo(a.store, "other-cafe");
  const name = "Тайното кафене";
  await a.store.updateVenue(other.venue.id, { name, phone: "+359 888 999 000" });
  const member = (await a.store.findMember("tg:1001"))!;
  const list = makeTools({ store: a.store, venueId: a.venue.id, chatRef: "tg:1001", member, messenger: new FakeMessenger(), now: () => NOW, baseUrl: "https://site.example" });
  const run = async (tool: string, input: unknown = {}) => (await (list.find((t) => t.name === tool)!.run as (x: unknown) => Promise<string>)(input)) as string;
  const set = async (applied = false) => {
    const cs = await a.store.createChangeSet({ venue_id: other.venue.id, chat_ref: "tg:2001", summary_bg: "Чужда промяна", summary_en: "Other change", preview_bg: "p", preview_en: "p", source: "text", status: "proposed", changes: [] });
    if (applied) await a.store.applyChangeSet(cs.id, NOW.toISOString());
    return cs;
  };
  return { a, other, name, run, set };
}

it("reads show nothing of the other business", async () => {
  const { other, name, run, set } = await twoBusinesses();
  await set();
  const all = (await Promise.all([run("get_site"), run("get_menu"), run("list_changes", { limit: 20 })])).join("\n");
  for (const secret of [name, "999 000", "Чужда промяна", "Other change", other.venue.id, other.items[0].id]) expect(all).not.toContain(secret);
});

it("the other business's dishes, photos and proposals cannot be changed, cancelled or undone", async () => {
  const { a, other, run, set } = await twoBusinesses();
  const S = { summary_bg: "Промяна", summary_en: "Change" };
  const photo = await a.store.saveMedia(other.venue.id, new Uint8Array([0xff, 0xd8, 0xff]), "image/jpeg");
  const waiting = await set();
  const applied = await set(true);
  const tries: [string, unknown][] = [
    ["propose_changes", { ...S, changes: [{ op: "set_price", item_id: other.items[0].id, price_eur: 1 }] }],
    ["propose_changes", { ...S, changes: [{ op: "set_cover_image", media_id: photo.id }] }],
    ["cancel_change_set", { change_set_id: waiting.id }],
    ["undo", { change_set_id: applied.id }],
  ];
  for (const [tool, input] of tries) expect(JSON.parse(await run(tool, input)), `${tool} ${JSON.stringify(input)}`).toHaveProperty("error");
  expect((await a.store.getChangeSet(waiting.id)).status).toBe("proposed");
  expect((await a.store.getChangeSet(applied.id)).status).toBe("applied");
  expect(await a.store.listChangeSets(a.venue.id, { limit: 50 })).toEqual([]);
});
