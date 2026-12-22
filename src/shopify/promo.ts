// src/shopify/promo.ts
// One promotion as a change row, and the season package built from what the store really sells.
import { randomUUID } from "node:crypto";
import type { ShopifyClient } from "../destinations/shopify-client";
import type { PromoBanner } from "../destinations/shopify-store-ops";
import type { Change, Lang } from "../domain/types";
import { localDate, zonedToIso } from "../time";
import { addDays, type Season } from "./seasons";

export interface PromoTarget { id: string; title: string; handle: string }
export const BANNER_MAX = 90;
/** Products in a season package. */
const PACKAGE_SIZE = 4;

/** Where a tap on the banner leads: the one product or collection on offer, else the whole catalogue. */
export function promoPath(products: PromoTarget[], collections: PromoTarget[]): string {
  if (products.length + collections.length !== 1) return "/collections/all";
  return products.length === 1 ? `/products/${products[0].handle}` : `/collections/${collections[0].handle}`;
}

/** Shopify keeps whole seconds; the same times go to the discount, the banner and the search for a lost answer. */
const seconds = (iso: string) => new Date(Math.floor(Date.parse(iso) / 1000) * 1000).toISOString();

/** The title, with the start date added when the store already had an automatic discount with this name (Shopify may refuse a second one). */
export async function freeTitle(client: ShopifyClient, title: string, startsAt: string, tz: string): Promise<string> {
  return (await client.discountTitleTaken(title)) ? `${title} (${localDate(new Date(startsAt), tz)})` : title;
}

export function promoChange(o: { title: string; percent: number; products: PromoTarget[]; collections: PromoTarget[]; starts_at: string; ends_at: string; banner: string | null; tz: string }): Change {
  const banner: PromoBanner | null = o.banner ? { text: o.banner, path: promoPath(o.products, o.collections) } : null;
  const slim = (l: PromoTarget[]) => l.map(({ id, title }) => ({ id, title }));
  return {
    position: 0, op: "shopify_promo", entity: "shopify_discount", entity_id: `new:${randomUUID()}`, before: null,
    after: { title: o.title, percent: o.percent, products: slim(o.products), collections: slim(o.collections), starts_at: seconds(o.starts_at), ends_at: seconds(o.ends_at), banner, tz: o.tz },
  };
}

/** The store's best sellers of the last 60 days that are still on sale, by pieces sold. */
export async function bestSellers(client: ShopifyClient, now: Date, max: number): Promise<PromoTarget[]> {
  const since = new Date(now.getTime() - 60 * 86_400_000).toISOString();
  const { orders } = await client.orders(`created_at:>='${since}'`, 250);
  const sold = new Map<string, number>();
  for (const o of orders) if (!o.cancelled && !o.test) for (const i of o.items) if (i.product_id) sold.set(i.product_id, (sold.get(i.product_id) ?? 0) + i.quantity);
  const out: PromoTarget[] = [];
  for (const [id] of [...sold].sort((a, b) => b[1] - a[1]).slice(0, max * 2)) {
    if (out.length >= max) break;
    const p = await client.product(id).catch(() => null); // deleted since
    if (p?.status === "ACTIVE") out.push({ id: p.id, title: p.title, handle: p.handle });
  }
  return out;
}

/** A season's package: a discount on the best sellers (a store without sales yet: its first products) with a banner. null = nothing on sale. */
export async function seasonPackage(client: ShopifyClient, season: Season, o: { now: Date; tz: string; lang: Lang }): Promise<Change | null> {
  let products = await bestSellers(client, o.now, PACKAGE_SIZE);
  if (products.length === 0) products = (await client.listProducts(50)).products.filter((p) => p.status === "ACTIVE").slice(0, PACKAGE_SIZE).map(({ id, title, handle }) => ({ id, title, handle }));
  if (products.length === 0) return null;
  const starts_at = zonedToIso(season.from, "00:00", o.tz);
  return promoChange({
    title: await freeTitle(client, `${season.name[o.lang]} ${season.date.slice(0, 4)}`, starts_at, o.tz), percent: season.percent, products, collections: [], banner: season.banner[o.lang], tz: o.tz,
    starts_at, ends_at: zonedToIso(addDays(season.to, 1), "00:00", o.tz),
  });
}
