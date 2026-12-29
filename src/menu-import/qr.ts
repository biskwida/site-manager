// src/menu-import/qr.ts
// Server-only. Finds the web address inside a QR code on a photo (the code a café has on its tables). The picture is decoded with sharp
// and read with jsQR (pure JavaScript); nothing leaves the server and nothing is opened here (src/menu-import/safe-open.ts does that).
import jsQR from "jsqr";

/** Longest side of the copies the code is looked for in: a code that fills the photo reads best small, one far away needs the pixels. */
const SIDES = [800, 1600, 400] as const;
/** A photo larger than this is not decoded (a small file can unpack to gigabytes). */
const MAX_PIXELS = 50_000_000;

/** What a QR code says, as a web address, or null for anything else (Wi-Fi, a phone number, plain words). */
export function linkOfQr(text: string): string | null {
  const t = text.trim();
  if (/^https?:\/\/\S+$/i.test(t)) return t;
  return /^(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/\S*)?$/i.test(t) ? `https://${t}` : null;
}

interface Pixels { data: Uint8ClampedArray; width: number; height: number }

/** The four overlapping quarters: jsQR reports one code, and a table card can carry two (the Wi-Fi and the menu). */
function quarters(p: Pixels): Pixels[] {
  const w = Math.floor(p.width * 0.6);
  const h = Math.floor(p.height * 0.6);
  return [[0, 0], [p.width - w, 0], [0, p.height - h], [p.width - w, p.height - h]].map(([x, y]) => {
    const data = new Uint8ClampedArray(w * h * 4);
    for (let row = 0; row < h; row++) data.set(p.data.subarray(((y + row) * p.width + x) * 4, ((y + row) * p.width + x + w) * 4), row * w * 4);
    return { data, width: w, height: h };
  });
}

/** The first web address in a QR code on the picture; null when there is none, or the bytes are no picture. Never throws. */
export async function qrLink(bytes: Uint8Array): Promise<string | null> {
  try {
    const sharp = (await import("sharp")).default;
    const base = sharp(bytes, { limitInputPixels: MAX_PIXELS }).rotate().flatten({ background: "#ffffff" });
    const read = (p: Pixels) => jsQR(p.data, p.width, p.height)?.data ?? "";
    let other = false;
    for (const side of SIDES) {
      const { data, info } = await base.clone().resize(side, side, { fit: "inside", withoutEnlargement: true }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      const pixels: Pixels = { data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength), width: info.width, height: info.height };
      const text = read(pixels);
      const link = linkOfQr(text);
      if (link) return link;
      if (!text) continue;
      other = true;
      for (const q of quarters(pixels)) {
        const found = linkOfQr(read(q));
        if (found) return found;
      }
    }
    if (other) console.log("[menu-import] a QR code without a web address");
    return null;
  } catch {
    return null;
  }
}
