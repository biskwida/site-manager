// src/domain/menu-preview.ts
// A whole menu in one proposal (src/menu-import): one line per section instead of three lines per dish, so the message stays within
// what a chat takes (Telegram: 4,096 characters, and the message is later edited with its result).
import { categoryName, formatPrice, itemName, keep, quote, tr } from "./format";
import type { Category, Change, Item, Lang, SiteState } from "./types";

/** More new (or removed) dishes than this are shown by section. */
export const BULK_DISHES = 12;
const MAX_SECTIONS = 16;
const NAMES_BUDGET = 2_200;

const BULK_OPS = new Set<Change["op"]>(["add_category", "add_item", "remove_item", "set_price"]);
const isSpecial = (c: Change) => ((c.after ?? c.before) as Partial<Item> | null)?.is_special === true;

/** Whether this set is a menu import (or its undo): it adds a section, or many dishes at once. */
export function isBulkMenu(changes: readonly Change[]): boolean {
  return changes.some((c) => c.op === "add_category") || changes.filter((c) => (c.op === "add_item" || c.op === "remove_item") && !isSpecial(c)).length > BULK_DISHES;
}
export function inBulk(c: Change): boolean {
  return BULK_OPS.has(c.op) && !isSpecial(c);
}

/** "a, b, c и още 4" within `budget` characters (the markers around names do not count). */
function list(names: string[], budget: number, lang: Lang): string {
  const shown: string[] = [];
  let used = 0;
  for (const n of names) {
    used += n.length + 2;
    if (shown.length > 0 && used > budget) break;
    shown.push(n);
  }
  const rest = names.length - shown.length;
  return shown.join(", ") + (rest > 0 ? ` ${tr(lang, `и още ${rest}`, `and ${rest} more`)}` : "");
}

/** The lines for the changes `inBulk` picks, from the state they were planned against. */
export function bulkMenuLines(s: SiteState, changes: readonly Change[], lang: Lang): string[] {
  const rows = changes.filter(inBulk);
  const categories = new Map<string, Category>(s.categories.map((c) => [c.id, c]));
  for (const c of rows) if (c.op === "add_category") categories.set(c.entity_id, (c.after ?? c.before) as unknown as Category);
  const itemOf = (c: Change) => s.items.find((i) => i.id === c.entity_id) ?? ((c.after ?? c.before) as unknown as Item);
  const label = (id: string) => {
    const c = categories.get(id);
    return quote(c ? keep(categoryName(c, lang)) : "?", lang);
  };
  const added = rows.filter((c) => (c.op === "add_item" && c.after !== null) || (c.op === "remove_item" && c.after?.active === true));
  const removed = rows.filter((c) => (c.op === "add_item" && c.after === null) || (c.op === "remove_item" && c.after?.active === false));
  const prices = rows.filter((c) => c.op === "set_price");
  const newSections = new Set(rows.filter((c) => c.op === "add_category" && c.after !== null).map((c) => c.entity_id));
  const goneSections = rows.filter((c) => c.op === "add_category" && c.after === null);

  const bySection = new Map<string, string[]>();
  for (const c of added) {
    const it = itemOf(c);
    const names = bySection.get(it.category_id) ?? [];
    names.push(`${keep(itemName(it, lang))} ${formatPrice(it.price_eur, lang)}`);
    bySection.set(it.category_id, names);
  }
  const groups = Math.min(bySection.size, MAX_SECTIONS) + (removed.length ? 1 : 0) + (prices.length ? 1 : 0);
  const budget = Math.floor(NAMES_BUDGET / Math.max(1, groups));
  const lines: string[] = [];
  let shown = 0;
  for (const [id, names] of bySection) {
    if (shown++ >= MAX_SECTIONS) continue;
    const head = newSections.has(id) ? tr(lang, `Нов раздел ${label(id)}`, `New section ${label(id)}`) : tr(lang, `Ново в ${label(id)}`, `New in ${label(id)}`);
    lines.push(`• ${head} (${names.length}): ${list(names, budget, lang)}`);
  }
  if (bySection.size > MAX_SECTIONS) lines.push(`• ${tr(lang, `и още ${bySection.size - MAX_SECTIONS} раздела`, `and ${bySection.size - MAX_SECTIONS} more sections`)}`);
  for (const id of newSections) if (!bySection.has(id)) lines.push(`• ${tr(lang, `Нов раздел ${label(id)}`, `New section ${label(id)}`)}`);
  if (prices.length) lines.push(`• ${tr(lang, "Нови цени", "New prices")} (${prices.length}): ${list(prices.map((c) => `${keep(itemName(itemOf(c), lang))} ${formatPrice(Number(c.before?.price_eur), lang)} → ${formatPrice(Number(c.after?.price_eur), lang)}`), budget, lang)}`);
  if (removed.length) lines.push(`• ${tr(lang, "Премахва", "Removes")} (${removed.length}): ${list(removed.map((c) => keep(itemName(itemOf(c), lang))), budget, lang)}`);
  if (goneSections.length) lines.push(`• ${tr(lang, "Премахва раздели", "Removes sections")}: ${list(goneSections.map((c) => label(c.entity_id)), 400, lang)}`);
  return lines;
}
