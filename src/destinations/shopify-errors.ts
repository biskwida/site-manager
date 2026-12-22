// src/destinations/shopify-errors.ts
// Pure (safe in client components): owner-facing text for a stored Shopify sync error ("<code>: <message>").
import { parseSyncError } from "./wp-errors";

const KNOWN: Record<string, { bg: string; en: string }> = {
  sm_shopify_revoked: { bg: "връзката с Shopify вече не е валидна; натиснете „Свържи отново“ в таблото на Claudia", en: "the Shopify connection is no longer valid; press Reconnect in your Claudia dashboard" },
  sm_shopify_scope: { bg: "Claudia няма нужното разрешение в Shopify; свържете магазина отново от таблото на Claudia и одобрете разрешенията", en: "Claudia lacks a permission in Shopify; reconnect the store from your Claudia dashboard and approve the permissions" },
  sm_shopify_conflict: { bg: "някой е променил същото в Shopify междувременно; нищо не е презаписано, поискайте промяната отново", en: "someone changed the same thing in Shopify in the meantime; nothing was overwritten, ask for the change again" },
  sm_shopify_published: { bg: "продуктът вече не е чернова и не е изтрит; изтрийте го от Shopify, ако желаете", en: "the product is no longer a draft, so it was not deleted; delete it in Shopify if you wish" },
  sm_shopify_missing: { bg: "това вече не съществува в Shopify", en: "it no longer exists in Shopify" },
  sm_shopify_cancelled: { bg: "поръчката е отказана, не е отбелязана като изпратена", en: "the order was cancelled, so it was not marked as shipped" },
  sm_shopify_held: { bg: "поръчката е задържана в Shopify; освободете я там и опитайте пак", en: "the order is on hold in Shopify; release it there and try again" },
  sm_shopify_over: { bg: "краят на промоцията вече е минал, нищо не е пуснато", en: "the promotion's end has already passed, nothing was started" },
  sm_shopify_frozen: { bg: "магазинът в Shopify е замразен", en: "the Shopify store is frozen" },
  sm_shopify_locked: { bg: "магазинът в Shopify е заключен", en: "the Shopify store is locked" },
};

/** Text for the owner: the known codes in their language, anything else as Shopify's (or our) message. */
export function shopifyErrorText(stored: string | null | undefined, lang: "bg" | "en"): string {
  if (!stored) return "";
  const { code, message } = parseSyncError(stored);
  const known = code ? KNOWN[code] : undefined;
  return known ? known[lang] : message;
}
