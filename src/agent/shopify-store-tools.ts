// src/agent/shopify-store-tools.ts
// Agent tools for running a Shopify store: orders, stock, promotions with a banner, seasons and what Claudia sends on her own.
// Reads show no customer data (Claudia never asks Shopify for any). Writes are change sets the owner approves, except
// shopify_settings, which only changes Claudia's own messages.
import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { ORDERS_TO_SHIP, type ShopifyOrder, type ShopifyStock } from "../destinations/shopify-client";
import type { StockRow } from "../destinations/shopify-store-ops";
import type { Change } from "../domain/types";
import { BANNER_MAX, bestSellers, freeTitle, promoChange, type PromoTarget } from "../shopify/promo";
import { addDays, upcomingSeasons } from "../shopify/seasons";
import { bannerLink, orderLink, shopifySettings, shopTz } from "../shopify/settings";
import { formatDateTime, localDate, zonedToIso } from "../time";
import { Id, shopifyKit, Summary } from "./shopify-kit";
import type { ToolDeps, ToolKit } from "./tools";

const LocalTime = z.string().regex(/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/);

export const ShopifyShipOrderSchema = z.object({
  ...Summary,
  order: z.string().regex(/^#?[\p{L}\p{N}._-]{1,40}$/u).describe('The order number the owner wrote, e.g. "1042"'),
  tracking_number: z.string().min(1).max(100).optional(),
  tracking_company: z.string().min(1).max(100).optional().describe('The carrier, only if the owner named it, e.g. "DHL Express", "Econt"'),
  tracking_url: z.string().url().startsWith("https://").optional().describe("Only a link the owner sent"),
  notify_customer: z.boolean().optional().describe("Default true: Shopify emails the customer that the order is on its way. false only when the owner asks for no email."),
});
export const ShopifySetStockSchema = z.object({
  ...Summary,
  items: z
    .array(
      z.object({
        product_id: Id.describe("An id from shopify_list_store or shopify_low_stock"),
        variant_id: Id.optional().describe("Only one option of the product (size, colour); leave out for the whole product"),
        sold_out: z.literal(true).optional().describe("Nothing left: customers cannot order it"),
        quantity: z.number().int().min(0).max(1_000_000).optional().describe("How many there are now (the total, not how many were added)"),
      }),
    )
    .min(1)
    .max(30)
    .describe("Everything this request changes, in ONE call"),
});
export const ShopifyPromoSchema = z.object({
  ...Summary,
  title: z.string().min(1).max(100).describe('The discount\'s name; customers see it in the cart, so write it in the store\'s language ("Weekend sale")'),
  percent: z.number().int().min(1).max(90).describe("Percent off, a whole number"),
  whole_store: z.literal(true).optional().describe("Only when the owner said everything / the whole store"),
  product_ids: z.array(Id).max(50).optional().describe("Ids from shopify_list_store"),
  collection_ids: z.array(Id).max(20).optional().describe("Ids from shopify_list_collections"),
  starts: LocalTime.optional().describe('Local time in the store, "2026-12-24" (from midnight) or "2026-12-24T18:00"; leave out to start right after ✅'),
  ends: LocalTime.describe('Local time in the store: "2026-12-27" (to the end of that day) or "2026-12-27T20:00". Ask the owner when they gave no end.'),
  banner: z.string().min(1).max(BANNER_MAX).nullable().describe("The line on top of the shop while the promotion runs, in the store's language, with the percent and what it is on. null only when the owner wants no banner."),
});
export const ShopifySettingsSchema = z.object({
  morning_brief: z.boolean().optional(),
  brief_hour: z.number().int().min(0).max(23).optional().describe("Local hour of the morning brief"),
  order_messages: z.boolean().optional().describe("A message for each new order"),
  low_stock: z.number().int().min(0).max(1000).optional().describe("The brief lists products with this many left or fewer"),
  season_packages: z.boolean().optional(),
  banner_switched_on: z.boolean().optional().describe("true once the owner says they opened the banner link and pressed Save"),
});

export function shopifyStoreTools(d: ToolDeps, k: ToolKit) {
  const shop = d.shopify;
  if (!shop) return [];
  const { requireOwner, api, gid, propose } = shopifyKit(d, k);
  const connection = async () => {
    const dest = await d.store.getDestination(d.venueId, "shopify");
    if (!dest) throw new Error("The Shopify store is no longer connected.");
    return { dest, set: shopifySettings(dest), tz: shopTz(dest, (await d.store.getVenue(d.venueId)).tz) };
  };
  const orderRow = (o: ShopifyOrder, tz: string) => ({
    order: o.name, placed: formatDateTime(o.created_at, k.lang, tz), total: `${Number(o.total).toFixed(2)} ${o.currency}`, payment: o.payment, shipping: o.fulfillment,
    items: o.items.map((i) => `${i.quantity} × ${i.title}`), items_count: o.items_count, link: orderLink(shop.shopDomain, o.id),
    ...(o.cancelled ? { cancelled: true } : {}), ...(o.test ? { test_order: true } : {}),
  });

  const listOrders = betaZodTool({
    name: "shopify_list_orders",
    description: "The store's orders, without any customer details: number, date, total, payment and shipping status, items and a link to the order in the Shopify admin. show: to_ship = still to be shipped, oldest first; recent = the newest; one = the order with this number.",
    inputSchema: z.object({ show: z.enum(["to_ship", "recent", "one"]), order: z.string().max(40).optional().describe('With show "one": the order number') }),
    run: (input) =>
      k.attempt(async () => {
        requireOwner();
        const { tz } = await connection();
        if (input.show === "one") return orderRow(await findOrder(input.order ?? ""), tz);
        const r = await api(() => (input.show === "to_ship" ? shop.orders(ORDERS_TO_SHIP, 20, { oldest: true }) : shop.orders("", 20)));
        const orders = input.show === "to_ship" ? r.orders.filter((o) => !o.cancelled) : r.orders;
        return { orders: orders.map((o) => orderRow(o, tz)), more: r.more, note: "Claudia sees no names, addresses or emails; for those give the order's link. Orders older than 60 days are not visible here." };
      }),
  });

  /** The order with exactly this number; "1042" and "#1042" are the same. */
  const findOrder = async (raw: string): Promise<ShopifyOrder> => {
    const bare = raw.replace(/^#/, "").trim();
    if (!/^[\p{L}\p{N}._-]{1,40}$/u.test(bare)) throw new Error("Give the order number, e.g. 1042.");
    const { orders } = await api(() => shop.orders(`name:${bare}`, 10));
    const o = orders.find((x) => x.name.replace(/^#/, "").toLowerCase() === bare.toLowerCase());
    if (!o) throw new Error(`There is no order "${bare}" from the last 60 days. Ask the owner to check the number, or show the open ones with shopify_list_orders.`);
    return o;
  };

  const shipOrder = betaZodTool({
    name: "shopify_ship_order",
    description: "Propose marking an order as shipped, with its tracking number when the owner gave one. After ✅ Shopify emails the customer at once, and it cannot be undone. Everything still unshipped in the order is marked; for a part of an order point the owner to the order's link.",
    inputSchema: ShopifyShipOrderSchema,
    run: (input) =>
      k.attempt(async () => {
        requireOwner();
        const o = await findOrder(input.order);
        if (o.cancelled) throw new Error(`Order ${o.name} is cancelled, so it cannot be marked as shipped.`);
        const f = await api(() => shop.fulfillmentOrders(o.id));
        if (f.open.length === 0) throw new Error(f.held > 0 ? `Order ${o.name} is on hold in Shopify; the owner must release it there first: ${orderLink(shop.shopDomain, o.id)}` : `Order ${o.name} has nothing left to ship (status ${f.status}).`);
        const after = {
          order_name: o.name, shipped: true, items: f.open.flatMap((x) => x.items).map((i) => `${i.quantity} × ${i.title}`).join(", "), notify: input.notify_customer ?? true,
          ...(input.tracking_number ? { number: input.tracking_number.trim() } : {}), ...(input.tracking_company ? { company: input.tracking_company.trim() } : {}), ...(input.tracking_url ? { url: input.tracking_url } : {}),
        };
        return propose(input.summary_bg, input.summary_en, [{ position: 0, op: "shopify_ship_order", entity: "shopify_order", entity_id: o.id, before: { order_name: o.name, shipped: false }, after }]);
      }),
  });

  const lowStock = betaZodTool({
    name: "shopify_low_stock",
    description: "Products on sale that are running out (stock counted by Shopify, lowest first), with the product and variant ids shopify_set_stock takes.",
    inputSchema: z.object({ at_most: z.number().int().min(0).max(1000).optional().describe("Default: the owner's own limit (3 unless changed)") }),
    run: (input) =>
      k.attempt(async () => {
        const { set } = await connection();
        const max = input.at_most ?? set.low_stock;
        return { at_most: max, products: await api(() => shop.lowStock(max)), note: "Products whose stock Shopify does not count are never listed." };
      }),
  });

  const setStock = betaZodTool({
    name: "shopify_set_stock",
    description: "Propose a new stock: sold out, or how many there are now. Put every product of the request in this one call. Shopify counts the stock from then on. Nothing changes until the owner taps ✅.",
    inputSchema: ShopifySetStockSchema,
    run: (input) =>
      k.attempt(async () => {
        requireOwner();
        const wanted = new Map<string, number | null>(); // variant id → quantity, null = sold out
        for (const it of input.items) {
          if ((it.sold_out === true) === (it.quantity !== undefined)) throw new Error("Each item takes either sold_out: true or a quantity.");
          const product = await api(() => shop.product(gid("Product", it.product_id)));
          const only = it.variant_id === undefined ? null : gid("ProductVariant", it.variant_id);
          const ids = product.variants.map((v) => v.id).filter((id) => only === null || id === only);
          if (ids.length === 0) throw new Error(`Variant ${only} does not belong to "${product.title}"; use the ids from shopify_read_product.`);
          if (it.quantity !== undefined && ids.length > 1) throw new Error(`"${product.title}" has ${ids.length} options; ask the owner how many there are of each, and send one item per variant_id.`);
          if (only === null && product.more_variants) throw new Error(`"${product.title}" has more than 100 options; its stock must be changed in the Shopify admin.`);
          for (const id of ids) {
            if (wanted.has(id)) throw new Error(`"${product.title}" is listed twice; merge it into one item.`);
            wanted.set(id, it.sold_out || it.quantity === 0 ? null : it.quantity!);
          }
        }
        const current = await api(() => shop.stock([...wanted.keys()]));
        const groups = new Map<string, { title: string; was: StockRow[]; next: StockRow[] }>();
        const levels = (v: ShopifyStock, to?: number) => v.levels.map((l) => ({ location_id: l.location_id, quantity: to ?? l.quantity }));
        for (const v of current) {
          const to = wanted.get(v.variant_id)!;
          if (v.more_levels) throw new Error(`"${v.product_title}" is kept in more than 50 places, so its stock must be changed in the Shopify admin → Products → Inventory.`);
          if (to !== null && v.levels.length !== 1) throw new Error(`"${v.product_title}" is kept in ${v.levels.length} places, so Claudia can only mark it sold out; the number is set in the Shopify admin → Products → Inventory.`);
          const was: StockRow = { id: v.variant_id, title: v.title, tracked: v.tracked, policy: v.policy, levels: levels(v) };
          const next: StockRow = { id: v.variant_id, title: v.title, tracked: true, policy: to === null ? "DENY" : v.policy, levels: levels(v, to ?? 0) };
          if (JSON.stringify(was) === JSON.stringify(next)) continue;
          const g = groups.get(v.product_id) ?? { title: v.product_title, was: [], next: [] };
          g.was.push(was);
          g.next.push(next);
          groups.set(v.product_id, g);
        }
        if (groups.size === 0) throw new Error("Nothing would change: the store already has this stock.");
        const rows = [...groups].map(([id, g], position): Change => ({ position, op: "shopify_set_stock", entity: "shopify_product", entity_id: id, before: { product_title: g.title, variants: g.was }, after: { product_title: g.title, variants: g.next } }));
        return propose(input.summary_bg, input.summary_en, rows);
      }),
  });

  const listCollections = betaZodTool({
    name: "shopify_list_collections",
    description: "The store's collections (id, name, number of products), for a promotion on a whole collection.",
    inputSchema: z.object({ search: z.string().optional() }),
    run: (input) => k.attempt(() => api(() => shop.listCollections(50, input.search))),
  });

  const promo = betaZodTool({
    name: "shopify_promo",
    description: "Propose a promotion: a percentage off that Shopify applies in the cart by itself (no code), with a banner on top of the shop. Both start and stop on time by themselves. On products, on collections or on the whole store. Nothing starts until the owner taps ✅; undo ends it early.",
    inputSchema: ShopifyPromoSchema,
    run: (input) =>
      k.attempt(async () => {
        requireOwner();
        const { dest, set, tz } = await connection();
        const scopes = [input.whole_store === true, (input.product_ids?.length ?? 0) > 0, (input.collection_ids?.length ?? 0) > 0].filter(Boolean).length;
        if (scopes !== 1) throw new Error("A promotion is on products, on collections or on the whole store: send exactly one of product_ids, collection_ids, whole_store.");
        const now = d.now();
        const at = (s: string, end: boolean) => (s.includes("T") ? zonedToIso(s.slice(0, 10), s.slice(11), tz) : zonedToIso(end ? addDays(s, 1) : s, "00:00", tz));
        const starts_at = input.starts ? new Date(Math.max(Date.parse(at(input.starts, false)), now.getTime())).toISOString() : now.toISOString();
        const ends_at = new Date(at(input.ends, true)).toISOString();
        if (Date.parse(ends_at) <= Date.parse(starts_at)) throw new Error(`The end (${input.ends}) must be after the start and in the future; today in the store is ${localDate(now, tz)}.`);
        const products: PromoTarget[] = [];
        for (const id of new Set((input.product_ids ?? []).map((x) => gid("Product", x)))) {
          const p = await api(() => shop.product(id));
          products.push({ id: p.id, title: p.title, handle: p.handle });
        }
        const collections: PromoTarget[] = [];
        for (const id of new Set((input.collection_ids ?? []).map((x) => gid("Collection", x)))) collections.push(await api(() => shop.collection(id)));
        const title = await api(() => freeTitle(shop, input.title.trim(), starts_at, tz));
        const r = await propose(input.summary_bg, input.summary_en, [promoChange({ title, percent: input.percent, products, collections, starts_at, ends_at, banner: input.banner?.trim() || null, tz })]);
        const link = input.banner && !set.banner_on ? bannerLink(String(dest.config.shop), d.shopifyClientId) : null;
        return link ? { ...r, next: `Reply with one short sentence: for the banner to show, they open this link once and press Save, the discount works without it: ${link} When they say it is done, call shopify_settings with banner_switched_on: true.` } : r;
      }),
  });

  const settings = betaZodTool({
    name: "shopify_settings",
    description: "What Claudia sends on her own about the store: the morning brief (yesterday's orders and revenue, what is to ship, what is running out) and its hour, a message for each new order, the low-stock limit, and season packages. Changes at once, without ✅. Call it with no fields to read the settings.",
    inputSchema: ShopifySettingsSchema,
    run: (input) =>
      k.attempt(async () => {
        requireOwner();
        const { dest, tz } = await connection();
        const patch: Record<string, unknown> = {};
        const put = (key: string, v: unknown) => v !== undefined && (patch[key] = v);
        put("brief", input.morning_brief);
        put("brief_hour", input.brief_hour);
        put("order_pings", input.order_messages);
        put("low_stock", input.low_stock);
        put("seasons", input.season_packages);
        put("banner_on", input.banner_switched_on);
        const config = { ...dest.config, ...patch };
        if (Object.keys(patch).length > 0) await d.store.updateDestination(dest.id, { config });
        const s = shopifySettings({ config });
        return { saved: Object.keys(patch).length > 0, morning_brief: s.brief, brief_hour: s.brief_hour, time_zone: tz, order_messages: s.order_pings, low_stock: s.low_stock, season_packages: s.seasons, banner_switched_on: s.banner_on };
      }),
  });

  const seasonIdeas = betaZodTool({
    name: "shopify_season_ideas",
    description: "The next seasons for this store's country (Valentine's, Mother's Day or 8 March, Easter, Halloween, Black Friday, Christmas) with dates, a suggested discount and banner, and the store's best sellers. Use it when the owner asks for a season's promotion or for ideas, then propose with shopify_promo.",
    inputSchema: z.object({}),
    run: () =>
      k.attempt(async () => {
        requireOwner();
        const { dest, set, tz } = await connection();
        const today = localDate(d.now(), tz);
        const best = await api(() => bestSellers(shop, d.now(), 6));
        return {
          today,
          seasons: upcomingSeasons(today, String(dest.config.country ?? "")).map((s) => ({ name: s.name[k.lang], date: s.date, starts: s.from, ends: s.to, percent: s.percent, banner: s.banner })),
          best_sellers: best.map(({ id, title }) => ({ id, title })),
          note: set.seasons ? "Claudia proposes each season's package by herself about three weeks before it." : "Season packages are switched off (shopify_settings turns them on).",
        };
      }),
  });

  return [listOrders, shipOrder, lowStock, setStock, listCollections, promo, settings, seasonIdeas];
}
