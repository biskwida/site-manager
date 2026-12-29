// src/menu-import/page.ts
// Pure. What a menu page holds: its visible text, the data its scripts carry, its links and its pictures. One pass over the page with
// indexOf (no backtracking patterns: the page is written by a stranger). Nothing is run and nothing is fetched here.

export interface PageParts {
  /** The words a visitor reads, one block per line. */
  text: string;
  /** Inline scripts, as written (JSON data blocks and code). */
  scripts: string[];
  links: { url: string; text: string }[];
  images: string[];
  frames: string[];
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", euro: "€", ndash: "–", mdash: "—", laquo: "«", raquo: "»", bdquo: "„", ldquo: "“", rdquo: "”", lsquo: "‘", rsquo: "’", hellip: "…", middot: "·", bull: "•", deg: "°", eacute: "é", egrave: "è", frac12: "½", times: "×" };
export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z0-9]{2,8});/gi, (whole, e: string) => {
    if (e[0] !== "#") return ENTITIES[e.toLowerCase()] ?? whole;
    const code = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1));
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : "";
  });
}

const INLINE = new Set(["a", "abbr", "b", "bdi", "cite", "code", "del", "em", "font", "i", "ins", "label", "mark", "s", "small", "span", "strong", "sub", "sup", "time", "u", "wbr"]);
/** Elements whose content is no text of the page. */
const SKIPPED = new Set(["script", "style", "svg", "noscript", "template", "select", "textarea", "iframe"]);

function attribute(tag: string, name: string): string {
  const m = new RegExp(`[\\s"'/]${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, "i").exec(tag);
  return m ? decodeEntities(m[1] ?? m[2] ?? m[3] ?? "").trim() : "";
}

function absolute(href: string, base: string): string | null {
  if (!href || href.length > 2048 || /^(?:data|javascript|mailto|tel|blob|about|viber|whatsapp):/i.test(href)) return null;
  try {
    const u = new URL(href, base);
    u.hash = "";
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null;
  } catch {
    return null;
  }
}

/** Runs of spaces to one, blank lines and lines that repeat the one before dropped. */
function tidyText(s: string): string {
  const out: string[] = [];
  for (const raw of s.split("\n")) {
    const line = raw.replace(/[\s\u00a0\u200b]+/g, " ").trim();
    if (line && line !== out[out.length - 1]) out.push(line);
  }
  return out.join("\n");
}

export function readPage(html: string, url: string): PageParts {
  const lower = html.replace(/[A-Z]/g, (c) => c.toLowerCase()); // ASCII only: every position stays the same
  let base = url;
  const text: string[] = [];
  const scripts: string[] = [];
  const links: PageParts["links"] = [];
  const images: string[] = [];
  const frames: string[] = [];
  let anchor: { url: string; from: number } | null = null;
  let at = 0;
  const closeAnchor = () => {
    if (anchor) links.push({ url: anchor.url, text: tidyText(text.slice(anchor.from).join("")).replace(/\n/g, " ").slice(0, 120) });
    anchor = null;
  };
  const addImage = (src: string) => {
    const abs = absolute(src, base);
    if (abs && !images.includes(abs) && images.length < 200) images.push(abs);
  };
  while (at < html.length) {
    const open = html.indexOf("<", at);
    if (open < 0) {
      text.push(decodeEntities(html.slice(at)));
      break;
    }
    if (open > at) text.push(decodeEntities(html.slice(at, open)));
    if (lower.startsWith("<!--", open)) {
      const end = html.indexOf("-->", open + 4);
      if (end < 0) break;
      at = end + 3;
      continue;
    }
    const name = /^<\/?([a-z][a-z0-9-]*)/.exec(lower.slice(open, open + 40))?.[1];
    if (!name) {
      // "<" in a text ("< 5 лв"), a doctype or a processing instruction.
      if (/^<[!?]/.test(lower.slice(open, open + 2))) {
        const end = html.indexOf(">", open);
        if (end < 0) break;
        at = end + 1;
      } else {
        text.push("<");
        at = open + 1;
      }
      continue;
    }
    const end = html.indexOf(">", open);
    if (end < 0) break;
    const tag = html.slice(open, Math.min(end, open + 8000));
    const closing = html[open + 1] === "/";
    at = end + 1;
    if (!INLINE.has(name)) text.push("\n");
    if (closing) {
      if (name === "a") closeAnchor();
      continue;
    }
    if (name === "iframe") {
      const abs = absolute(attribute(tag, "src"), base);
      if (abs && frames.length < 20) frames.push(abs);
    }
    if (SKIPPED.has(name) && !tag.endsWith("/")) {
      const close = lower.indexOf(`</${name}`, at);
      const body = html.slice(at, close < 0 ? html.length : close);
      if (name === "script" && !attribute(tag, "src") && body.trim()) scripts.push(body);
      if (close < 0) break;
      at = close;
      continue;
    }
    if (name === "a") {
      closeAnchor();
      const abs = absolute(attribute(tag, "href"), base);
      if (abs && links.length < 500) anchor = { url: abs, from: text.length };
    } else if (name === "img" || name === "source") {
      const srcset = (attribute(tag, "srcset") || attribute(tag, "data-srcset")).split(/,\s+/).map((s) => s.trim().split(/\s+/)[0]).filter(Boolean);
      // The largest version is listed last; a lazy picture keeps its address in data-src.
      addImage(srcset.at(-1) || attribute(tag, "data-src") || attribute(tag, "src"));
    } else if (name === "object" || name === "embed") {
      const abs = absolute(attribute(tag, "data") || attribute(tag, "src"), base);
      if (abs && frames.length < 20) frames.push(abs);
    } else if (name === "base") base = absolute(attribute(tag, "href"), url) ?? base;
  }
  closeAnchor();
  return { text: tidyText(text.join("")), scripts, links, images, frames };
}

const PRICES = /(?:€|eur|bgn|лв)\s?\d{1,3}(?![\d])|(?<![\d.,:])\d{1,3}[.,]\d{2}(?![\d.:])|(?<![\d.,])\d{1,3}\s?(?:€|eur|bgn|лв|лева|евро)/gi;
/** How many prices a text shows: a page with a handful is a menu, one with none is a door to it. */
export function countPrices(text: string): number {
  return text.match(PRICES)?.length ?? 0;
}

type Json = string | number | boolean | null | Json[] | { [k: string]: Json };
/** Values worth reading, by the name they are kept under; everything else in a page's data is settings, addresses and ids. */
const WORDS = /name|title|label|headline|desc|text|price|amount|currency|allerg|ingredient|categor|section|weight|volume|portion|size|unit|^(?:bg|en|value|key)$|име|цена|описание/i;
const NOT_WORDS = /image|photo|alt|file|path|slug|url|font|colou?r|icon|class|(?:^|_)id$|Id$|time|date/;
/** The extras of a dish in an ordering system ("add bacon"): not dishes. Sizes (variants) are kept. */
const EXTRAS = /option|modifier|add-?_?on|topping|recommend|upsell/i;
/** A translation into a language the site does not have ("nl-NL"). */
const OTHER_LANGUAGE = /^(?!bg|en)[a-z]{2}[-_][A-Z]{2}$/;
const NOISE = /^(?:https?:\/\/|data:|\/[^\s]*$|[0-9a-f-]{20,}$|\d{4}-\d{2}-\d{2}T|#[0-9a-f]{3,8}$)/i;

type Obj = { [k: string]: Json };
/** An entry the page does not show to a guest: switched off, hidden or deleted. */
function hidden(o: Obj): boolean {
  return Object.entries(o).some(([k, v]) => (v === false && /^(?:is_?)?(?:active|visible|published|enabled)$/i.test(k)) || (v === true && /^(?:is_?)?(?:hidden|deleted|archived)$/i.test(k)) || (/^deleted_?at$/i.test(k) && v !== null && v !== ""));
}

/**
 * A data tree with only the words and prices of a menu: without entries no guest sees, and without a text that repeats the one it
 * belongs to (the same name again in a "translations" block). undefined = nothing left.
 */
function slim(v: Json, key = "", above: ReadonlySet<Json> = new Set(), depth = 0): Json | undefined {
  if (depth > 60 || v === null || v === "" || typeof v === "boolean") return undefined;
  if (typeof v !== "object") {
    if (!WORDS.test(key) || NOT_WORDS.test(key)) return undefined;
    if (typeof v === "number") return Math.abs(v) < 1_000_000 ? v : undefined; // a moment in time, not a price
    return NOISE.test(v) || v.startsWith("$") || above.has(v) ? undefined : v.slice(0, 600);
  }
  if (Array.isArray(v)) {
    const out = v.map((x) => slim(x, key, above, depth + 1)).filter((x): x is Json => x !== undefined);
    return out.length ? out : undefined;
  }
  if (hidden(v)) return undefined;
  const own = new Set([...above, ...Object.values(v).filter((x) => typeof x === "string")]);
  const out: Obj = {};
  for (const [k, x] of Object.entries(v)) {
    const nested = x !== null && typeof x === "object";
    if (nested && (NOT_WORDS.test(k) || EXTRAS.test(k) || OTHER_LANGUAGE.test(k))) continue;
    const s = slim(x, k, nested ? own : above, depth + 1);
    if (s !== undefined) out[k] = s;
  }
  return Object.keys(out).length ? out : undefined;
}

const parse = (s: string): Json | undefined => {
  try {
    return JSON.parse(s) as Json;
  } catch {
    return undefined;
  }
};

const pricesIn = (v: Json) => (JSON.stringify(v).match(PRICE_KEY) ?? []).length;
/** The smallest list or object that holds nearly all the prices of a data tree (a fee or two may stand elsewhere); null when it has no menu. */
function pricedPart(tree: Json): Json | null {
  let v = tree;
  let count = v !== null && typeof v === "object" ? pricesIn(v) : 0;
  if (count < 3) return null;
  let owner: Obj | null = null; // the object the list was found in, when it has a name: a menu with a single section keeps its title
  for (let depth = 0; depth < 60; depth++) {
    const inner: Json[] = (Array.isArray(v) ? v : Object.values(v as object)).filter((x) => x !== null && typeof x === "object");
    const heavy = inner.map((x) => ({ x, n: pricesIn(x) })).find((h) => h.n >= 3 && h.n >= count * 0.8);
    if (!heavy) break;
    if (!Array.isArray(v)) owner = Object.entries(v as Obj).some(([k, x]) => /^(?:name|title)/i.test(k) && x !== null && x !== "") ? (v as Obj) : null;
    v = heavy.x;
    count = heavy.n;
  }
  if (Array.isArray(v) && owner) return { ...Object.fromEntries(Object.entries(owner).filter(([k]) => /^(?:name|title)/i.test(k))), items: v };
  return v;
}
const PRICE_KEY = /"[^"]{0,20}(?:price|цена|amount)[^"]{0,20}"\s*:/gi;

/** A data tree as lines: the plain values of an object on one line, what is nested in it below. Shorter than JSON, and it can be cut between lines. */
function outline(v: Json, indent = ""): string[] {
  if (v === null || typeof v !== "object") return [`${indent}${String(v)}`];
  if (Array.isArray(v)) return v.flatMap((x) => outline(x, indent));
  const flat = Object.entries(v).filter(([, x]) => typeof x !== "object").map(([k, x]) => `${k}: ${String(x).replace(/\s+/g, " ").trim()}`);
  const nested = Object.entries(v).filter(([, x]) => x !== null && typeof x === "object").flatMap(([k, x]) => {
    const lines = outline(x, `${indent}  `);
    return lines.length === 1 ? [`${indent}  ${k}: ${lines[0].trim()}`] : [`${indent}  ${k}:`, ...lines];
  });
  return [...(flat.length ? [`${indent}- ${flat.join(" | ")}`] : []), ...nested];
}

/** How many prices scriptData put in this text. */
export const countDataPrices = (text: string) => (text.match(/(?:price|цена|amount)[^:\n]{0,20}: ?\d/gi) ?? []).length;

/**
 * The menu a page keeps in its scripts, for a page that shows nothing without them: JSON blocks (Next.js, Nuxt, structured data),
 * `window.state = {…}` and the streamed chunks of newer Next.js pages. "" when no script holds at least three prices.
 */
export function scriptData(scripts: readonly string[]): string {
  const sources: string[] = [];
  let stream = "";
  for (const s of scripts) {
    const chunk = /^\s*(?:\(?self\.__next_f\s*=.*?\)?\.push|self\.__next_f\.push)\(\[1,("[\s\S]*")\]\)\s*;?\s*$/.exec(s.length > 3_000_000 ? "" : s)?.[1];
    const text = chunk ? parse(chunk) : undefined;
    if (typeof text === "string") stream += text;
    else sources.push(s);
  }
  if (stream) for (const line of stream.split("\n")) sources.push(line.replace(/^[0-9a-f]+:/, ""));
  const out: string[] = [];
  for (const s of sources) {
    if ((s.match(PRICE_KEY) ?? []).length < 3 && !/\\"[^"]{0,20}price/i.test(s)) continue;
    const from = s.search(/[[{]/);
    const to = Math.max(s.lastIndexOf("}"), s.lastIndexOf("]"));
    const tree = parse(s.trim()) ?? (from >= 0 && to > from ? parse(s.slice(from, to + 1)) : undefined);
    if (tree === undefined) continue; // code, not data: a program is not guessed at
    const part = pricedPart(tree);
    const small = part === null ? undefined : slim(part);
    const text = small === undefined ? "" : outline(small).join("\n");
    if (countDataPrices(text) > 0 && !out.includes(text)) out.push(text);
  }
  return out.join("\n");
}
