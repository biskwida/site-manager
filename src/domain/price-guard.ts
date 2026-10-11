// src/domain/price-guard.ts
// A misread chalkboard or voice note ("4.50" heard as "14.50") must not go live on one hurried tap: price moves above
// PRICE_JUMP get a warning block at the top of the preview and a second confirmation before they apply.
import { formatPrice, itemName, tr } from "./format";
import type { Change, Item, Lang } from "./types";

export const PRICE_JUMP = 0.3;

export interface PriceJump {
  item_id: string;
  name_bg: string;
  name_en: string;
  before: number;
  after: number;
}

/** Existing items whose price moves by more than PRICE_JUMP (set_price or update_item). New items have no "before" and are not checked. */
export function priceJumps(changes: Change[], items: Pick<Item, "id" | "name_bg" | "name_en">[]): PriceJump[] {
  const out: PriceJump[] = [];
  for (const c of changes) {
    if (c.op !== "set_price" && c.op !== "update_item") continue;
    const before = Number(c.before?.price_eur), after = Number(c.after?.price_eur);
    if (!(before > 0) || !Number.isFinite(after) || c.after?.price_eur === undefined) continue;
    if (Math.abs(after / before - 1) <= PRICE_JUMP + 1e-9) continue;
    const it = items.find((i) => i.id === c.entity_id) ?? (c.before as unknown as Pick<Item, "name_bg" | "name_en">);
    out.push({ item_id: c.entity_id, name_bg: String(it.name_bg ?? c.entity_id), name_en: String(it.name_en ?? c.entity_id), before, after });
  }
  return out;
}

function jumpLine(j: PriceJump, lang: Lang): string {
  const pct = Math.round((j.after / j.before - 1) * 100);
  return `${itemName(j, lang)}: ${formatPrice(j.before, lang)} → ${formatPrice(j.after, lang)} (${pct > 0 ? "+" : "−"}${Math.abs(pct)}%)`;
}

/** The block that opens the preview; empty when nothing jumps. Chat text has no font sizes, so capitals and ⚠️ do the shouting. */
export function jumpWarning(jumps: PriceJump[], lang: Lang): string {
  if (jumps.length === 0) return "";
  return [tr(lang, "⚠️ ГОЛЯМА ПРОМЯНА В ЦЕНА, проверете цифрите:", "⚠️ BIG PRICE CHANGE, check the numbers:"), ...jumps.map((j) => `   ${jumpLine(j, lang)}`)].join("\n");
}

/** The second question, sent with ✅ Yes, correct / ❌ Cancel after the owner taps Apply. */
export function confirmQuestion(jumps: PriceJump[], lang: Lang): string {
  return [
    tr(lang, "Верни ли са тези цени? Променят се с над 30%:", "Are these prices right? They change by more than 30%:"),
    ...jumps.map((j) => `• ${jumpLine(j, lang)}`),
    "",
    tr(lang, "Натиснете „Да, вярно е“, за да ги приложите.", "Tap “Yes, correct” to apply them."),
  ].join("\n");
}
