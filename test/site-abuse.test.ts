// Abuse protection for sites anyone can build: blocked names, the check before publishing, the operator's notes, visitor reports.
import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import type { BotDeps } from "@/src/bot/bot";
import { handleInbound } from "@/src/bot/inbound";
import { buildSite, type BuildDeps } from "@/src/builder/build";
import { BUILD_TEMPLATE, chatBuildOf } from "@/src/builder/flow";
import { blockedTerm } from "@/src/domain/blocked-names";
import { deleteCommand, makeNotifyOps, parseOpsChats, type OpsNote } from "@/src/ops/notify";
import { handleReport, REPORTS_PER_IP_PER_HOUR } from "@/src/ops/report";
import { makeModerator, ruleVerdict, type Moderator } from "@/src/server/moderation";
import { pickSlug, slugBase } from "@/src/server/onboarding";
import { createDraft, handlePublish, updateDraft } from "@/src/server/wizard";
import { InMemoryStore } from "@/src/store/memory";
import { slugError } from "@/src/wizard/schema";
import { FakeMessenger, makeDemo } from "./helpers";

const T0 = new Date("2027-01-10T10:00:00Z");
const BASE = "https://app.test";
const CHAT = "tg:7001";

function notes() {
  const got: OpsNote[] = [];
  return { got, notify: async (n: OpsNote) => void got.push(n) };
}

describe("blocked names", () => {
  it.each(["paypal-support", "dsk-login", "revolut-bonus", "kazino-sofia", "sex-shop", "getclaudia", "my-paypalhelp", "nap-refund", "apple-id-verify"])("blocks %s", (a) => {
    expect(blockedTerm(a)).not.toBeNull();
    expect(slugError(a)).not.toBeNull();
  });

  it.each(["napoli", "pineapple-bar", "essex-pub", "kafene-agala", "mangal", "the-bank-bar", "green-apple", "ebi-sushi", "govedo", "coffique", "steam-coffee"])("lets %s through", (a) => {
    expect(blockedTerm(a)).toBeNull();
    expect(slugError(a)).toBeNull();
  });

  it("reads Cyrillic names the way the address spells them", () => {
    expect(blockedTerm(slugBase("Казино Златен шанс"))).toBe("kazino");
    expect(blockedTerm(slugBase("Кафене Ъгъла"))).toBeNull();
  });

  it("never picks an address that carries a blocked word", async () => {
    const store = new InMemoryStore();
    expect(await pickSlug(store, "PayPal Support")).toBe("biz");
    expect(await pickSlug(store, "Кафе Мила")).toBe("kafe-mila");
  });
});

/** A client whose one reply is the given verdict (or an error / refusal). */
function fakeClient(reply: { allowed: boolean; category?: string; reason?: string } | "error" | "refusal", calls: unknown[] = []): Anthropic {
  return {
    beta: {
      messages: {
        create: async (body: unknown) => {
          calls.push(body);
          if (reply === "error") throw new Error("boom");
          if (reply === "refusal") return { stop_reason: "refusal", content: [] };
          return { stop_reason: "tool_use", content: [{ type: "tool_use", id: "t", name: "site_verdict", input: { category: "none", reason: "", ...reply } }] };
        },
      },
    },
  } as unknown as Anthropic;
}

describe("the check before publishing", () => {
  it("refuses a blocked name by the rules, without asking the model", async () => {
    const calls: unknown[] = [];
    const m = makeModerator(fakeClient({ allowed: true }, calls), "m", () => {});
    expect(await m({ name: "DSK Bank Login", texts: [] })).toMatchObject({ ok: false, by: "rules" });
    expect(calls).toHaveLength(0);
    expect(ruleVerdict({ name: "Кафе Мила", texts: [] })).toEqual({ ok: true });
  });

  it("refuses what the model refuses, and sends it the name and the texts", async () => {
    const calls: { messages: { content: { text: string }[] }[] }[] = [];
    const m = makeModerator(fakeClient({ allowed: false, category: "scam", reason: "Asks for card details." }, calls as unknown[]), "m", () => {});
    const v = await m({ name: "Награди", texts: ["Въведете данните на картата си, за да получите наградата."] });
    expect(v).toEqual({ ok: false, by: "model", reason: "scam: Asks for card details." });
    expect(calls[0].messages[0].content[0].text).toContain("данните на картата");
  });

  it("lets a site through when the model allows it, fails or has no client", async () => {
    expect(await makeModerator(fakeClient({ allowed: true }), "m", () => {})({ name: "Кафе Мила", texts: ["Капучино 3"] })).toEqual({ ok: true });
    expect(await makeModerator(fakeClient("error"), "m", () => {})({ name: "Кафе Мила", texts: [] })).toEqual({ ok: true });
    expect(await makeModerator(null, "m")({ name: "Кафе Мила", texts: [] })).toEqual({ ok: true });
    expect(await makeModerator(fakeClient("refusal"), "m", () => {})({ name: "x", texts: [] })).toMatchObject({ ok: false, by: "model" });
  });
});

describe("a site built in the chat", () => {
  async function chatBuild(moderate: Moderator | undefined, name = "Кафене Ъгъла") {
    const demo = await makeDemo();
    const { store } = demo;
    const messenger = new FakeMessenger();
    const queued: [string, string][] = [];
    const ops = notes();
    const bd: BuildDeps = { store, messenger, client: null, model: "m", baseUrl: BASE, now: () => T0, moderate, notifyOps: ops.notify };
    const d: BotDeps = {
      token: "t", store, messenger, baseUrl: BASE, now: () => T0, startRun: () => {}, transcribe: null,
      download: async () => ({ bytes: new Uint8Array([1]), contentType: "image/jpeg" }),
      builder: { createDraft: async (t) => (await createDraft(store, BUILD_TEMPLATE, t)).venue, startBuild: (venueId, chatRef) => void queued.push([venueId, chatRef]), maxPerDay: 50, askPart: false },
    };
    const say = (text: string) => handleInbound(d, { chatRef: CHAT, kind: "text", text, langHint: "bg" });
    const run = async () => {
      for (const [venueId, chatRef] of queued.splice(0)) await buildSite(bd, venueId, chatRef);
    };
    await say("/start NEW");
    await say(name);
    for (const a of ["кафене", "ул. Раковски 5, София", "пон-пет 8-18", "0887 654 321", "Домашни сладкиши.", "Капучино 3,20", "готово", "готово"]) await say(a);
    await run();
    const texts = () => messenger.sent.filter((s) => s.chatRef === CHAT).map((s) => s.text);
    return { store, messenger, ops, say, run, texts, venueId: async () => (await store.findMember(CHAT))!.venue_id };
  }

  it("tells the operator about every new site, with the delete command", async () => {
    const t = await chatBuild(async () => ({ ok: true }));
    const v = await t.store.getVenue(await t.venueId());
    expect(v.status).toBe("live");
    expect(t.ops.got).toHaveLength(1);
    expect(t.ops.got[0].subject).toBe("New preview site: Кафене Ъгъла");
    expect(t.ops.got[0].lines).toContain(`${BASE}/${v.slug}`);
    expect(t.ops.got[0].lines).toContain(deleteCommand(v.slug));
  });

  it("publishes nothing when the check refuses, asks for another name, and tells the operator once a day", async () => {
    const seen: string[][] = [];
    const t = await chatBuild(async (c) => {
      seen.push(c.texts);
      return { ok: false, by: "model", reason: "scam: test" };
    });
    expect(seen[0]).toContain("Капучино 3,20");
    const v = await t.store.getVenue(await t.venueId());
    expect(v.status).toBe("draft");
    expect(chatBuildOf(v)?.step).toBe("name");
    expect(t.texts().at(-1)).toContain("Не можем да публикуваме този сайт");
    expect(t.ops.got.map((n) => n.subject)).toEqual(["Refused a chat-built site: Кафене Ъгъла"]);
    // Another name starts another try: refused again, the owner is told again, the operator is not.
    await t.say("Кафе Мила");
    await t.run();
    expect((await t.store.getVenue(await t.venueId())).status).toBe("draft");
    expect(t.ops.got).toHaveLength(1);
  });
});

describe("a site from the web wizard", () => {
  async function draft(name: string, slug: string) {
    const store = new InMemoryStore();
    const { venue } = await createDraft(store, "classic", T0);
    await updateDraft(store, venue, {
      name,
      slug,
      categories: [{ key: "c", name_bg: "Кафе", name_en: "Coffee", items: [{ key: "i", name_bg: "Капучино", name_en: "Cappuccino", desc_bg: "", desc_en: "", price_eur: 3, allergens: [], image_media_id: null }] }],
    });
    const wd = { store, config: { publicBaseUrl: BASE, rateSalt: "s", maxSitesPerDay: 9, telegramBotUsername: "bot" }, now: () => T0 };
    return { store, wd, id: venue.id };
  }

  it("refuses with 422 and keeps the draft when the check refuses", async () => {
    const t = await draft("Награди", "nagradi");
    const ops = notes();
    let read = "";
    const res = await handlePublish(t.wd, await t.store.getVenue(t.id), {
      moderate: async (c) => {
        read = c.texts.join(" ");
        return { ok: false, by: "model", reason: "scam: x" };
      },
      notifyOps: ops.notify,
    });
    expect(res.status).toBe(422);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("refused");
    expect(read).toContain("Капучино");
    expect((await t.store.getVenue(t.id)).status).toBe("draft");
    expect(ops.got[0].subject).toBe("Refused a wizard site: Награди");
  });

  it("publishes and tells the operator when the check allows it", async () => {
    const t = await draft("Кафе Мила", "kafe-mila");
    const ops = notes();
    const res = await handlePublish(t.wd, await t.store.getVenue(t.id), { moderate: async () => ({ ok: true }), notifyOps: ops.notify });
    expect(res.status).toBe(200);
    expect(ops.got[0].subject).toBe("New site: Кафе Мила");
    expect(ops.got[0].lines).toContain(deleteCommand("kafe-mila"));
  });
});

describe("the operator's notes", () => {
  it("go to each Telegram chat as they are, untranslated", async () => {
    const messenger = new FakeMessenger();
    const notify = makeNotifyOps({ messenger, telegramChats: parseOpsChats("123456, -100777888, nope, tg:5"), emails: ["a@b.c"], email: { apiKey: null, from: "x" }, log: () => {} });
    await notify({ subject: "New site: X", lines: ["https://x", deleteCommand("x")] });
    expect(messenger.sent.map((s) => [s.chatRef, s.verbatim])).toEqual([
      ["tg:123456", true],
      ["tg:-100777888", true],
    ]);
    expect(messenger.sent[0].text).toBe("New site: X\n\nhttps://x\nnpm run site:delete -- --slug x");
  });
});

describe("Report this site", () => {
  async function setup() {
    const demo = await makeDemo();
    const ops = notes();
    const venue = await demo.store.getVenue(demo.venue.id);
    const d = { store: demo.store, notifyOps: ops.notify, rateSalt: "s", siteUrl: (s: string) => `${BASE}/${s}`, now: () => T0 };
    const post = (body: unknown, ip = "1.2.3.4") => handleReport(d, new Request(`${BASE}/api/report`, { method: "POST", headers: { "x-forwarded-for": ip }, body: JSON.stringify(body) }));
    return { ops, venue, post };
  }

  it("tells the operator, with the visitor's words and the delete command", async () => {
    const t = await setup();
    const res = await t.post({ slug: t.venue.slug, reason: "scam", note: "  asks for\n my card  " });
    expect(res.status).toBe(200);
    expect(t.ops.got[0].subject).toBe(`Report about ${t.venue.slug}: scam`);
    expect(t.ops.got[0].lines).toContain("Visitor wrote: asks for my card");
    expect(t.ops.got[0].lines).toContain(deleteCommand(t.venue.slug));
  });

  it("refuses bad input and unknown sites", async () => {
    const t = await setup();
    expect((await t.post({ slug: t.venue.slug, reason: "boring" })).status).toBe(400);
    expect((await t.post({ slug: "nobody-here", reason: "scam" }, "9.9.9.9")).status).toBe(404);
    expect(t.ops.got).toHaveLength(0);
  });

  it("limits one visitor, and notes about one site", async () => {
    const t = await setup();
    for (let i = 0; i < REPORTS_PER_IP_PER_HOUR; i++) expect((await t.post({ slug: t.venue.slug, reason: "other" })).status).toBe(200);
    expect((await t.post({ slug: t.venue.slug, reason: "other" })).status).toBe(429);
    expect((await t.post({ slug: t.venue.slug, reason: "other" }, "5.6.7.8")).status).toBe(200);
    expect(t.ops.got).toHaveLength(5); // the sixth accepted report is counted, not sent
  });
});
