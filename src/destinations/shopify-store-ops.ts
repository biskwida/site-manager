// src/destinations/shopify-store-ops.ts
// The Shopify pushes beyond products and pages: stock, marking an order shipped, and promotions (a discount with Claudia's
// banner). Each one can run again after a failure without doing its work twice: it reads what is already done first.
import { randomUUID } from "node:crypto";
import type { Change, Row } from "../domain/types";
import { createdIn, type Pushed, type Ready } from "./shopify";
import { ShopifyApiError, type ShopifyClient, type ShopifyTracking } from "./shopify-client";
import type { PushContext } from "./types";

/** Where the theme block reads the banners: `app.metafields.claudia.banners` (shopify/extensions/claudia-banner). */
export const BANNER_NAMESPACE = "claudia";
export const BANNER_KEY = "banners";

export interface StockRow { id: string; title?: string; tracked: boolean; policy: string; levels: { location_id: string; quantity: number }[] }
export interface PromoBanner { text: string; path: string }
interface BannerEntry extends PromoBanner { id: string; starts_at: string; ends_at: string }

const stockRows = (r: Row | null): StockRow[] => (Array.isArray(r?.variants) ? (r.variants as StockRow[]) : []);

/**
 * Stock of one product's variants. Sales move stock all day, so selling out (0) is written over whatever is there; any other
 * number stops with a conflict when the stock is no longer what the owner saw.
 */
export async function pushStock(client: ShopifyClient, c: Change): Promise<Ready> {
  const want = stockRows(c.after);
  const was = new Map(stockRows(c.before).map((v) => [v.id, v]));
  const current = new Map((await client.stock(want.map((v) => v.id))).map((v) => [v.variant_id, v]));
  const quantities: { item_id: string; location_id: string; from: number; to: number }[] = [];
  const count: { id: string; tracked?: boolean; policy?: string }[] = [];
  const uncount: { id: string; tracked?: boolean; policy?: string }[] = [];
  for (const v of want) {
    const cur = current.get(v.id);
    if (!cur) throw new ShopifyApiError(404, "sm_shopify_missing", `A variant of "${String(c.after?.product_title ?? "")}" no longer exists.`, { retry: false });
    const rules = { id: v.id, ...(cur.tracked !== v.tracked ? { tracked: v.tracked } : {}), ...(cur.policy !== v.policy ? { policy: v.policy } : {}) };
    if (Object.keys(rules).length > 1) (v.tracked ? count : uncount).push(rules);
    for (const l of v.levels) {
      const now = cur.levels.find((x) => x.location_id === l.location_id);
      if (!now || now.quantity === l.quantity) continue;
      const seen = was.get(v.id)?.levels.find((x) => x.location_id === l.location_id)?.quantity;
      if (l.quantity !== 0 && now.quantity !== seen) throw new ShopifyApiError(409, "sm_shopify_conflict", `The stock of "${cur.product_title}" changed in the meantime.`, { retry: false });
      quantities.push({ item_id: cur.item_id, location_id: l.location_id, from: now.quantity, to: l.quantity });
    }
  }
  return async () => {
    // Counting is switched on before the number is written, and off (an undo) only after it is back.
    if (count.length > 0) await client.updateVariantStockRules(c.entity_id, count);
    if (quantities.length > 0) await client.setQuantities(quantities, randomUUID());
    if (uncount.length > 0) await client.updateVariantStockRules(c.entity_id, uncount);
    return { entity: "shopify_product", id: c.entity_id, stock: quantities.length };
  };
}

/** Marks everything left of an order as shipped, one fulfilment per location. An order with nothing left to ship is already done. */
export async function shipOrder(client: ShopifyClient, c: Change): Promise<Record<string, unknown>> {
  const a = c.after ?? {};
  const f = await client.fulfillmentOrders(c.entity_id);
  if (f.cancelled) throw new ShopifyApiError(409, "sm_shopify_cancelled", "The order was cancelled.", { retry: false });
  if (f.open.length === 0) {
    if (f.held > 0) throw new ShopifyApiError(409, "sm_shopify_held", "The order is on hold in Shopify.", { retry: false });
    return { entity: "shopify_order", id: c.entity_id, already: true };
  }
  const tracking: ShopifyTracking = {};
  for (const k of ["number", "company", "url"] as const) if (typeof a[k] === "string" && a[k]) tracking[k] = a[k] as string;
  for (const location of new Set(f.open.map((o) => o.location))) {
    await client.createFulfillment(f.open.filter((o) => o.location === location).map((o) => o.id), tracking, a.notify !== false);
  }
  return { entity: "shopify_order", id: c.entity_id, already: false };
}

function readBanners(value: string | undefined): BannerEntry[] {
  try {
    const v = JSON.parse(value ?? "") as { banners?: unknown };
    return Array.isArray(v.banners) ? (v.banners as BannerEntry[]) : [];
  } catch {
    return [];
  }
}

/** Puts one banner in the list (or takes it out with `entry` null) and drops the ones that have ended. */
async function writeBanner(client: ShopifyClient, id: string, entry: BannerEntry | null, now: Date): Promise<void> {
  const { owner_id, field } = await client.appMetafield(BANNER_NAMESPACE, BANNER_KEY);
  const old = readBanners(field?.value);
  if (!entry && !old.some((b) => b.id === id)) return;
  const banners = old.filter((b) => b.id !== id && Date.parse(b.ends_at) > now.getTime());
  if (entry) banners.push(entry);
  await client.setAppMetafield(owner_id, BANNER_NAMESPACE, BANNER_KEY, { banners }, field?.digest ?? null);
}

/**
 * A promotion: an automatic discount with its own start and end, and the banner with the same two times. Both are written once,
 * at the approval; Shopify starts and ends the discount, and the theme block shows the banner only between its times.
 */
export async function startPromo(client: ShopifyClient, c: Change, ctx: PushContext, pushed: Record<string, unknown>[]): Promise<Record<string, unknown>> {
  const a = c.after ?? {};
  const starts_at = String(a.starts_at);
  const ends_at = String(a.ends_at);
  if (Date.parse(ends_at) <= ctx.now.getTime()) throw new ShopifyApiError(409, "sm_shopify_over", "The promotion's end has already passed.", { retry: false });
  const ids = (k: string) => (Array.isArray(a[k]) ? (a[k] as { id: string }[]).map((x) => x.id) : []);
  let made: Pushed | null = createdIn(ctx.prior ?? [], c.entity_id);
  if (!made) {
    const title = String(a.title);
    const id = (await client.findDiscount(title, starts_at)) ?? (await client.createDiscount({ title, percent: Number(a.percent), starts_at, ends_at, product_ids: ids("products"), collection_ids: ids("collections") }));
    made = { entity: "shopify_discount", source_id: c.entity_id, id };
    await ctx.checkpoint?.({ pushed: [...pushed, made] });
  }
  const banner = a.banner as PromoBanner | null | undefined;
  if (banner) await writeBanner(client, c.entity_id, { id: c.entity_id, text: banner.text, path: banner.path, starts_at, ends_at }, ctx.now);
  return { ...made };
}

/** Undo of a promotion: the banner goes, a running discount ends now, one that has not started is deleted. */
export async function endPromo(client: ShopifyClient, c: Change, ctx: PushContext): Promise<Record<string, unknown>> {
  await writeBanner(client, c.entity_id, null, ctx.now);
  const original = ctx.changeSet.undoes_id && ctx.resultsOf ? createdIn(await ctx.resultsOf(ctx.changeSet.undoes_id), c.entity_id) : null;
  // No id on record (the answer was lost, or the store was connected anew): the running discount is found by its name and start.
  const id = original ? String(original.id) : c.before ? await client.findDiscount(String(c.before.title), String(c.before.starts_at)) : null;
  if (id) {
    const status = await client.discountStatus(id);
    if (status === "SCHEDULED") await client.deleteDiscount(id);
    else if (status === "ACTIVE") await client.endDiscount(id);
  }
  return { entity: "shopify_discount", source_id: c.entity_id, ended: true };
}
