// test/agent-connect-tool.test.ts
// connect_social: the owner asks in the chat to connect Instagram or Facebook and gets the one-tap link, sent by the tool itself.
import { describe, expect, it } from "vitest";
import { makeConnectLink } from "@/src/connect-link";
import { parseSecretKey } from "@/src/destinations/secrets";
import { SYSTEM_PROMPT } from "@/src/agent/prompt";
import { makeTools, type AgentDeps } from "@/src/agent/tools";
import { FakeMessenger, makeDemo } from "./helpers";
import { call } from "./tool-call";

const T0 = new Date("2026-12-21T09:00:00.000Z");
const BASE = "https://getclaudia.app";
const OWNER = "fb:9001";
const STAFF = "tg:1002";
const link = makeConnectLink(BASE, parseSecretKey("ab".repeat(32)), () => T0);

async function setup(over: Partial<AgentDeps> = {}, chat = OWNER) {
  const demo = await makeDemo();
  if (chat === OWNER) await demo.store.upsertMember({ venue_id: demo.venue.id, chat_ref: OWNER, role: "owner", lang: "en" });
  const messenger = new FakeMessenger();
  const member = (await demo.store.findMember(chat))!;
  const deps: AgentDeps = { store: demo.store, venueId: demo.venue.id, chatRef: chat, member, messenger, now: () => T0, baseUrl: BASE, social: { facebook: false, instagram: false }, socialConnect: { facebook: true, instagram: true }, connectLink: link, ...over };
  const texts = () => messenger.sent.filter((m) => m.chatRef === chat).map((m) => m.text);
  return { ...demo, messenger, deps, texts, tools: makeTools(deps), token: await demo.store.getAdminToken(demo.venue.id) };
}

describe("connect_social", () => {
  it("is there when this deployment can connect a network, and not otherwise", async () => {
    expect((await setup()).tools.map((t) => t.name)).toContain("connect_social");
    expect((await setup({ socialConnect: { facebook: false, instagram: true } })).tools.map((t) => t.name)).toContain("connect_social");
    for (const socialConnect of [undefined, null, { facebook: false, instagram: false }]) expect((await setup({ socialConnect })).tools.map((t) => t.name)).not.toContain("connect_social");
    expect(SYSTEM_PROMPT).toContain("20. Connecting Instagram and Facebook: when the connect_social tool exists");
  });

  it("sends the owner the one-tap Instagram link in their chat, on Messenger too, and tells the model not to write a link", async () => {
    const s = await setup();
    const r = await call(s.tools, "connect_social", { network: "instagram" });
    const url = link({ venueId: s.venue.id, kind: "instagram" });
    expect(s.texts()).toEqual([`Connect your Instagram in one tap:\n${url}\n\nIt opens the network's own sign-in. Nothing is posted until you approve a post here with ✅. The link works for one hour.`]);
    expect(s.texts()[0]).not.toContain(s.token); // the key to the dashboard is not in a message people may forward
    expect(r).toMatchObject({ sent: ["instagram"], already_connected: [], unavailable: [] });
    expect(String(r.note)).toContain("Write no link yourself");
    expect(JSON.stringify(r)).not.toContain(s.token); // the key goes to the chat, never back through the model
  });

  it("sends both links for \"both\", in Bulgarian for a Bulgarian owner, and says which one is connected already", async () => {
    const s = await setup({ social: { facebook: true, instagram: false } }, "tg:1001");
    const r = await call(s.tools, "connect_social", { network: "both" });
    expect(s.texts()).toEqual([
      `Свържете вашия Instagram с едно докосване:\n${link({ venueId: s.venue.id, kind: "instagram" })}\n\nСвържете вашата Facebook страница с едно докосване:\n${link({ venueId: s.venue.id, kind: "facebook" })}\n\nОтваря се входът на самата мрежа. Нищо не се публикува, докато не одобрите публикация тук с ✅. Линкът важи един час.`,
    ]);
    expect(r).toMatchObject({ sent: ["instagram", "facebook"], already_connected: ["facebook"] });
  });

  it("sends nothing for a network this deployment cannot connect, and says so", async () => {
    const s = await setup({ socialConnect: { facebook: false, instagram: true } });
    expect(await call(s.tools, "connect_social", { network: "facebook" })).toMatchObject({ sent: [], unavailable: ["facebook"] });
    expect(s.texts()).toEqual([]);
    expect(await call(s.tools, "connect_social", { network: "both" })).toMatchObject({ sent: ["instagram"], unavailable: ["facebook"] });
    expect(s.texts()).toHaveLength(1);
    expect(s.texts()[0]).not.toContain("Facebook Page");
  });

  it("never hands the key link to staff", async () => {
    const s = await setup({}, STAFF);
    const r = await call(s.tools, "connect_social", { network: "instagram" });
    expect(String(r.error)).toContain("only the owner's decision");
    expect(s.messenger.sent).toEqual([]);
  });

  it("sends the account dashboard, without the key, when the venue has an owner account", async () => {
    const s = await setup();
    s.store.hasOwnerAccount = async () => true;
    const r = await call(s.tools, "connect_social", { network: "instagram" });
    expect(s.texts()).toEqual([`Connecting is done in the dashboard, on the "Facebook and Instagram" card. Log in with your email:\n${BASE}/dashboard/agala`]);
    expect(r).toMatchObject({ sent: ["dashboard"] });
    expect(s.texts()[0]).not.toContain(s.token);
  });
});
