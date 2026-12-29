// test/telegram-moved.test.ts
import { describe, expect, it } from "vitest";
import { handleMovedTelegramRequest, movedLink, movedText } from "@/src/server/telegram-moved";

type Call = { url: string; body: Record<string, unknown> };
function fakeFetch(calls: Call[]): typeof fetch {
  return (async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), body: JSON.parse(String(init?.body)) });
    return new Response(JSON.stringify({ ok: true, result: {} }));
  }) as unknown as typeof fetch;
}
const req = (update: unknown, secret = "s3cret") =>
  new Request("http://localhost/api/telegram-moved", { method: "POST", headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": secret }, body: JSON.stringify(update) });
const deps = (calls: Call[]) => ({ secret: "s3cret", oldToken: "111:old", newUsername: "claudia_test_bot", fetch: fakeFetch(calls) });

describe("movedLink", () => {
  it("keeps a /start code and drops anything else", () => {
    expect(movedLink("claudia_test_bot", "/start ABCD2345")).toBe("https://t.me/claudia_test_bot?start=ABCD2345");
    expect(movedLink("claudia_test_bot", "/start NEW")).toBe("https://t.me/claudia_test_bot?start=NEW");
    expect(movedLink("claudia_test_bot", "/start")).toBe("https://t.me/claudia_test_bot");
    expect(movedLink("claudia_test_bot", "здрасти")).toBe("https://t.me/claudia_test_bot");
    expect(movedLink("claudia_test_bot", "/start a<b")).toBe("https://t.me/claudia_test_bot");
  });
});

describe("handleMovedTelegramRequest", () => {
  it("is off (404) without the old token or the new username", async () => {
    expect((await handleMovedTelegramRequest(req({}), { ...deps([]), oldToken: null })).status).toBe(404);
    expect((await handleMovedTelegramRequest(req({}), { ...deps([]), newUsername: null })).status).toBe(404);
  });
  it("rejects a wrong secret", async () => {
    const calls: Call[] = [];
    expect((await handleMovedTelegramRequest(req({}, "nope"), deps(calls))).status).toBe(401);
    expect(calls).toHaveLength(0);
  });
  it("answers a private message with the pointer and a button carrying the /start code", async () => {
    const calls: Call[] = [];
    const res = await handleMovedTelegramRequest(req({ message: { chat: { id: 42, type: "private" }, text: "/start ABCD2345" } }), deps(calls));
    expect(res.status).toBe(200);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://api.telegram.org/bot111:old/sendMessage");
    expect(calls[0].body.chat_id).toBe(42);
    expect(calls[0].body.text).toBe(movedText("claudia_test_bot"));
    expect(calls[0].body.reply_markup).toEqual({ inline_keyboard: [[{ text: "Open @claudia_test_bot", url: "https://t.me/claudia_test_bot?start=ABCD2345" }]] });
  });
  it("answers an old button press too, and stays silent in groups", async () => {
    const calls: Call[] = [];
    await handleMovedTelegramRequest(req({ callback_query: { id: "cb1", message: { chat: { id: 42, type: "private" } } } }), deps(calls));
    expect(calls.map((c) => c.url.split("/").pop())).toEqual(["answerCallbackQuery", "sendMessage"]);
    const group: Call[] = [];
    await handleMovedTelegramRequest(req({ message: { chat: { id: -100, type: "group" }, text: "hi" } }), deps(group));
    expect(group).toHaveLength(0);
  });
});
