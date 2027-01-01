// test/meta-parse.test.ts
import { describe, expect, it } from "vitest";
import { parseMetaWebhook } from "@/src/channels/meta/parse";

const deps = { waDownload: async (id: string) => ({ bytes: new Uint8Array([1]), contentType: `wa:${id}` }), fetchUrl: async (url: string) => ({ bytes: new Uint8Array([2]), contentType: `url:${url}` }) };
const page = (messaging: unknown[], object = "page") => ({ object, entry: [{ id: "PAGE1", time: 1, messaging }] });
const wa = (value: Record<string, unknown>) => ({ object: "whatsapp_business_account", entry: [{ id: "WABA1", changes: [{ field: "messages", value: { messaging_product: "whatsapp", metadata: { display_phone_number: "1555", phone_number_id: "PNID" }, ...value } }] }] });

describe("parseMetaWebhook: Messenger and Instagram", () => {
  it("turns a Get Started tap without a referral into an empty text message", () => {
    const out = parseMetaWebhook(page([
      { sender: { id: "504" }, recipient: { id: "PAGE1" }, timestamp: 12, postback: { mid: "m12", title: "Get Started", payload: "GET_STARTED" } },
    ]), deps);
    expect(out).toEqual([{ chatRef: "fb:504", kind: "text", text: "", eventId: "m12" }]);
    expect(out[0].referralCode).toBeUndefined();
  });
  it("keeps a referral code that arrives on the message itself, with the text", () => {
    const out = parseMetaWebhook(page([
      { sender: { id: "503" }, recipient: { id: "PAGE1" }, timestamp: 11, message: { mid: "m11", text: "Здравейте", referral: { ref: "QRST2345", source: "SHORTLINK", type: "OPEN_THREAD" } } },
    ], "instagram"), deps);
    expect(out).toEqual([{ chatRef: "ig:503", kind: "text", text: "Здравейте", referralCode: "QRST2345", messageRef: "m11", eventId: "m11" }]);
  });
  it("maps text, image, audio, quick reply, postback, referral and skips echoes/reads", async () => {
    const out = parseMetaWebhook(page([
      { sender: { id: "500" }, recipient: { id: "PAGE1" }, timestamp: 1, message: { mid: "m1", text: "Капучиното става 3,20" } },
      { sender: { id: "500" }, recipient: { id: "PAGE1" }, timestamp: 2, message: { mid: "m2", text: "корица", attachments: [{ type: "image", payload: { url: "https://cdn/x.jpg" } }] } },
      { sender: { id: "500" }, recipient: { id: "PAGE1" }, timestamp: 3, message: { mid: "m3", attachments: [{ type: "audio", payload: { url: "https://cdn/v.mp4" } }] } },
      { sender: { id: "500" }, recipient: { id: "PAGE1" }, timestamp: 4, message: { mid: "m4", text: "✅ Приложи", quick_reply: { payload: "cs:apply:abc" } } },
      { sender: { id: "500" }, recipient: { id: "PAGE1" }, timestamp: 5, postback: { mid: "m5", title: "✅ Приложи", payload: "cs:apply:abc" } },
      { sender: { id: "501" }, recipient: { id: "PAGE1" }, timestamp: 6, postback: { mid: "m6", title: "Get Started", payload: "GET_STARTED", referral: { ref: "ABCD2345", source: "SHORTLINK", type: "OPEN_THREAD" } } },
      { sender: { id: "502" }, recipient: { id: "PAGE1" }, timestamp: 7, referral: { ref: "WXYZ6789", source: "SHORTLINK", type: "OPEN_THREAD" } },
      { sender: { id: "PAGE1" }, recipient: { id: "500" }, timestamp: 8, message: { mid: "m8", is_echo: true, text: "echo" } },
      { sender: { id: "500" }, recipient: { id: "PAGE1" }, timestamp: 9, read: { watermark: 9 } },
      { sender: { id: "500" }, recipient: { id: "PAGE1" }, timestamp: 10, message: { mid: "m10", attachments: [{ type: "video", payload: { url: "https://cdn/v.mp4" } }] } },
    ]), deps);
    expect(out.map((m) => [m.chatRef, m.kind, m.text ?? "", m.referralCode ?? "", m.eventId])).toEqual([
      ["fb:500", "text", "Капучиното става 3,20", "", "m1"],
      ["fb:500", "photo", "корица", "", "m2"],
      ["fb:500", "voice", "", "", "m3"],
      ["fb:500", "button", "cs:apply:abc", "", "m4"],
      ["fb:500", "button", "cs:apply:abc", "", "m5"],
      ["fb:501", "text", "", "ABCD2345", "m6"],
      ["fb:502", "text", "", "WXYZ6789", "502:7"],
      ["fb:500", "video", "", "", "m10"],
    ]);
    expect(await out[1].media!.download()).toMatchObject({ contentType: "url:https://cdn/x.jpg" });
  });
  it("keeps the words of a message that carries a link card: a pasted link is text plus a “fallback” attachment", () => {
    // The first Messenger build (2026-12-21): the owner's Instagram link was dropped for its preview card, and nothing was answered.
    const out = parseMetaWebhook(page([
      { sender: { id: "500" }, recipient: { id: "PAGE1" }, timestamp: 1, message: { mid: "m1", text: "0887 654 321 https://www.instagram.com/ugula.cafe", attachments: [{ type: "fallback", payload: { url: "https://l.facebook.com/l.php?u=https%3A%2F%2Fwww.instagram.com%2Fugula.cafe", title: "Кафене Ъгъла (@ugula.cafe)" } }] } },
      { sender: { id: "500" }, recipient: { id: "PAGE1" }, timestamp: 2, message: { mid: "m2", attachments: [{ type: "fallback", title: "Кафене Ъгъла", url: "https://www.instagram.com/ugula.cafe", payload: null }] } },
      { sender: { id: "500" }, recipient: { id: "PAGE1" }, timestamp: 3, message: { mid: "m3", text: "ето ни на картата", attachments: [{ type: "location", payload: { coordinates: { lat: 42.69, long: 23.32 } } }] } },
      { sender: { id: "500" }, recipient: { id: "PAGE1" }, timestamp: 4, message: { mid: "m4", text: "вижте клипа", attachments: [{ type: "video", payload: { url: "https://cdn/v.mp4" } }] } },
    ]), deps);
    expect(out.map((m) => [m.kind, m.text ?? "", m.eventId])).toEqual([
      ["text", "0887 654 321 https://www.instagram.com/ugula.cafe", "m1"],
      ["text", "https://www.instagram.com/ugula.cafe", "m2"], // a link shared without a word: the link is the message
      ["text", "ето ни на картата", "m3"],
      ["video", "вижте клипа", "m4"], // a video can be posted (Reels, video stories)
    ]);
    expect(out.map((m) => m.media === undefined)).toEqual([true, true, true, false]);
  });
  it("answers what it cannot open (a file, a location, a sticker), takes no sticker for a photo, and stays silent for a story mention", () => {
    const out = parseMetaWebhook(page([
      { sender: { id: "500" }, recipient: { id: "PAGE1" }, timestamp: 1, message: { mid: "m1", attachments: [{ type: "file", payload: { url: "https://cdn/menu.pdf" } }] } },
      { sender: { id: "500" }, recipient: { id: "PAGE1" }, timestamp: 2, message: { mid: "m2", attachments: [{ type: "location", payload: { coordinates: { lat: 42.69, long: 23.32 } } }] } },
      { sender: { id: "500" }, recipient: { id: "PAGE1" }, timestamp: 3, message: { mid: "m3", attachments: [{ type: "image", payload: { url: "https://cdn/like.png", sticker_id: 369239263222822 } }] } },
      { sender: { id: "500" }, recipient: { id: "PAGE1" }, timestamp: 4, message: { mid: "m4", attachments: [{ type: "story_mention", payload: { url: "https://cdn/story" } }] } },
      { sender: { id: "500" }, recipient: { id: "PAGE1" }, timestamp: 5, message: { mid: "m5", attachments: [{ type: "fallback", payload: null }] } },
    ]), deps);
    expect(out.map((m) => [m.kind, m.eventId, m.media === undefined])).toEqual([["other", "m1", true], ["other", "m2", true], ["other", "m3", true]]);
  });
  it("keeps a voice note that comes without a download link, so the sender gets an answer", () => {
    const ev = (payload: unknown) => page([{ sender: { id: "500" }, recipient: { id: "PAGE1" }, timestamp: 1, message: { mid: "m1", attachments: [{ type: "audio", payload }] } }]);
    for (const payload of [null, {}, { url: "" }]) {
      expect(parseMetaWebhook(ev(payload), deps)).toEqual([{ chatRef: "fb:500", kind: "voice", media: undefined, messageRef: "m1", eventId: "m1" }]);
    }
  });
  it("uses the ig: prefix for the instagram object", () => {
    const out = parseMetaWebhook(page([{ sender: { id: "178414" }, recipient: { id: "IG1" }, timestamp: 1, message: { mid: "i1", text: "hi" } }], "instagram"), deps);
    expect(out[0]).toMatchObject({ chatRef: "ig:178414", kind: "text", text: "hi", eventId: "i1" });
  });
});

describe("parseMetaWebhook: WhatsApp", () => {
  it("maps text, image, audio, button replies and skips statuses (Review Focus 4)", async () => {
    const out = parseMetaWebhook(wa({
      contacts: [{ profile: { name: "T" }, wa_id: "359888123456" }],
      messages: [
        { from: "359888123456", id: "wamid.1", timestamp: "1", type: "text", text: { body: "Баницата свърши" } },
        { from: "359888123456", id: "wamid.2", timestamp: "2", type: "image", image: { id: "MEDIA1", mime_type: "image/jpeg", sha256: "x", caption: "дъската" } },
        { from: "359888123456", id: "wamid.3", timestamp: "3", type: "audio", audio: { id: "MEDIA2", mime_type: "audio/ogg; codecs=opus", voice: true } },
        { from: "359888123456", id: "wamid.4", timestamp: "4", type: "interactive", interactive: { type: "button_reply", button_reply: { id: "cs:cancel:abc", title: "❌ Откажи" } } },
        { from: "359888123456", id: "wamid.5", timestamp: "5", type: "button", button: { payload: "cs:apply:abc", text: "✅ Приложи" } },
        { from: "359888123456", id: "wamid.6", timestamp: "6", type: "sticker", sticker: { id: "S" } },
      ],
    }), deps);
    expect(out.map((m) => [m.chatRef, m.kind, m.text ?? "", m.messageRef, m.eventId])).toEqual([
      ["wa:359888123456", "text", "Баницата свърши", "wamid.1", "wamid.1"],
      ["wa:359888123456", "photo", "дъската", "wamid.2", "wamid.2"],
      ["wa:359888123456", "voice", "", "wamid.3", "wamid.3"],
      ["wa:359888123456", "button", "cs:cancel:abc", "wamid.4", "wamid.4"],
      ["wa:359888123456", "button", "cs:apply:abc", "wamid.5", "wamid.5"],
      ["wa:359888123456", "other", "", "wamid.6", "wamid.6"], // a sticker: answered with what works instead
    ]);
    expect(await out[2].media!.download()).toMatchObject({ contentType: "wa:MEDIA2" });
    expect(parseMetaWebhook(wa({ statuses: [{ id: "wamid.9", status: "delivered", timestamp: "9", recipient_id: "359888123456" }] }), deps)).toEqual([]);
    // A document or a location is answered; a reaction and what WhatsApp itself calls unsupported are not messages to Claudia.
    const kinds = (type: string) => parseMetaWebhook(wa({ messages: [{ from: "359888123456", id: "wamid.7", timestamp: "7", type, [type]: { id: "X" } }] }), deps).map((m) => m.kind);
    expect(kinds("document")).toEqual(["other"]);
    expect(kinds("location")).toEqual(["other"]);
    expect(kinds("reaction")).toEqual([]);
    expect(kinds("unsupported")).toEqual([]);
  });
  it("never throws on unknown or malformed bodies", () => {
    expect(parseMetaWebhook({ object: "user", entry: [] }, deps)).toEqual([]);
    expect(parseMetaWebhook(null, deps)).toEqual([]);
    expect(parseMetaWebhook({ object: "page", entry: [{ messaging: [{ sender: {} }] }] }, deps)).toEqual([]);
    expect(parseMetaWebhook({ object: "whatsapp_business_account", entry: [{ changes: [{ field: "messages", value: { messages: [{ from: "1", id: "x", type: "text" }] } }] }] }, deps)).toEqual([]);
  });
});
