// src/bot/media.ts
import type { ImageInput } from "../agent/run";

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
/** Videos for Reels and stories: Telegram's bots can download at most 20 MB (WhatsApp sends at most 16 MB). */
export const MAX_VIDEO_BYTES = 20 * 1024 * 1024;

/** A menu sent as a PDF. */
export const MAX_PDF_BYTES = 10 * 1024 * 1024;

/** The URL carries the bot token: it is built here, used once, and never logged or put in an error. */
export async function downloadTelegramFile(token: string, filePath: string, fetchFn: typeof fetch = fetch, maxBytes = MAX_IMAGE_BYTES): Promise<{ bytes: Uint8Array; contentType: string }> {
  const res = await fetchFn(`https://api.telegram.org/file/bot${token}/${filePath}`, { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`download failed (HTTP ${res.status})`);
  const buf = new Uint8Array(await res.arrayBuffer());
  if (buf.byteLength > maxBytes) throw new Error(`file too large (${buf.byteLength} bytes)`);
  return { bytes: buf, contentType: res.headers.get("content-type") ?? "application/octet-stream" };
}

const IMAGE_TYPES: ImageInput["media_type"][] = ["image/jpeg", "image/png", "image/webp", "image/gif"];
const UNINFORMATIVE_TYPES = ["", "application/octet-stream", "binary/octet-stream"];

/** An iPhone photo sent as a file (HEIC/HEIF): Claude and the site cannot read it, and it is not a JPEG whatever its header. */
export function isHeic(contentType: string, filePath: string): boolean {
  const ct = contentType.split(";")[0].trim().toLowerCase();
  return ct === "image/heic" || ct === "image/heif" || /\.(heic|heif)$/i.test(filePath);
}

export function imageMediaType(contentType: string, filePath: string): ImageInput["media_type"] | null {
  const ct = contentType.split(";")[0].trim().toLowerCase();
  if ((IMAGE_TYPES as string[]).includes(ct)) return ct as ImageInput["media_type"];
  if (ct.startsWith("image/")) return "image/jpeg";
  // Only an uninformative header lets the extension decide; a definite non-image type is refused.
  if (!UNINFORMATIVE_TYPES.includes(ct)) return null;
  const ext = filePath.split(".").pop()?.toLowerCase();
  if (ext === "png") return "image/png";
  if (ext === "webp") return "image/webp";
  if (ext === "gif") return "image/gif";
  if (ext === "jpg" || ext === "jpeg" || ext === undefined || !filePath.includes(".")) return "image/jpeg";
  return null;
}

/** The video's type for storage and Instagram (MP4 or MOV only), from the header or, when that says nothing, the file name; null = not a video we can post. */
export function videoMediaType(contentType: string, filePath: string): "video/mp4" | "video/quicktime" | null {
  const ct = contentType.split(";")[0].trim().toLowerCase();
  if (ct === "video/mp4" || ct === "video/quicktime") return ct;
  if (!UNINFORMATIVE_TYPES.includes(ct) && !ct.startsWith("video/")) return null;
  const ext = filePath.split(".").pop()?.toLowerCase();
  if (ext === "mov") return "video/quicktime";
  if (ext === "mp4" || ext === "m4v" || !filePath.includes(".")) return "video/mp4";
  return ct === "video/mpeg4" ? "video/mp4" : null;
}
