// test/video-posts.test.ts — videos the owner sends become Instagram Reels / video stories and Facebook video posts (2026-12-17):
// the inbound path on every channel, social_post with a video, and the Facebook/Instagram publish calls.
import { describe, expect, it } from "vitest";
import { makeTools, type AgentDeps } from "@/src/agent/tools";
import { userMessage, VIDEO_NO_CAPTION } from "@/src/agent/prompt";
import { socialConnections } from "@/src/agent/social-tools";
import type { BotDeps, RunRequest } from "@/src/bot/bot";
import { handleDecision } from "@/src/bot/approvals";
import { handleInbound } from "@/src/bot/inbound";
import { MAX_VIDEO_BYTES, videoMediaType } from "@/src/bot/media";
import { parseMetaWebhook } from "@/src/channels/meta/parse";
import { encryptSecrets, parseSecretKey } from "@/src/destinations/secrets";
import { withDestinationSync } from "@/src/destinations/store-hook";
import type { SocialPostRow } from "@/src/domain/types";
import { FakeMeta } from "./fake-meta";
import { FakeMessenger, makeDemo } from "./helpers";
import { call } from "./tool-call";

const T0 = new Date("2026-12-17T09:00:00.000Z");
const KEY = parseSecretKey("ab".repeat(32));
const VIDEO = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]); // "ftyp": the start of an MP4

describe("videoMediaType", () => {
  it("takes MP4 and MOV, by header or by file name, and refuses anything else", () => {
    expect(videoMediaType("video/mp4", "")).toBe("video/mp4");
    expect(videoMediaType("video/quicktime; charset=binary", "")).toBe("video/quicktime");
    expect(videoMediaType("application/octet-stream", "videos/file_3.MOV")).toBe("video/quicktime");
    expect(videoMediaType("", "videos/file_3.mp4")).toBe("video/mp4");
    expect(videoMediaType("video/webm", "a.webm")).toBeNull();
    expect(videoMediaType("image/jpeg", "a.jpg")).toBeNull();
  });
});

describe("inbound videos", () => {
  it("Messenger, Instagram and WhatsApp videos arrive as kind video, downloaded with the video cap", async () => {
    const caps: (number | undefined)[] = [];
    const fetchUrl = async (_: string, max?: number) => (caps.push(max), { bytes: VIDEO, contentType: "video/mp4" });
    const fb = parseMetaWebhook({ object: "page", entry: [{ messaging: [{ sender: { id: "42" }, timestamp: 1, message: { mid: "m1", text: "пусни го като рийл", attachments: [{ type: "video", payload: { url: "https://cdn.example/v.mp4" } }] } }] }] }, { waDownload: fetchUrl, fetchUrl });
    expect(fb[0]).toMatchObject({ chatRef: "fb:42", kind: "video", text: "пусни го като рийл" });
    const wa = parseMetaWebhook({ object: "whatsapp_business_account", entry: [{ changes: [{ field: "messages", value: { messages: [{ from: "359", id: "w1", type: "video", video: { id: "vid", caption: "рийл" } }] } }] }] }, { waDownload: fetchUrl, fetchUrl });
    expect(wa[0]).toMatchObject({ kind: "video", text: "рийл" });
    await fb[0].media!.download();
    await wa[0].media!.download();
    expect(caps).toEqual([MAX_VIDEO_BYTES, MAX_VIDEO_BYTES]);
  });

  async function bot() {
    const demo = await makeDemo();
    const runs: RunRequest[] = [];
    const messenger = new FakeMessenger();
    const d: BotDeps = { token: "t", store: demo.store, messenger, baseUrl: "https://site.example", now: () => T0, startRun: (r) => runs.push(r), transcribe: null, download: async () => ({ bytes: VIDEO, contentType: "video/mp4" }) };
    return { ...demo, runs, messenger, d };
  }
  it("stores the video and starts a turn with its media_id (also without a caption)", async () => {
    const b = await bot();
    await handleInbound(b.d, { chatRef: "tg:1001", kind: "video", text: "пусни го в инстаграм", media: { download: async () => ({ bytes: VIDEO, contentType: "video/mp4", name: "videos/file_1.mp4" }) } });
    expect(b.runs[0]).toMatchObject({ source: "video", text: "пусни го в инстаграм" });
    const m = await b.store.getMedia(b.runs[0].mediaId!);
    expect(m?.storage_path).toMatch(/\.mp4$/);
    expect(b.runs[0].image).toBeUndefined();
    await handleInbound(b.d, { chatRef: "tg:1001", kind: "video", media: { download: async () => ({ bytes: VIDEO, contentType: "video/quicktime" }) } });
    expect(b.runs[1]).toMatchObject({ source: "video", text: VIDEO_NO_CAPTION });
  });
  it("tells the owner when the video is too big or not MP4/MOV", async () => {
    const b = await bot();
    await handleInbound(b.d, { chatRef: "tg:1001", kind: "video", media: { download: async () => Promise.reject(new Error("file too large (30000000 bytes)")) } });
    await handleInbound(b.d, { chatRef: "tg:1001", kind: "video", media: { download: async () => ({ bytes: VIDEO, contentType: "video/webm", name: "a.webm" }) } });
    expect(b.messenger.sent.map((s) => s.text)).toEqual(["Видеото е над 20 MB. Изпратете по-кратко или по-малко видео.", "Мога да публикувам само видеа във формат MP4 или MOV."]);
    expect(b.runs).toHaveLength(0);
  });
  it("tells the agent it is a video it cannot see, for social_post only", () => {
    const text = userMessage({ venueName: "Агала", slug: "agala", nowText: "now", lang: "bg", role: "owner", memory: "", correctionFor: null, mediaId: "v1", text: "рийл", source: "video" });
    expect(text).toContain("The owner sent a video, stored as media_id: v1. You cannot see it.");
    expect(text).not.toContain("The attached photo");
  });
});

async function setup() {
  const demo = await makeDemo();
  const meta = new FakeMeta();
  const page = meta.addPage("Кафе Агала");
  const ig = meta.addInstagramUser("agala.cafe");
  await demo.store.upsertDestination({ venue_id: demo.venue.id, kind: "facebook", config: { page_id: page.id, page_name: page.name, connected_at: T0.toISOString() }, secrets: encryptSecrets({ page_token: page.access_token }, KEY) });
  await demo.store.upsertDestination({ venue_id: demo.venue.id, kind: "instagram", config: { ig_user_id: ig.user_id, username: ig.username, connected_at: T0.toISOString(), token_refreshed_at: T0.toISOString() }, secrets: encryptSecrets({ token: ig.token }, KEY) });
  const getMedia = demo.store.getMedia.bind(demo.store);
  const saveMedia = demo.store.saveMedia.bind(demo.store);
  const https = <T extends { public_url: string }>(m: T): T => ({ ...m, public_url: m.public_url.replace("memory://media/", "https://media.example/storage/") });
  demo.store.getMedia = async (id: string) => {
    const m = await getMedia(id);
    return m && https(m);
  };
  demo.store.saveMedia = async (venueId: string, bytes: Uint8Array, type: string, opts?: { name?: string }) => https(await saveMedia(venueId, bytes, type, opts));
  const store = withDestinationSync(demo.store, { store: demo.store, secretKey: KEY, fetch: meta.fetch, log: () => undefined, sleep: async () => undefined }, () => T0);
  const messenger = new FakeMessenger();
  const member = (await store.findMember("tg:1001"))!;
  const deps: AgentDeps = { store, venueId: demo.venue.id, chatRef: "tg:1001", member, messenger, now: () => T0, baseUrl: "https://site.example", social: await socialConnections(demo.store, demo.venue.id), source: "video" };
  const video = await store.saveMedia(demo.venue.id, VIDEO, "video/mp4");
  return { ...demo, store, meta, messenger, video, tools: makeTools(deps) };
}
const post = (media_id: string, targets: string[]) => ({ summary_bg: "Рийл: утрото в кафенето", summary_en: "Reel: morning at the café", media_id, caption: "Добро утро от нас ☕", targets });

describe("social_post with a video", () => {
  it("proposes the video as it is (no pictures, no copies) and publishes a Reel, an Instagram video story and a Facebook video", async () => {
    const s = await setup();
    const out = await call(s.tools, "social_post", post(s.video.id, ["facebook_post", "instagram_post", "instagram_story"]));
    expect(out.status).toBe("proposed");
    expect(s.messenger.photos).toHaveLength(0);
    const proposal = s.messenger.sent.find((m) => m.setId)!;
    expect(proposal.text).toContain("видео: в Instagram като Reel");
    const cs = await s.store.getChangeSet(proposal.setId!);
    expect(cs.source).toBe("video");
    const row = cs.changes[0].after as unknown as SocialPostRow;
    expect(row).toMatchObject({ video: true, image_url: s.video.public_url });
    expect(row.story_image_url).toBeUndefined();
    expect(row.ig_feed_image_url).toBeUndefined();

    await handleDecision({ store: s.store, messenger: s.messenger, now: () => T0 }, "tg:1001", "apply", cs.id);
    const media = [...s.meta.igMedia.values()];
    expect(media.map((m) => m.media_type).sort()).toEqual(["REELS", "STORIES"]);
    expect(media.every((m) => m.video && m.image_url === s.video.public_url)).toBe(true);
    expect(media.find((m) => m.media_type === "REELS")?.caption).toBe("Добро утро от нас ☕");
    const fb = [...s.meta.posts.values()].filter((p) => p.kind === "video");
    expect(fb).toHaveLength(1);
    expect(fb[0]).toMatchObject({ url: s.video.public_url, caption: "Добро утро от нас ☕" });
  });
  it("refuses a Facebook video story", async () => {
    const s = await setup();
    const out = await call(s.tools, "social_post", post(s.video.id, ["facebook_story"]));
    expect(JSON.stringify(out)).toContain("Facebook video stories are not supported yet");
    expect(s.messenger.sent.filter((m) => m.setId)).toHaveLength(0);
  });
});
