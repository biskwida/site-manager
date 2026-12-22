// src/shopify/webhooks.ts
// What Shopify tells us about connected stores (POST /api/shopify/webhooks): a new order (a short message to the owners), the
// app removed, and the three privacy requests every app must answer. The body is checked against Shopify's signature first.
// An order's customer details are never read out of the body, stored or logged.
import { createHmac, timingSafeEqual } from "node:crypto";
import type { Messenger } from "../bot/messenger";
import { encryptSecrets } from "../destinations/secrets";
import { validateShopDomain, type ShopInfo } from "../destinations/shopify-client";
import { baseLang, keep, tr } from "../domain/format";
import type { Lang, Venue } from "../domain/types";
import { reachableOwners } from "../social/comments-propose";
import type { Destination, Store } from "../store/types";
import { orderLink, shopifySettings } from "./settings";

const HOUR = 3_600_000;
/** More new orders than this in an hour: one "it is busy" line instead of a message each. */
export const PINGS_PER_HOUR = 10;
/** Waits before the second and the third try of a message that did not go out. */
const SEND_AGAIN_MS = [2_000, 8_000];
const MAX_BODY = 2_000_000;

export interface ShopifyWebhookDeps {
  store: Store;
  messenger: Messenger;
  clientSecret: string | null;
  secretKey: Buffer | null;
  now: () => Date;
  /** Runs after the answer: Shopify waits only a few seconds for it. */
  defer: (fn: () => Promise<void>) => void;
  allowed?: (venue: Venue) => boolean;
  /** Waits before a message is tried again; tests pass a fake. */
  sleep?: (ms: number) => Promise<void>;
}

function signed(raw: Buffer, given: string | null, secret: string): boolean {
  const want = createHmac("sha256", secret).update(raw).digest();
  const got = Buffer.from(given ?? "", "base64");
  return got.length === want.length && timingSafeEqual(got, want);
}

export async function handleShopifyWebhook(req: Request, d: ShopifyWebhookDeps): Promise<Response> {
  const raw = Buffer.from(await req.arrayBuffer());
  if (!d.clientSecret || raw.length > MAX_BODY || !signed(raw, req.headers.get("x-shopify-hmac-sha256"), d.clientSecret)) return new Response("unauthorized", { status: 401 });
  const ok = () => new Response(null, { status: 200 });
  const shop = validateShopDomain(req.headers.get("x-shopify-shop-domain") ?? "");
  if (!shop) return ok();
  const topic = req.headers.get("x-shopify-topic") ?? "";
  const stores = await d.store.findDestinationsByConfig("shopify", "shop", shop);
  if (topic === "orders/create") {
    let body: unknown = null;
    try {
      body = JSON.parse(raw.toString("utf8"));
    } catch {
      return ok();
    }
    const order = readOrder(body);
    if (order) for (const dest of stores) if (dest.status === "connected" && shopifySettings(dest).order_pings) d.defer(() => pingOrder(d, dest, shop, order).catch((e: unknown) => console.error(`[shopify] order message for venue ${dest.venue_id} failed: ${e instanceof Error ? e.name : "error"}`)));
  } else if (topic === "app/uninstalled") {
    const at = Date.parse(req.headers.get("x-shopify-triggered-at") ?? "");
    for (const dest of stores) {
      // A late notice about an earlier install must not break the connection made since.
      if (dest.status === "disconnected" || (Number.isFinite(at) && at < Date.parse(String(dest.config.connected_at ?? "")))) continue;
      if (d.secretKey) await d.store.upsertDestination({ venue_id: dest.venue_id, kind: "shopify", config: dest.config, secrets: encryptSecrets({}, d.secretKey), status: "disconnected" });
      else await d.store.updateDestination(dest.id, { status: "disconnected" });
    }
  } else if (topic === "shop/redact") {
    // Sent 48 hours after the app was removed; a store connected again since is left alone. A row in "error" is a store whose
    // tokens stopped working before (or without) the notice that the app was removed.
    const at = Date.parse(req.headers.get("x-shopify-triggered-at") ?? "");
    const old = (dest: Destination) => Date.parse(String(dest.config.connected_at ?? "")) < at - 47 * HOUR;
    for (const dest of stores) if (dest.status === "disconnected" || (dest.status === "error" && old(dest))) await d.store.deleteDestination(dest.id);
  }
  // customers/data_request and customers/redact: Claudia keeps nothing about a store's customers, so there is nothing to send or erase.
  return ok();
}

interface NewOrder { id: string; name: string; items: number; total: string; currency: string; test: boolean }
function readOrder(body: unknown): NewOrder | null {
  const o = (body ?? {}) as { id?: unknown; admin_graphql_api_id?: unknown; name?: unknown; total_price?: unknown; currency?: unknown; test?: unknown; line_items?: unknown };
  const id = /^gid:\/\/shopify\/Order\/(\d+)$/.exec(String(o.admin_graphql_api_id ?? ""))?.[1] ?? (typeof o.id === "number" ? String(o.id) : null);
  if (!id || typeof o.name !== "string") return null;
  const items = Array.isArray(o.line_items) ? o.line_items.reduce((n: number, i: { quantity?: unknown }) => n + (typeof i?.quantity === "number" ? i.quantity : 0), 0) : 0;
  return { id, name: o.name.slice(0, 40), items, total: Number(o.total_price ?? 0).toFixed(2), currency: String(o.currency ?? "").slice(0, 3), test: o.test === true };
}

export function orderText(o: NewOrder, link: string, lang: Lang): string {
  const items = lang === "bg" ? `${o.items} ${o.items === 1 ? "артикул" : "артикула"}` : `${o.items} ${o.items === 1 ? "item" : "items"}`;
  return `🛍️ ${tr(lang, "Нова поръчка", "New order")} ${keep(o.name)}${o.test ? tr(lang, " (тест)", " (test)") : ""}: ${items}, ${o.total} ${o.currency}\n${link}`;
}

async function pingOrder(d: ShopifyWebhookDeps, dest: Destination, shop: string, o: NewOrder): Promise<void> {
  const now = d.now();
  const at = now.toISOString();
  if (d.allowed && !d.allowed(await d.store.getVenue(dest.venue_id))) return;
  // Shopify may deliver the same order twice.
  if (!(await d.store.bumpRateLimit(`shopify-order:${dest.id}:${o.id}`, 72 * HOUR, 1, at))) return;
  let text = (lang: Lang) => orderText(o, orderLink(shop, o.id), lang);
  if (!(await d.store.bumpRateLimit(`shopify-pings:${dest.id}`, HOUR, PINGS_PER_HOUR, at))) {
    if (!(await d.store.bumpRateLimit(`shopify-busy:${dest.id}`, HOUR, 1, at))) return;
    text = (lang) => tr(lang, `🛍️ Поръчките идват бързо! Спирам съобщенията за всяка за около час. Всички са тук: https://${shop}/admin/orders`, `🛍️ Orders are coming in fast! I'll pause the message for each one for about an hour. They are all here: https://${shop}/admin/orders`);
  }
  // The order counts as told from here on, so a message that did not go out is tried again now, not by Shopify's next delivery.
  const sleep = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let left = (await reachableOwners(d.store, dest.venue_id, now)).reachable;
  for (const wait of [...SEND_AGAIN_MS, null]) {
    const failed: typeof left = [];
    for (const m of left) if ((await d.messenger.send(m.chat_ref, text(baseLang(m.lang)), { proactive: true }).catch(() => null)) === null) failed.push(m);
    left = failed;
    if (left.length === 0 || wait === null) break;
    await sleep(wait);
  }
  if (left.length > 0) console.error(`[shopify] order message for venue ${dest.venue_id} did not reach ${left.length} owner(s)`);
}

/** The first message after a store is connected: what Claudia can do there and what she will send by herself. */
export async function announceShopifyConnected(d: Pick<ShopifyWebhookDeps, "store" | "messenger" | "now">, venue: Venue, info: ShopInfo): Promise<void> {
  const text = (lang: Lang) =>
    tr(
      lang,
      `🛍️ Shopify магазинът ${keep(info.name)} е свързан.\n\nПратете ми снимка и цена и ще направя продукт. Или напишете: „-20% на свещите до неделя“, „Синята чаша е изчерпана“, „Поръчка 1042 е изпратена, номер 123“. Нищо не се променя без вашето ✅.\n\nЩе ви пиша за всяка нова поръчка и всяка сутрин в 8 с поръчките от вчера. Кажете ми, ако искате друг час или да спра.`,
      `🛍️ Your Shopify store ${keep(info.name)} is connected.\n\nSend me a photo and a price and I'll make a product. Or write: “20% off candles until Sunday”, “The blue mug is sold out”, “Order 1042 is shipped, tracking 123”. Nothing changes without your ✅.\n\nI'll write for each new order, and every morning at 8 with yesterday's orders. Tell me if you want another hour or none of it.`,
    );
  for (const m of (await reachableOwners(d.store, venue.id, d.now())).reachable) await d.messenger.send(m.chat_ref, text(baseLang(m.lang)), { proactive: true });
}
