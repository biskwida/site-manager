// src/destinations/wp-shortcodes.ts
// Divi and WPBakery pages for the connection without our plugin. Divi 4 and WPBakery keep a page as shortcodes in its
// content ([et_pb_text …]text[/et_pb_text]); Divi 5 keeps it as blocks whose texts sit in the block's JSON. Both are
// edited by exact replacement in the stored content, and a replacement that would change the page's structure is refused.
import { htmlText } from "../domain/html-text";
import { allBlockAttrs, blockJson } from "./wp-blocks";

export const isDivi5 = (content: string): boolean => /<!--\s+wp:divi\//.test(content);

const TAG = /\[(\/?)((?:et_pb|vc)_[a-z0-9_]+)((?:\s+[\w-]+="[^"]*"|\s+[\w-]+='[^']*'|\s+\/(?=\]))*)\s*\]/g;
const ATTR = /([\w-]+)=(?:"([^"]*)"|'([^']*)')/g;
/** Attributes a visitor reads. */
const TEXT_ATTR = /^(title|heading|subhead|subheading|name|position|company_name|author|job_title|number|currency|sum|per|label|text|h[1-6]|btn_title|alt|button(_one|_two)?_text)$/;
const isText = (s: string): boolean => /[\p{L}\p{N}]/u.test(htmlText(s));

/** The page's texts exactly as they can be given to a replacement, in document order. */
export function builderTexts(content: string): string[] {
  const out: string[] = [];
  if (isDivi5(content)) {
    const walk = (node: unknown, key: string, inContent: boolean): void => {
      if (typeof node === "string") {
        if (inContent && !/^(src|url|href|id|linkUrl|linkTarget|rel|icon|unicode|type|weight)$/i.test(key) && isText(node) && !/^(https?:|#|\/)\S*$/.test(node)) out.push(node);
      } else if (Array.isArray(node)) node.forEach((n) => walk(n, key, inContent));
      else if (node && typeof node === "object") for (const [k, v] of Object.entries(node)) walk(v, k, inContent || k === "innerContent");
    };
    for (const b of allBlockAttrs(content) ?? []) walk(b.attrs, "", false);
    return out;
  }
  let at = 0;
  const between = (s: string): void => {
    const t = s.replace(/<!--[\s\S]*?-->/g, "").trim();
    // A raw HTML module holds base64, not a text.
    if (isText(t) && !/^[A-Za-z0-9+/=]{24,}$/.test(t)) out.push(t);
  };
  for (const m of content.matchAll(TAG)) {
    between(content.slice(at, m.index));
    for (const a of m[3].matchAll(ATTR)) {
      const v = a[2] ?? a[3] ?? "";
      if (TEXT_ATTR.test(a[1]) && isText(v)) out.push(v);
    }
    at = m.index + m[0].length;
  }
  between(content.slice(at));
  return out;
}

/** Addresses of the page's photos, to swap one for another (Divi). */
export function builderPhotos(content: string): string[] {
  const found = [...content.matchAll(/(?:\bsrc="|"src":")(https?:[^"]+)"/g)].map((m) => m[1].replace(/\\\//g, "/"));
  return [...new Set(found)];
}

/** Tags, attribute names and nesting, without the values: what a text edit must leave alone. null = broken. */
function structure(content: string): string | null {
  const blocks = allBlockAttrs(content);
  if (!blocks) return null;
  const keys = (v: unknown): unknown => (Array.isArray(v) ? v.map(keys) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, keys(x)])) : typeof v);
  const tags = [...content.matchAll(TAG)].map((m) => `${m[1]}${m[2]}(${[...m[3].matchAll(ATTR)].map((a) => a[1]).join(",")})`);
  return JSON.stringify([blocks.map((b) => [b.name, keys(b.attrs)]), tags, (content.match(/\[\/?(?:et_pb|vc)_/g) ?? []).length]);
}

/** `count` is how often `find` occurs; `broken` = the new text would damage the page's structure. */
export function replaceInBuilder(content: string, find: string, replace: string): { content: string; count: number; broken: boolean } {
  const json = isDivi5(content);
  const enc = (s: string): string => (json ? blockJson(s).slice(1, -1) : s);
  const parts = content.split(enc(find));
  if (parts.length !== 2) return { content, count: parts.length - 1, broken: false };
  const next = parts.join(enc(replace));
  const before = structure(content);
  return { content: next, count: 1, broken: before === null || structure(next) !== before };
}
