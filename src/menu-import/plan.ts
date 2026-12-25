// src/menu-import/plan.ts
// Pure. From a menu that was read (src/menu-import/reader.ts) to the changes that bring the site in line with it: new sections, new
// dishes and new prices. Careful by design: a dish that is already on the site keeps its names, text, allergens and photo, and a dish
// the imported menu does not have stays, unless the owner said the imported menu replaces everything.
import type { ChangeOp, Item, SiteState } from "../domain/types";
import type { ExtractResult } from "../wizard/extract";
import { normName } from "./reader";

export type ImportOp = Extract<ChangeOp, { op: "add_category" | "add_item" | "set_price" | "remove_item" }>;
export interface ImportPlan {
  changes: ImportOp[];
  sections: number;
  added: number;
  repriced: number;
  removed: number;
  /** Dishes on both, at the same price. */
  same: number;
  /** Dishes on the site that the imported menu does not have, and that stay. */
  kept: string[];
}

const sameName = (a: { name_bg: string; name_en: string }, b: { name_bg: string; name_en: string }) => {
  const bg = normName(a.name_bg);
  const en = normName(a.name_en);
  return (bg !== "" && bg === normName(b.name_bg)) || (en !== "" && en === normName(b.name_en));
};

export function planMenuImport(s: SiteState, menu: ExtractResult, o: { replaceAll?: boolean; newId?: () => string } = {}): ImportPlan {
  const newId = o.newId ?? (() => crypto.randomUUID());
  const current = s.items.filter((i) => i.active && !i.is_special);
  const active = s.categories.filter((c) => c.active);
  const matched = new Set<string>();
  const sections: ImportOp[] = [];
  const prices: ImportOp[] = [];
  const dishes: ImportOp[] = [];
  let same = 0;

  // The dishes that are in the section of the same name are matched first, so "Мохито" the cocktail never takes "Мохито" the lemonade.
  const rows = menu.categories.map((c) => ({ c, category: active.find((k) => sameName(k, c)) ?? null, left: [] as ExtractResult["categories"][number]["items"] }));
  const settle = (it: ExtractResult["categories"][number]["items"][number], found: Item) => {
    matched.add(found.id);
    if (found.price_eur === it.price_eur) same++;
    else prices.push({ op: "set_price", item_id: found.id, price_eur: it.price_eur });
  };
  for (const r of rows) for (const it of r.c.items) {
    const found = r.category && current.find((x) => !matched.has(x.id) && x.category_id === r.category!.id && sameName(x, it));
    if (found) settle(it, found);
    else r.left.push(it);
  }
  for (const r of rows) {
    const fresh = r.left.filter((it) => {
      const found = current.find((x) => !matched.has(x.id) && sameName(x, it));
      if (found) settle(it, found);
      return !found;
    });
    if (fresh.length === 0) continue;
    let categoryId = r.category?.id;
    if (!categoryId) {
      categoryId = newId();
      sections.push({ op: "add_category", id: categoryId, name_bg: r.c.name_bg, name_en: r.c.name_en });
    }
    for (const it of fresh) dishes.push({ op: "add_item", id: newId(), item: { category_id: categoryId, name_bg: it.name_bg, name_en: it.name_en, desc_bg: it.desc_bg, desc_en: it.desc_en, price_eur: it.price_eur, allergens: it.allergens, is_special: false, special_expires_at: null } });
  }
  const missing = current.filter((x) => !matched.has(x.id));
  const removals: ImportOp[] = o.replaceAll ? missing.map((x) => ({ op: "remove_item", item_id: x.id })) : [];
  return {
    changes: [...sections, ...prices, ...dishes, ...removals],
    sections: sections.length, added: dishes.length, repriced: prices.length, removed: removals.length, same,
    kept: o.replaceAll ? [] : missing.map((x) => x.name_bg || x.name_en),
  };
}
