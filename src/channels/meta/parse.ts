// src/channels/meta/parse.ts
// Meta webhook JSON (object = page | instagram | whatsapp_business_account) → InboundMessage[]. Never throws; unknown shapes are skipped with a one-line log of their keys.
import type { InboundMessage } from "../../bot/inbound";
import { makeRef, maskRef, type Channel } from "../ref";
import { MAX_PDF_BYTES, MAX_VIDEO_BYTES } from "../../bot/media";
import type { MediaFetch } from "./graph";

type J = Record<string, unknown>;
const obj = (x: unknown): J | null => (x && typeof x === "object" && !Array.isArray(x) ? (x as J) : null);
const arr = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);
const str = (x: unknown): string | null => (typeof x === "string" && x.length ? x : null);

export function parseMetaWebhook(body: unknown, deps: { waDownload: MediaFetch; fetchUrl: MediaFetch }): InboundMessage[] {
  const b = obj(body);
  if (!b) return [];
  const out: InboundMessage[] = [];
  if (b.object === "page" || b.object === "instagram") {
    const channel: Channel = b.object === "instagram" ? "ig" : "fb";
    for (const e of arr(b.entry)) for (const ev of arr(obj(e)?.messaging)) {
      try { const m = pageEvent(channel, obj(ev), deps.fetchUrl); if (m) out.push(m); } catch (err) { skip("page", ev, err); }
    }
  } else if (b.object === "whatsapp_business_account") {
    for (const e of arr(b.entry)) for (const ch of arr(obj(e)?.changes)) {
      const c = obj(ch);
      if (!c || c.field !== "messages") continue;
      for (const msg of arr(obj(c.value)?.messages)) {
        try { const m = waMessage(obj(msg), deps.waDownload); if (m) out.push(m); } catch (err) { skip("whatsapp", msg, err); }
      }
    }
  } else {
    console.log(`[meta] ignored webhook object ${String(b.object)}`);
  }
  return out;
}

/** Attachments a person sends on purpose that Claudia cannot open: the sender is told what works instead (kind "other"). */
const UNREADABLE = new Set(["file", "location"]);
/** The same for WhatsApp message types. Reactions, system notices and types WhatsApp itself calls unsupported get no reply. */
const WA_UNREADABLE = new Set(["sticker", "location", "contacts"]);

function skip(kind: string, ev: unknown, err: unknown) {
  console.log(`[meta] skipped ${kind} event (${Object.keys(obj(ev) ?? {}).join(",")}): ${err instanceof Error ? err.message : err}`);
}

function pageEvent(channel: Channel, ev: J | null, fetchUrl: MediaFetch): InboundMessage | null {
  const sender = str(obj(ev?.sender)?.id);
  if (!ev || !sender) return null;
  const chatRef = makeRef(channel, sender);
  const ts = String(ev.timestamp ?? "");
  const msg = obj(ev.message);
  if (msg) {
    if (msg.is_echo === true) return null;
    const eventId = str(msg.mid) ?? `${sender}:${ts}`;
    const qr = str(obj(msg.quick_reply)?.payload);
    if (qr) return { chatRef, kind: "button", text: qr, messageRef: eventId, eventId };
    const text = str(msg.text) ?? "";
    // An m.me / ig.me ?ref= link can arrive on the first message itself (no postback, no separate referral event); handleInbound lets the referral win.
    const mref = str(obj(msg.referral)?.ref);
    if (mref) return { chatRef, kind: "text", text, referralCode: mref, messageRef: eventId, eventId };
    const att = arr(msg.attachments).map(obj).filter((a): a is J => a !== null);
    const media = (a: J) => { const url = str(obj(a.payload)?.url); return url ? { download: () => fetchUrl(url) } : null; };
    // A sticker (the thumbs-up too) arrives as an image with a sticker id: it is not a photo of the venue.
    const sticker = (a: J) => a.type === "image" && obj(a.payload)?.sticker_id != null;
    const image = att.find((a) => a.type === "image" && !sticker(a));
    if (image) { const m = media(image); return m ? { chatRef, kind: "photo", text, media: m, messageRef: eventId, eventId } : null; }
    const video = att.find((a) => a.type === "video");
    if (video) { const url = str(obj(video.payload)?.url); const m = url ? { download: () => fetchUrl(url, MAX_VIDEO_BYTES) } : null; return m ? { chatRef, kind: "video", text, media: m, messageRef: eventId, eventId } : null; }
    const file = att.find((a) => a.type === "file" && str(obj(a.payload)?.url));
    if (file) { const url = str(obj(file.payload)?.url)!; return { chatRef, kind: "file", text, media: { download: () => fetchUrl(url, MAX_PDF_BYTES) }, messageRef: eventId, eventId }; }
    const audio = att.find((a) => a.type === "audio");
    if (audio) { const m = media(audio); return m ? { chatRef, kind: "voice", media: m, messageRef: eventId, eventId } : null; }
    // The words are the message. A link typed or pasted in Messenger arrives as the text plus a preview card (an attachment of type
    // "fallback"); a shared post or a location can come with words too. Dropping the message for its card lost the owner's answer
    // without a reply (the first Messenger build, 2026-12-21: "it froze" at the question about the phone and Instagram).
    if (text) return { chatRef, kind: "text", text, messageRef: eventId, eventId };
    if (att.length) {
      // A link shared without a word: the link is the message.
      const card = att.find((a) => a.type === "fallback");
      const link = card ? (str(obj(card.payload)?.url) ?? str(card.url)) : null;
      if (link) return { chatRef, kind: "text", text: link, messageRef: eventId, eventId };
      console.log(`[meta] unsupported attachment ${String(att[0].type)} from ${maskRef(chatRef)}`);
      // Something the person sent on purpose and Claudia cannot open (a video, a file, a location, a sticker) is answered, never met
      // with silence. Anything else (a story mention, a shared reel) is not a message to Claudia: no reply.
      return att.some((a) => UNREADABLE.has(String(a.type)) || sticker(a)) ? { chatRef, kind: "other", messageRef: eventId, eventId } : null;
    }
    return null;
  }
  const pb = obj(ev.postback);
  if (pb) {
    const eventId = str(pb.mid) ?? `${sender}:${ts}`;
    const payload = str(pb.payload) ?? "";
    if (/^cs:/.test(payload)) return { chatRef, kind: "button", text: payload, messageRef: eventId, eventId };
    const ref = str(obj(pb.referral)?.ref);
    if (ref) return { chatRef, kind: "text", text: "", referralCode: ref, eventId };
    // Get Started (or any other postback of ours) without a code: an "opened the chat" event, answered by handleInbound.
    return { chatRef, kind: "text", text: "", eventId };
  }
  const ref = str(obj(ev.referral)?.ref);
  if (ref) return { chatRef, kind: "text", text: "", referralCode: ref, eventId: `${sender}:${ts}` };
  return null; // read, delivery, reaction, …
}

function waMessage(m: J | null, waDownload: MediaFetch): InboundMessage | null {
  const from = str(m?.from);
  const id = str(m?.id);
  if (!m || !from || !id) return null;
  const chatRef = makeRef("wa", from);
  const base = { chatRef, messageRef: id, eventId: id } as const;
  const media = (key: "image" | "audio") => { const mid = str(obj(m[key])?.id); return mid ? { download: () => waDownload(mid) } : null; };
  switch (m.type) {
    case "text": { const body = str(obj(m.text)?.body); return body ? { ...base, kind: "text", text: body } : null; }
    case "image": { const md = media("image"); return md ? { ...base, kind: "photo", text: str(obj(m.image)?.caption) ?? "", media: md } : null; }
    case "video": { const vid = str(obj(m.video)?.id); const md = vid ? { download: () => waDownload(vid, MAX_VIDEO_BYTES) } : null; return md ? { ...base, kind: "video", text: str(obj(m.video)?.caption) ?? "", media: md } : null; }
    case "audio": { const md = media("audio"); return md ? { ...base, kind: "voice", media: md } : null; }
    case "document": {
      const doc = obj(m.document);
      const did = str(doc?.id);
      const pdf = str(doc?.mime_type) === "application/pdf" || /\.pdf$/i.test(str(doc?.filename) ?? "");
      return did && pdf ? { ...base, kind: "file", text: str(doc?.caption) ?? "", media: { download: () => waDownload(did, MAX_PDF_BYTES) } } : { ...base, kind: "other" };
    }
    case "interactive": { const bid = str(obj(obj(m.interactive)?.button_reply)?.id); return bid ? { ...base, kind: "button", text: bid } : null; }
    case "button": { const p = str(obj(m.button)?.payload); return p ? { ...base, kind: "button", text: p } : null; }
    default:
      console.log(`[meta] unsupported WhatsApp type ${String(m.type)} from ${maskRef(chatRef)}`);
      return WA_UNREADABLE.has(String(m.type)) ? { ...base, kind: "other" } : null;
  }
}
