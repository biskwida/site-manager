// src/shopify/settings.ts
// What Claudia does on her own for a connected Shopify store; kept in the destination's config and changed by chat (shopify_settings).
import type { Destination } from "../store/types";

export interface ShopifySettings {
  /** The morning brief, and its hour in the store's time zone. */
  brief: boolean;
  brief_hour: number;
  /** A message for each new order. */
  order_pings: boolean;
  /** At most this many left = "running low" in the brief. */
  low_stock: number;
  /** Season packages, proposed about three weeks before each season. */
  seasons: boolean;
  /** The owner has switched Claudia's banner on in the theme (she cannot see or do that herself). */
  banner_on: boolean;
}
export const SHOPIFY_DEFAULTS: ShopifySettings = { brief: true, brief_hour: 8, order_pings: true, low_stock: 3, seasons: true, banner_on: false };

/** Every connected store carries this config pair: the daily run finds the stores by it. */
export const DAILY_KEY = "daily";
export const DAILY_ON = "on";

export function shopifySettings(dest: Pick<Destination, "config">): ShopifySettings {
  const c = dest.config;
  const flag = (k: "brief" | "order_pings" | "seasons" | "banner_on") => (typeof c[k] === "boolean" ? (c[k] as boolean) : SHOPIFY_DEFAULTS[k]);
  const int = (k: "brief_hour" | "low_stock", max: number) => (Number.isInteger(c[k]) && (c[k] as number) >= 0 && (c[k] as number) <= max ? (c[k] as number) : SHOPIFY_DEFAULTS[k]);
  return { brief: flag("brief"), brief_hour: int("brief_hour", 23), order_pings: flag("order_pings"), low_stock: int("low_stock", 1000), seasons: flag("seasons"), banner_on: flag("banner_on") };
}

/** The store's own zone (set when it connected); a broken or missing one falls back to the venue's. */
export function shopTz(dest: Pick<Destination, "config">, fallback: string): string {
  const tz = dest.config.tz;
  if (typeof tz !== "string" || !tz) return fallback;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return tz;
  } catch {
    return fallback;
  }
}

/** The one-tap link that opens the theme editor with Claudia's banner switched on; the owner only presses Save. */
export function bannerLink(shop: string, clientId: string | null | undefined): string | null {
  return clientId ? `https://${shop}/admin/themes/current/editor?context=apps&template=index&activateAppId=${encodeURIComponent(clientId)}/claudia-banner` : null;
}

/** "gid://shopify/Order/12" → the order's page in the Shopify admin. */
export function orderLink(shop: string, orderId: string): string {
  return `https://${shop}/admin/orders/${orderId.split("/").pop()}`;
}
