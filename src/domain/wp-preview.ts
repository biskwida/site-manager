// src/domain/wp-preview.ts
// Preview lines for WordPress change rows (entities wp_*). Pure; both languages; undo-safe (an inverted
// row keeps the op with before/after swapped, so "after without replacements" reads as a restore).
import { keep, quote, tr } from "./format";
import { htmlText } from "./html-text";
import type { Change, Lang, Row } from "./types";

const OPTION_LABEL: Record<string, { bg: string; en: string }> = {
  blogname: { bg: "Име на сайта", en: "Site title" },
  blogdescription: { bg: "Слоган", en: "Tagline" },
  custom_logo: { bg: "Лого", en: "Logo" },
  site_icon: { bg: "Икона на сайта", en: "Site icon" },
};
const PRODUCT_FIELD: Record<string, { bg: string; en: string }> = {
  name: { bg: "име", en: "name" },
  regular_price: { bg: "цена", en: "price" },
  sale_price: { bg: "промоционална цена", en: "sale price" },
  stock_status: { bg: "наличност", en: "stock" },
  description: { bg: "описание", en: "description" },
  short_description: { bg: "кратко описание", en: "short description" },
};

/** One line, whitespace collapsed, at most `n` characters. */
export function clip(s: string, n = 80): string {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > n ? `${one.slice(0, n - 1)}…` : one;
}
const str = (v: unknown): string => (v === null || v === undefined ? "" : String(v));
const num = (v: unknown): string => (v === null || v === undefined ? "—" : `#${String(v)}`);

function pageTitle(b: Row, a: Row, id: string): string {
  return str(a.page_title) || str(b.page_title) || `#${id}`;
}

const MARKUP = /<[a-z!/]|\{\{sm_media_/i;
const attrs = (s: string, name: "href" | "src"): string[] => [...s.matchAll(new RegExp(`\\b${name}="([^"]+)"`, "gi"))].map((m) => m[1]);

/** What a replacement changes for a visitor, without page code: the text, the photos and the links it adds. */
function replacementLines(find: string, replace: string, lang: Lang, q: (s: string) => string): string[] {
  if (!MARKUP.test(find) && !MARKUP.test(replace)) return [`  ${q(find)} → ${q(replace)}`];
  // An anchor may end in the middle of a tag.
  const visible = (s: string) => htmlText(s.replace(/<[a-z!/][^>]*$/i, ""));
  const [from, to] = [visible(find), visible(replace)];
  const lines: string[] = [];
  if (from !== to) lines.push(!from ? `  ${tr(lang, "добавя", "adds")}: ${q(to)}` : !to ? `  ${tr(lang, "премахва", "removes")}: ${q(from)}` : `  ${q(from)} → ${q(to)}`);
  const added = (name: "href" | "src") => attrs(replace, name).filter((u) => !attrs(find, name).includes(u));
  // A photo just sent, or one that is already on the site.
  if (added("src").length > 0) lines.push(from && to ? `  ${tr(lang, "добавя снимка до", "adds a photo next to")} ${q(from)}` : `  ${tr(lang, "добавя снимка", "adds a photo")}`);
  for (const u of added("href")) lines.push(`  ${tr(lang, "нов адрес", "new address")}: ${clip(u, 100)}`);
  return lines.length ? lines : [`  ${tr(lang, "променя оформлението, не текста", "changes the layout, not the text")}`];
}

export function wpPreviewLines(c: Change, lang: Lang): string[] {
  const b: Row = c.before ?? {};
  const a: Row = c.after ?? {};
  // The site's own words (titles, texts, names, alt texts) stay as written in any language (kept).
  const q = (s: string) => quote(keep(clip(s)), lang);
  const named = (s: string) => quote(keep(s), lang);
  switch (c.op) {
    case "wp_edit_page": {
      const lines = [`• WordPress: ${a.post === true || b.post === true ? tr(lang, "новина", "news post") : tr(lang, "страница", "page")} ${named(pageTitle(b, a, c.entity_id))}`];
      const reps = Array.isArray(a.replacements) ? (a.replacements as { find: string; replace: string }[]) : [];
      if (a.title !== undefined && str(a.title) !== str(b.title)) lines.push(`  ${tr(lang, "заглавие", "title")}: ${q(str(b.title))} → ${q(str(a.title))}`);
      for (const r of reps) lines.push(...replacementLines(r.find, r.replace, lang, q));
      const contentChanged = str(a.content) !== str(b.content) || str(a.elementor_data) !== str(b.elementor_data);
      if (reps.length === 0 && contentChanged) lines.push(a.replacements === undefined && a.preview_url === undefined ? `  ${tr(lang, "връща предишния текст", "restores the previous text")}` : `  ${tr(lang, "нов текст на страницата", "new page text")}`);
      if (a.featured_media !== undefined && a.featured_media !== b.featured_media) lines.push(`  ${tr(lang, "нова водеща снимка", "new featured image")}`);
      if (typeof a.preview_url === "string" && a.preview_url) lines.push(`  ${tr(lang, "Преглед", "Preview")}: ${a.preview_url}`);
      return lines;
    }
    case "wp_upload_photo": {
      const row = c.after ?? c.before ?? {};
      const alt = str(lang === "bg" ? row.alt_bg : row.alt_en) || str(row.alt_bg) || str(row.title);
      if (c.after === null) {
        const lines = [`• WordPress: ${tr(lang, "премахва снимката", "removes photo")} ${named(alt)}`];
        if (row.as_featured === true) lines.push(`  ${tr(lang, "и водещата снимка на страница", "and the featured image of page")} ${named(str(row.page_title) || `#${str(row.page_id)}`)}`);
        return lines;
      }
      const lines = [`• WordPress: ${tr(lang, "качва снимка", "uploads photo")} ${named(alt)}`];
      if (row.as_featured === true) lines.push(`  ${tr(lang, "като водеща снимка на страница", "as the featured image of page")} ${named(str(row.page_title) || `#${str(row.page_id)}`)}`);
      return lines;
    }
    case "wp_set_option": {
      const label = OPTION_LABEL[c.entity_id]?.[lang] ?? c.entity_id;
      const isMedia = c.entity_id === "custom_logo" || c.entity_id === "site_icon";
      const show = (v: unknown) => (isMedia ? (typeof v === "string" && v.startsWith("{{") ? tr(lang, "новата снимка", "the new photo") : num(v)) : q(str(v)));
      return [`• WordPress: ${label}: ${show(b.value)} → ${show(a.value)}`];
    }
    case "wp_edit_menu": {
      const name = str(a.name) || str(b.name) || `#${c.entity_id}`;
      const before = Array.isArray(b.items) ? (b.items as Row[]) : [];
      const after = Array.isArray(a.items) ? (a.items as Row[]) : [];
      const lines = [`• WordPress: ${tr(lang, "меню", "menu")} ${named(name)}: ${before.length} → ${after.length} ${tr(lang, "елемента", "items")}`];
      for (const it of after.slice(0, 15)) lines.push(`  – ${keep(clip(str(it.title), 40))} → ${clip(str(it.url), 60)}`);
      if (after.length > 15) lines.push(`  … ${after.length - 15} ${tr(lang, "още", "more")}`);
      return lines;
    }
    case "wp_edit_product": {
      const name = str(a.product_name) || str(b.product_name) || `#${c.entity_id}`;
      const lines = [`• WordPress: ${tr(lang, "продукт", "product")} ${named(name)}`];
      for (const k of Object.keys(a)) {
        if (k === "product_name" || k === "currency" || str(a[k]) === str(b[k])) continue;
        const price = (v: unknown) => q(k.endsWith("_price") && str(v) && str(a.currency) ? `${str(v)} ${str(a.currency)}` : str(v));
        lines.push(`  ${PRODUCT_FIELD[k]?.[lang] ?? k}: ${price(b[k])} → ${price(a[k])}`);
      }
      return lines;
    }
    case "wp_add_post": {
      const row = c.after ?? b;
      const title = named(str(row.title));
      if (c.after === null) return [`• WordPress: ${tr(lang, "сваля новината", "takes down the news post")} ${title}`];
      const lines = [`• WordPress: ${row.status === "draft" ? tr(lang, "нова новина, скрита чернова", "new news post, a hidden draft") : tr(lang, "нова новина", "new news post")}: ${title}`];
      // The whole text, as visitors will read it: this is what the owner approves.
      lines.push(...keep(str(row.text).replace(/^[ \t]*#{1,4}[ \t]+/gm, "")).split("\n").map((l) => (l ? `  ${l}` : "")));
      if (str(row.category_name)) lines.push(`  ${tr(lang, "категория", "category")}: ${named(str(row.category_name))}`);
      if (row.listed === false) lines.push(`  ${tr(lang, "Сайтът няма страница с новини: тази ще се отваря само от своя линк.", "The site has no news page: this one opens only from its own link.")}`);
      return lines;
    }
    case "wp_remove_post": {
      const title = named(str(a.title) || str(b.title) || `#${c.entity_id}`);
      return [`• WordPress: ${a.status === "trash" ? tr(lang, "сваля новината", "takes down the news post") : tr(lang, "връща новината", "brings back the news post")} ${title}`];
    }
    default:
      return [`• ${c.op}`];
  }
}
