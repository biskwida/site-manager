// src/menu-import/collect.ts
// Server-only. From the link of a digital menu to something Claude can read: the text of the page and of the menu's own sub-pages, the
// menu data a page keeps in its scripts, or the PDF or pictures the link leads to. Only words and prices are taken from a page; its
// pictures are read when the menu itself is a picture, and never kept or shown on the owner's site.
import { EXTRACT_MAX_FILES, EXTRACT_MAX_IMAGE_BYTES, EXTRACT_MAX_PDF_BYTES, type ExtractMediaType } from "../wizard/extract";
import { countDataPrices, countPrices, readPage, scriptData, type PageParts } from "./page";
import { checkLink, LinkError, type LinkProblem, type Opened, type OpenLink } from "./safe-open";

export interface RawFile {
  type: ExtractMediaType;
  bytes: Uint8Array;
}
export type CollectProblem = LinkProblem | "social" | "no_menu";
export type Collected = { ok: true; url: string; text: string } | { ok: true; url: string; files: RawFile[] } | { ok: false; code: CollectProblem };

const PAGE_MAX_BYTES = 3 * 1024 * 1024;
/** Fewer prices than this on a page: it is a cover, a language choice or a list of sections, not a menu. */
const MENU_PRICES = 3;
const MAX_SUBPAGES = 12;
/** All the text of one import; longer menus are cut here and the owner is told. */
export const MAX_MENU_TEXT = 60_000;
/** Smaller pictures are logos and icons. */
const MIN_PICTURE_BYTES = 30_000;
const MAX_FILES_BYTES = 12 * 1024 * 1024;
const COLLECT_MS = 45_000;

/** Places that need a sign-in or hold no menu: a printed menu often carries their QR code too. */
const NOT_A_MENU = /(?:^|\.)(?:instagram\.com|facebook\.com|fb\.com|fb\.me|m\.me|messenger\.com|t\.me|telegram\.me|wa\.me|whatsapp\.com|viber\.com|tiktok\.com|youtube\.com|youtu\.be|x\.com|twitter\.com|linkedin\.com|tripadvisor\.[a-z.]+|g\.page|maps\.app\.goo\.gl|apps\.apple\.com|play\.google\.com|revolut\.me|paypal\.(?:com|me))$/i;
export function isSocialLink(link: string): boolean {
  try {
    const u = checkLink(link);
    return NOT_A_MENU.test(u.hostname) || (/(?:^|\.)google\.[a-z.]+$/i.test(u.hostname) && u.pathname.startsWith("/maps"));
  } catch {
    return false;
  }
}

/** What the bytes are, whatever the server says they are. */
export function sniffFile(b: Uint8Array): ExtractMediaType | null {
  const ascii = (from: number, to: number) => String.fromCharCode(...b.subarray(from, to));
  if (ascii(0, 1024).includes("%PDF-")) return "application/pdf";
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (ascii(0, 8) === "\x89PNG\r\n\x1a\n") return "image/png";
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  if (ascii(0, 4) === "GIF8") return "image/gif";
  return null;
}

function decode(o: Opened): string {
  const head = Buffer.from(o.bytes.subarray(0, 2048)).toString("latin1");
  const charset = (/charset=["']?([\w-]+)/i.exec(o.contentType) ?? /<meta[^>]{0,200}charset=["']?([\w-]+)/i.exec(head))?.[1] ?? "utf-8";
  try {
    return new TextDecoder(charset).decode(o.bytes);
  } catch {
    return new TextDecoder().decode(o.bytes);
  }
}

/** A shared Google Drive file opens as a viewer page: this is the address of the file itself. */
function fileAddress(link: string): string {
  const id = /^https:\/\/drive\.google\.com\/(?:file\/d\/|open\?id=)([\w-]{10,})/.exec(link)?.[1];
  return id ? `https://drive.google.com/uc?export=download&id=${id}` : link;
}

const MENU_WORD = /menu|меню|карта|carta|speise|drinks|food|напитк|храна|кухня|category|kategori|категори|section|katalog|catalog/i;
const NOT_MENU_WORD = /login|sign-?in|register|privacy|terms|cookie|cart|checkout|contact|about|career|blog|news|реклама|вход|контакт|поверителност|условия|за нас|кариери/i;

const site = (u: string) => new URL(u).hostname.replace(/^www\./, "");

/** The pages behind a menu's cover: on the same site, below the page itself or called a menu or a section; the most likely first. */
export function menuLinks(page: PageParts, url: string): string[] {
  const here = new URL(url);
  const dir = here.pathname.replace(/\/+$/, "");
  const score = (l: PageParts["links"][number]): number => {
    const u = new URL(l.url);
    if (site(l.url) !== site(url) || l.url === url || /\.(?:jpe?g|png|webp|gif|svg|zip|css|js)$/i.test(u.pathname)) return 0;
    const words = `${decodeURIComponent(u.pathname + u.search).slice(0, 300)} ${l.text}`;
    if (NOT_MENU_WORD.test(words)) return 0;
    const below = dir !== "" && u.pathname.startsWith(`${dir}/`);
    const variant = u.pathname.replace(/\/+$/, "") === dir && u.search !== here.search && u.search !== "";
    return (MENU_WORD.test(words) ? 2 : 0) + (below || variant ? 1 : 0);
  };
  const seen = new Set<string>();
  return page.links
    .map((l) => {
      try {
        return { url: l.url, score: score(l) };
      } catch {
        return { url: l.url, score: 0 }; // an address with broken %-codes
      }
    })
    .filter((l) => l.score > 0 && !seen.has(l.url) && seen.add(l.url))
    .sort((a, b) => b.score - a.score)
    .map((l) => l.url);
}

/** The menu's words on one page: what a visitor reads when it shows prices, else (or when they hold more dishes) the data in its scripts. "" = no menu here. */
function menuText(page: PageParts): string {
  const seen = countPrices(page.text);
  const data = seen >= MENU_PRICES * 3 ? "" : scriptData(page.scripts);
  if (countDataPrices(data) > seen) return data;
  return seen > 0 ? page.text : "";
}

export async function collectMenu(open: OpenLink, link: string): Promise<Collected> {
  if (isSocialLink(link)) return { ok: false, code: "social" };
  const until = Date.now() + COLLECT_MS;
  const get = (url: string, maxBytes?: number) => {
    const left = until - Date.now();
    if (left <= 0) throw new LinkError("unreachable");
    return open(url, { maxBytes, timeoutMs: Math.min(15_000, left) });
  };
  const file = (o: Opened): RawFile | null => {
    const type = sniffFile(o.bytes);
    return type && o.bytes.byteLength <= (type === "application/pdf" ? EXTRACT_MAX_PDF_BYTES : EXTRACT_MAX_IMAGE_BYTES) ? { type, bytes: o.bytes } : null;
  };
  /** Several addresses at once; the ones that fail are left out. */
  const getAll = async (urls: readonly string[], maxBytes?: number) => (await Promise.all(urls.map(async (u) => get(u, maxBytes).catch(() => null)))).filter((o): o is Opened => o !== null);

  let first: Opened;
  try {
    first = await get(fileAddress(checkLink(link).toString()));
  } catch (e) {
    return { ok: false, code: e instanceof LinkError ? e.code : "unreachable" };
  }
  // A short link or a QR service can end on Instagram: a sign-in page, not a menu.
  if (isSocialLink(first.url)) return { ok: false, code: "social" };
  if (sniffFile(first.bytes)) {
    const f = file(first);
    return f ? { ok: true, url: first.url, files: [f] } : { ok: false, code: "too_big" };
  }

  const texts: string[] = [];
  const add = (t: string) => {
    if (t && !texts.includes(t)) texts.push(t);
  };
  const pages: { page: PageParts; url: string }[] = [];
  const pdfs: RawFile[] = [];
  const visited = new Set<string>([link, first.url]);
  const take = (o: Opened) => {
    if (sniffFile(o.bytes) === "application/pdf") {
      const f = file(o);
      if (f) pdfs.push(f);
    } else if (!sniffFile(o.bytes) && o.bytes.byteLength <= PAGE_MAX_BYTES) {
      const page = readPage(decode(o), o.url);
      pages.push({ page, url: o.url });
      add(menuText(page));
    }
  };
  take(first);
  // A cover page leads to the sections; a menu page can lead to the other sections. Two steps at most (language → sections).
  for (let step = 0, from = 0; step < 2; step++) {
    const level = pages.slice(from);
    from = pages.length;
    const next: string[] = [];
    for (const { page, url } of level) for (const u of [...page.frames.filter((f) => !isSocialLink(f)), ...menuLinks(page, url)]) if (!visited.has(u) && visited.size < 2 + MAX_SUBPAGES) {
      visited.add(u);
      next.push(u);
    }
    if (next.length === 0) break;
    for (const o of await getAll(next)) take(o);
    if (texts.some((t) => countDataPrices(t) > 0) || texts.reduce((n, t) => n + countPrices(t), 0) >= MENU_PRICES) break;
  }

  const text = texts.join("\n\n");
  const strong = countPrices(text) >= MENU_PRICES || countDataPrices(text) > 0;
  if (strong) return { ok: true, url: first.url, text };
  if (pdfs.length > 0) return { ok: true, url: first.url, files: pdfs.slice(0, EXTRACT_MAX_FILES) };
  // The menu may be a picture on the page: the largest ones are read.
  const pictures = (await getAll([...new Set(pages.flatMap((p) => p.page.images))].slice(0, 20), EXTRACT_MAX_IMAGE_BYTES)).map(file).filter((f): f is RawFile => f !== null && f.type !== "application/pdf" && f.bytes.byteLength >= MIN_PICTURE_BYTES);
  const files: RawFile[] = [];
  let total = 0;
  const largest = [...pictures].sort((a, b) => b.bytes.byteLength - a.bytes.byteLength).slice(0, EXTRACT_MAX_FILES);
  for (const f of pictures) if (largest.includes(f) && total + f.bytes.byteLength <= MAX_FILES_BYTES) {
    files.push(f);
    total += f.bytes.byteLength;
  }
  return files.length ? { ok: true, url: first.url, files } : { ok: false, code: "no_menu" };
}
