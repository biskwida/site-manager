// src/domain/shopify-preview.ts
// Preview lines for Shopify change rows (entities shopify_*). Pure; both languages; undo-safe (an inverted row keeps
// the op with before/after swapped, so every line still reads old → new).
import { formatDateTime } from "../time";
import { keep, quote, tr } from "./format";
import type { Change, Lang, Row } from "./types";
import { clip } from "./wp-preview";

const STATUS: Record<string, { bg: string; en: string }> = {
  ACTIVE: { bg: "активен", en: "active" },
  DRAFT: { bg: "чернова", en: "draft" },
  ARCHIVED: { bg: "архивиран", en: "archived" },
};
const str = (v: unknown): string => (v === null || v === undefined ? "" : String(v));
type VariantRow = { id: string; title?: string; price?: string; compare_at_price?: string | null };
const variants = (r: Row): VariantRow[] => (Array.isArray(r.variants) ? (r.variants as VariantRow[]) : []);

type StockRow = { id: string; title?: string; tracked: boolean; levels: { quantity: number }[] };
const stockRows = (r: Row): StockRow[] => (Array.isArray(r.variants) ? (r.variants as StockRow[]) : []);
const rowsOf = (v: unknown): { title?: unknown }[] => (Array.isArray(v) ? (v as { title?: unknown }[]) : []);

/** "13.5" → "13.50 EUR"; an empty price is a dash. Shopify prices are in the store's currency, not always euro. */
function money(v: unknown, currency: string): string {
  if (v === null || v === undefined || v === "") return "—";
  const n = Number(v);
  return `${Number.isFinite(n) ? n.toFixed(2) : str(v)}${currency ? ` ${currency}` : ""}`;
}

export function shopifyPreviewLines(c: Change, lang: Lang): string[] {
  const b: Row = c.before ?? {};
  const a: Row = c.after ?? {};
  const q = (s: string) => quote(keep(clip(s)), lang);
  const named = (s: string) => quote(keep(s), lang);
  switch (c.op) {
    case "shopify_edit_product": {
      const name = str(b.product_title) || str(a.product_title) || c.entity_id;
      const currency = str(a.currency) || str(b.currency);
      const lines = [`• Shopify: ${tr(lang, "продукт", "product")} ${named(name)}`];
      if (a.title !== undefined && str(a.title) !== str(b.title)) lines.push(`  ${tr(lang, "име", "name")}: ${q(str(b.title))} → ${q(str(a.title))}`);
      if (a.description_html !== undefined && str(a.description_html) !== str(b.description_html)) lines.push(`  ${tr(lang, "описание", "description")}: ${q(strip(str(b.description_html)))} → ${q(strip(str(a.description_html)))}`);
      if (a.status !== undefined && str(a.status) !== str(b.status)) lines.push(`  ${tr(lang, "статус", "status")}: ${STATUS[str(b.status)]?.[lang] ?? str(b.status)} → ${STATUS[str(a.status)]?.[lang] ?? str(a.status)}`);
      const was = new Map(variants(b).map((v) => [v.id, v]));
      const all = variants(a);
      for (const v of all) {
        const old = was.get(v.id);
        // A product with one variant shows the price on its own; several variants are named.
        const label = all.length > 1 || (v.title && v.title !== "Default Title") ? `${keep(clip(str(v.title), 40))}: ` : "";
        if (v.price !== undefined) lines.push(`  ${label}${tr(lang, "цена", "price")}: ${money(old?.price, currency)} → ${money(v.price, currency)}`);
        if (v.compare_at_price !== undefined) lines.push(`  ${label}${tr(lang, "стара цена (зачеркната)", "compare-at price")}: ${money(old?.compare_at_price, currency)} → ${money(v.compare_at_price, currency)}`);
      }
      return lines;
    }
    case "shopify_add_product": {
      const row = c.after ?? c.before ?? {};
      if (c.after === null) return [row.status === "ACTIVE" ? `• Shopify: ${tr(lang, "скрива продукт (става чернова)", "hides the product (back to draft)")} ${named(str(row.title))}` : `• Shopify: ${tr(lang, "изтрива черновата на продукт", "deletes the draft product")} ${named(str(row.title))}`];
      const live = row.status === "ACTIVE";
      const photos = Array.isArray(row.photos) ? row.photos.length : 0;
      const lines = [`• Shopify: ${live ? tr(lang, "нов продукт", "new product") : tr(lang, "нов продукт (чернова)", "new product (draft)")} ${named(str(row.title))}`, `  ${tr(lang, "цена", "price")}: ${money(row.price, str(row.currency))}`];
      if (row.compare_at_price) lines.push(`  ${tr(lang, "стара цена (зачеркната)", "compare-at price")}: ${money(row.compare_at_price, str(row.currency))}`);
      if (row.description_html) lines.push(`  ${tr(lang, "описание", "description")}: ${q(strip(str(row.description_html)))}`);
      const category = str((row.category as { name?: string } | undefined)?.name);
      if (category) lines.push(`  ${tr(lang, "категория", "category")}: ${named(category)}`);
      if (photos > 0) lines.push(`  ${tr(lang, "снимки", "photos")}: ${photos}`);
      lines.push(`  ${live ? tr(lang, "Излиза в магазина веднага след ✅.", "It goes live in the shop right after ✅.") : tr(lang, "Остава скрит, докато не го активирате.", "It stays hidden until you activate it.")}`);
      return lines;
    }
    case "shopify_edit_page": {
      const name = str(b.page_title) || str(a.page_title) || c.entity_id;
      const lines = [`• Shopify: ${tr(lang, "страница", "page")} ${named(name)}`];
      const reps = Array.isArray(a.replacements) ? (a.replacements as { find: string; replace: string }[]) : [];
      if (a.title !== undefined && str(a.title) !== str(b.title)) lines.push(`  ${tr(lang, "заглавие", "title")}: ${q(str(b.title))} → ${q(str(a.title))}`);
      for (const r of reps) lines.push(`  ${q(r.find)} → ${q(r.replace)}`);
      if (reps.length === 0 && a.body !== undefined && str(a.body) !== str(b.body)) lines.push(a.restores === true || a.replacements === undefined ? `  ${tr(lang, "връща предишния текст", "restores the previous text")}` : `  ${tr(lang, "нов текст на страницата", "new page text")}`);
      return lines;
    }
    case "shopify_set_stock": {
      const was = new Map(stockRows(b).map((v) => [v.id, v]));
      const total = (v?: StockRow) => (v ? v.levels.reduce((n, l) => n + l.quantity, 0) : 0);
      const name = str(a.product_title) || str(b.product_title);
      return stockRows(a).map((v) => {
        const old = was.get(v.id);
        const label = `• Shopify: ${named(v.title && v.title !== "Default Title" ? `${name}, ${v.title}` : name)}`;
        const uncounted = tr(lang, "без отчитане на наличност", "stock not counted");
        const before = old && !old.tracked ? uncounted : String(total(old));
        if (!v.tracked) return `${label}: ${before} → ${uncounted}`;
        return total(v) === 0 ? `${label}: ${tr(lang, "изчерпан", "sold out")} (${tr(lang, "беше", "was")}: ${before})` : `${label}: ${tr(lang, "наличност", "stock")} ${before} → ${total(v)}`;
      });
    }
    case "shopify_ship_order": {
      const lines = [`• Shopify: ${tr(lang, "поръчка", "order")} ${keep(str(a.order_name))} ${tr(lang, "е изпратена", "is shipped")}`, `  ${keep(clip(str(a.items), 200))}`];
      if (a.number) lines.push(`  ${tr(lang, "номер за проследяване", "tracking number")}: ${keep(str(a.number))}${a.company ? ` (${keep(str(a.company))})` : ""}`);
      lines.push(`  ${a.notify === false ? tr(lang, "Клиентът няма да получи имейл.", "The customer gets no email.") : tr(lang, "Shopify веднага изпраща имейл на клиента.", "Shopify emails the customer at once.")} ${tr(lang, "Това не може да се отмени.", "This cannot be undone.")}`);
      return lines;
    }
    case "shopify_promo": {
      const row = c.after ?? c.before ?? {};
      if (c.after === null) return [`• Shopify: ${tr(lang, "спира промоцията", "ends the promotion")} ${named(str(row.title))}${row.banner ? ` ${tr(lang, "и сваля банера", "and removes the banner")}` : ""}`];
      const list = [...rowsOf(row.collections), ...rowsOf(row.products)].map((x) => str(x.title)).filter(Boolean);
      const tz = str(row.tz) || "UTC";
      const lines = [
        `• Shopify: ${tr(lang, "промоция", "promotion")} ${named(str(row.title))}: -${str(row.percent)}%`,
        `  ${tr(lang, "за", "on")}: ${list.length > 0 ? list.map((t) => named(t)).join(", ") : tr(lang, "целия магазин", "the whole store")}`,
        `  ${tr(lang, "от", "from")} ${formatDateTime(str(row.starts_at), lang, tz)} ${tr(lang, "до", "until")} ${formatDateTime(str(row.ends_at), lang, tz)}`,
      ];
      const banner = row.banner as { text?: string } | null | undefined;
      if (banner?.text) lines.push(`  ${tr(lang, "банер", "banner")}: ${named(banner.text)}`);
      lines.push(`  ${tr(lang, "Спира сама в края.", "It ends by itself.")}`);
      return lines;
    }
    default:
      return [`• ${c.op}`];
  }
}

/** HTML to one line of plain text (for previews and for the agent to read). */
export function strip(html: string): string {
  return html.replace(/<(br|\/p|\/div|\/h[1-6]|\/li)\s*\/?>/gi, " ").replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, " ").trim();
}
