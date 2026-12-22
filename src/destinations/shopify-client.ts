// src/destinations/shopify-client.ts
// Server-only: a typed client for the Shopify GraphQL Admin API (products, variants, pages) and the token endpoint.
// GraphQL only (new public apps may not use REST). The access token travels only in the X-Shopify-Access-Token
// header or the token endpoint's JSON body, never in a URL. Errors carry a code and a fixed or Shopify-supplied
// message (never a token), so they are safe to store in a sync row and to log.

/** Pinned Admin API version; Shopify retires a version about a year after its release. */
export const SHOPIFY_API_VERSION = "2026-10";
const TIMEOUT_MS = 20_000;
/** An access token this close to its end is refreshed before use. */
const REFRESH_MARGIN_MS = 5 * 60_000;

export class ShopifyApiError extends Error {
  private readonly retryOverride: boolean | undefined;
  constructor(public readonly status: number, public readonly code: string, message: string, o: { retry?: boolean } = {}) {
    super(message);
    this.name = "ShopifyApiError";
    this.retryOverride = o.retry;
  }
  /** Network failures, throttling and 5xx are worth another attempt later; a revoked token and other 4xx are not. */
  get retryable(): boolean {
    if (this.retryOverride !== undefined) return this.retryOverride;
    return this.status === 0 || this.status === 429 || this.status >= 500;
  }
}

export interface ShopifyCreds {
  clientId: string;
  clientSecret: string;
}

/** `<name>.myshopify.com`, lower case; null for anything else (so a request can never be aimed at another host). */
export function validateShopDomain(raw: string): string | null {
  const shop = raw.trim().toLowerCase();
  return /^[a-z0-9][a-z0-9-]{0,59}\.myshopify\.com$/.test(shop) ? shop : null;
}

/** What an owner types or pastes → `<name>.myshopify.com`: the name alone, that address, or the admin's address. null = none of these. */
export function shopFromInput(raw: string): string | null {
  const s = raw.trim().toLowerCase().replace(/^https?:\/\//, "");
  const admin = /^admin\.shopify\.com\/store\/([a-z0-9-]+)/.exec(s);
  const host = admin ? admin[1] : s.replace(/[/?#].*$/, "");
  return validateShopDomain(host.includes(".") ? host : `${host}.myshopify.com`);
}

/** "gid://shopify/Product/12" from "12" or from a gid of that type; null when it is neither. */
export type GidType = "Product" | "ProductVariant" | "Page" | "Collection" | "Order";
export function toGid(type: GidType, id: string | number): string | null {
  const s = String(id).trim();
  if (/^\d+$/.test(s)) return `gid://shopify/${type}/${s}`;
  return new RegExp(`^gid://shopify/${type}/\\d+$`).test(s) ? s : null;
}

/**
 * An owner's or model's words as a Shopify product search: every word must match, and nothing in them is read as search
 * syntax ("T-shirt: red" is not a field filter, "or" is not an operator). null when no word is left.
 */
export function productQuery(raw: string | undefined): string | null {
  const words = (raw ?? "").replace(/[^\p{L}\p{N}\p{M}]+/gu, " ").trim().split(" ").filter(Boolean).slice(0, 10);
  return words.length > 0 ? words.map((w) => `title:${w.toLowerCase()}*`).join(" ") : null;
}

export interface ShopInfo { name: string; domain: string; url: string; currency: string; /** IANA zone of the store ("Europe/Sofia"). */ tz: string; /** Two-letter country of the business. */ country: string }
export interface ShopifyVariant { id: string; title: string; price: string; compare_at_price: string | null }
export interface ShopifyProductSummary { id: string; title: string; handle: string; status: string; price_min: string; price_max: string; variants_count: number }
export interface ShopifyProduct { id: string; title: string; handle: string; status: string; description_html: string; url: string | null; updated_at: string; variants: ShopifyVariant[]; /** The product has more variants than one read returns (100); a price change must not claim to cover them all. */ more_variants: boolean }
export interface ShopifyPageSummary { id: string; title: string; handle: string; published: boolean }
export interface ShopifyPage extends ShopifyPageSummary { body: string; updated_at: string }
export interface ShopifyProductFields { title?: string; description_html?: string; status?: string }
export interface ShopifyVariantPrice { id: string; price?: string; compare_at_price?: string | null }
export interface ShopifyPageFields { title?: string; body?: string }
/** An order without anything about the customer: Claudia never asks Shopify for names, addresses, emails or phones. */
export interface ShopifyOrder {
  id: string; name: string; created_at: string; total: string; currency: string; items_count: number;
  payment: string; fulfillment: string; cancelled: boolean; test: boolean;
  items: { title: string; quantity: number; product_id: string | null }[];
}
export interface ShopifyFulfillmentOrder { id: string; status: string; location: string; items: { title: string; quantity: number }[] }
export interface ShopifyTracking { number?: string; company?: string; url?: string }
export interface ShopifyStockLevel { location_id: string; location: string; quantity: number }
export interface ShopifyStock { variant_id: string; title: string; product_id: string; product_title: string; item_id: string; tracked: boolean; policy: string; levels: ShopifyStockLevel[]; /** Kept in more places than one read returns (50). */ more_levels: boolean }
export interface ShopifyLowStock { variant_id: string; title: string; product_id: string; product_title: string; quantity: number }
export interface ShopifyCollection { id: string; title: string; handle: string; products_count: number }
export interface ShopifyDiscountInput { title: string; percent: number; starts_at: string; ends_at: string; product_ids: string[]; collection_ids: string[] }
export interface ShopifyMetafield { value: string; digest: string | null }

/** Open orders with something still to ship, as a Shopify order search. */
export const ORDERS_TO_SHIP = "status:open AND (fulfillment_status:unfulfilled OR fulfillment_status:partial)";

async function send(f: typeof fetch, url: string, init: RequestInit): Promise<{ res: Response; json: unknown }> {
  let res: Response;
  try {
    res = await f(url, { ...init, redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw new ShopifyApiError(0, "sm_shopify_unreachable", "Shopify did not answer.");
  }
  const text = await res.text().catch(() => "");
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { res, json };
}

function httpError(status: number): ShopifyApiError {
  if (status === 401) return new ShopifyApiError(status, "sm_shopify_revoked", "Shopify no longer accepts the connection.", { retry: false });
  if (status === 402) return new ShopifyApiError(status, "sm_shopify_frozen", "The Shopify store is frozen (unpaid).");
  if (status === 403) return new ShopifyApiError(status, "sm_shopify_scope", "The Shopify connection lacks a permission.");
  if (status === 404) return new ShopifyApiError(status, "sm_shopify_not_found", "Shopify does not know this store.");
  if (status === 423) return new ShopifyApiError(status, "sm_shopify_locked", "The Shopify store is locked.");
  if (status === 429) return new ShopifyApiError(status, "sm_shopify_rate", "Shopify asked to slow down.");
  return new ShopifyApiError(status, `http_${status}`, `Shopify answered HTTP ${status}.`);
}

export interface ShopifyTokens {
  access_token: string;
  /** ISO time the access token ends. */
  access_expires_at: string;
  refresh_token: string;
}

/**
 * Trades a refresh token for a new access token (expiring offline tokens: the access token lives about an hour, the
 * refresh token 90 days and is replaced on every use). The caller stores the reply encrypted and never logs it.
 */
export async function refreshShopifyToken(f: typeof fetch, creds: ShopifyCreds, shop: string, refreshToken: string, now: Date): Promise<ShopifyTokens> {
  const { res, json } = await send(f, `https://${shop}/admin/oauth/access_token`, {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({ client_id: creds.clientId, client_secret: creds.clientSecret, grant_type: "refresh_token", refresh_token: refreshToken }),
  });
  if (!res.ok) {
    if (res.status === 400 || res.status === 401) throw new ShopifyApiError(res.status, "sm_shopify_revoked", "Shopify no longer accepts the connection.", { retry: false });
    throw httpError(res.status);
  }
  const t = readTokens(json, now);
  return { ...t, refresh_token: t.refresh_token || refreshToken };
}

/** A token endpoint's reply; `refresh_token` is "" when Shopify sent none. */
function readTokens(json: unknown, now: Date): ShopifyTokens {
  const r = (json ?? {}) as { access_token?: unknown; expires_in?: unknown; refresh_token?: unknown };
  if (typeof r.access_token !== "string" || !r.access_token) throw new ShopifyApiError(200, "sm_shopify_invalid", "Shopify returned no token.");
  const seconds = typeof r.expires_in === "number" && r.expires_in > 0 ? r.expires_in : 3600;
  return {
    access_token: r.access_token,
    access_expires_at: new Date(now.getTime() + seconds * 1000).toISOString(),
    refresh_token: typeof r.refresh_token === "string" ? r.refresh_token : "",
  };
}

/**
 * Refreshes a store's tokens. Two runs can do it at the same moment and Shopify accepts only one: the refused one reads the
 * row again and goes on with the pair the other stored. `stored` = the pair came from there, so there is nothing to save.
 */
export async function renewShopifyTokens(f: typeof fetch, creds: ShopifyCreds, shop: string, secrets: Record<string, string>, now: Date, reread: () => Promise<Record<string, string> | null>): Promise<{ secrets: Record<string, string>; stored: boolean }> {
  try {
    return { secrets: { ...secrets, ...(await refreshShopifyToken(f, creds, shop, secrets.refresh_token, now)) }, stored: false };
  } catch (e) {
    if (!(e instanceof ShopifyApiError) || e.code !== "sm_shopify_revoked") throw e;
    const current = await reread();
    if (!current || current.refresh_token === secrets.refresh_token || tokenIsStale(current, now)) throw e;
    return { secrets: current, stored: true };
  }
}

/** The install's authorization code for the store's first token pair, with the permissions the owner granted. */
export async function exchangeShopifyCode(f: typeof fetch, creds: ShopifyCreds, shop: string, code: string, now: Date): Promise<ShopifyTokens & { scopes: string[] }> {
  const { res, json } = await send(f, `https://${shop}/admin/oauth/access_token`, {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({ client_id: creds.clientId, client_secret: creds.clientSecret, code, expiring: 1 }),
  });
  if (!res.ok) throw httpError(res.status);
  const t = readTokens(json, now);
  if (!t.refresh_token) throw new ShopifyApiError(res.status, "sm_shopify_invalid", "Shopify returned no refresh token.");
  const scope = (json as { scope?: unknown }).scope;
  return { ...t, scopes: typeof scope === "string" ? scope.split(",").map((s) => s.trim()).filter(Boolean) : [] };
}

/** True when the stored access token is missing, has no end time on record, or ends within the margin. */
export function tokenIsStale(secrets: Record<string, string>, now: Date): boolean {
  if (!secrets.access_token) return true;
  const end = Date.parse(secrets.access_expires_at ?? "");
  return Number.isNaN(end) || end - now.getTime() < REFRESH_MARGIN_MS;
}

interface UserError { field?: unknown; message?: unknown }
interface GqlReply { data?: Record<string, unknown> | null; errors?: { message?: unknown; extensions?: { code?: unknown } }[] }

export interface ShopifyClientOptions {
  shop: string;
  accessToken: string;
  fetch?: typeof fetch;
}

const PRODUCT_FIELDS = "id title handle status descriptionHtml onlineStoreUrl updatedAt variants(first: 100) { nodes { id title price compareAtPrice } pageInfo { hasNextPage } }";
const PAGE_FIELDS = "id title handle isPublished body updatedAt";

export class ShopifyClient {
  private readonly f: typeof fetch;
  constructor(private readonly o: ShopifyClientOptions) {
    if (!validateShopDomain(o.shop)) throw new ShopifyApiError(0, "sm_shopify_invalid", "Not a Shopify store address.", { retry: false });
    this.f = o.fetch ?? ((input, init) => fetch(input, init));
  }

  get shopDomain(): string {
    return this.o.shop;
  }

  /** One GraphQL call. Throws on HTTP errors, top-level GraphQL errors and (via `userErrors`) refused mutations. */
  private async gql<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
    const { res, json } = await send(this.f, `https://${this.o.shop}/admin/api/${SHOPIFY_API_VERSION}/graphql.json`, {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json", "x-shopify-access-token": this.o.accessToken },
      body: JSON.stringify({ query, variables }),
    });
    if (!res.ok) throw httpError(res.status);
    const reply = (json ?? {}) as GqlReply;
    if (Array.isArray(reply.errors) && reply.errors.length > 0) {
      const first = reply.errors[0];
      const code = String(first.extensions?.code ?? "");
      if (code === "THROTTLED") throw new ShopifyApiError(429, "sm_shopify_rate", "Shopify asked to slow down.");
      if (code === "ACCESS_DENIED") throw new ShopifyApiError(403, "sm_shopify_scope", "The Shopify connection lacks a permission.");
      throw new ShopifyApiError(400, "sm_shopify_invalid", typeof first.message === "string" ? first.message.slice(0, 200) : "Shopify rejected the request.");
    }
    if (!reply.data) throw new ShopifyApiError(res.status, "sm_shopify_invalid", "Shopify returned no data.");
    return reply.data as T;
  }

  private static check(userErrors: unknown): void {
    const errs = Array.isArray(userErrors) ? (userErrors as UserError[]) : [];
    if (errs.length > 0) throw new ShopifyApiError(422, "sm_shopify_invalid", String(errs[0].message ?? "Shopify rejected the change.").slice(0, 200));
  }

  async shop(): Promise<ShopInfo> {
    const d = await this.gql<{ shop: { name: string; myshopifyDomain: string; currencyCode: string; ianaTimezone: string; primaryDomain: { url: string } | null; billingAddress: { countryCodeV2: string | null } | null } }>(
      "query { shop { name myshopifyDomain currencyCode ianaTimezone primaryDomain { url } billingAddress { countryCodeV2 } } }",
    );
    return { name: d.shop.name, domain: d.shop.myshopifyDomain, url: d.shop.primaryDomain?.url ?? `https://${d.shop.myshopifyDomain}`, currency: d.shop.currencyCode, tz: d.shop.ianaTimezone || "UTC", country: d.shop.billingAddress?.countryCodeV2 ?? "" };
  }

  /** Up to `first` products by title, with the price range instead of every variant (keeps the query cheap). */
  async listProducts(first = 50, search?: string): Promise<{ products: ShopifyProductSummary[]; more: boolean }> {
    interface Node { id: string; title: string; handle: string; status: string; variantsCount: { count: number } | null; priceRangeV2: { minVariantPrice: { amount: string }; maxVariantPrice: { amount: string } } | null }
    const d = await this.gql<{ products: { nodes: Node[]; pageInfo: { hasNextPage: boolean } } }>(
      "query($first: Int!, $query: String) { products(first: $first, sortKey: TITLE, query: $query) { nodes { id title handle status variantsCount { count } priceRangeV2 { minVariantPrice { amount } maxVariantPrice { amount } } } pageInfo { hasNextPage } } }",
      { first, query: productQuery(search) },
    );
    return {
      products: d.products.nodes.map((n) => ({ id: n.id, title: n.title, handle: n.handle, status: n.status, price_min: n.priceRangeV2?.minVariantPrice.amount ?? "", price_max: n.priceRangeV2?.maxVariantPrice.amount ?? "", variants_count: n.variantsCount?.count ?? 0 })),
      more: d.products.pageInfo.hasNextPage,
    };
  }

  async product(id: string): Promise<ShopifyProduct> {
    interface Node { id: string; title: string; handle: string; status: string; descriptionHtml: string | null; onlineStoreUrl: string | null; updatedAt: string; variants: { nodes: { id: string; title: string; price: string; compareAtPrice: string | null }[]; pageInfo: { hasNextPage: boolean } } }
    const d = await this.gql<{ product: Node | null }>(`query($id: ID!) { product(id: $id) { ${PRODUCT_FIELDS} } }`, { id });
    if (!d.product) throw new ShopifyApiError(404, "sm_shopify_missing", "No such product.", { retry: false });
    const p = d.product;
    return { id: p.id, title: p.title, handle: p.handle, status: p.status, description_html: p.descriptionHtml ?? "", url: p.onlineStoreUrl, updated_at: p.updatedAt, variants: p.variants.nodes.map((v) => ({ id: v.id, title: v.title, price: v.price, compare_at_price: v.compareAtPrice })), more_variants: p.variants.pageInfo.hasNextPage };
  }

  async updateProduct(id: string, fields: ShopifyProductFields): Promise<void> {
    const product: Record<string, unknown> = { id };
    if (fields.title !== undefined) product.title = fields.title;
    if (fields.description_html !== undefined) product.descriptionHtml = fields.description_html;
    if (fields.status !== undefined) product.status = fields.status;
    const d = await this.gql<{ productUpdate: { userErrors: unknown } | null }>(
      "mutation($product: ProductUpdateInput!) { productUpdate(product: $product) { product { id } userErrors { field message } } }",
      { product },
    );
    ShopifyClient.check(d.productUpdate?.userErrors);
  }

  /** Creates a product (use status DRAFT so nothing shows in the shop yet). Returns its id and the id of its single default variant. */
  async createProduct(fields: { title: string; description_html?: string; status: string; category_id?: string; tags?: string[]; vendor?: string; images?: { url: string; alt: string }[] }): Promise<{ id: string; variant_id: string | null }> {
    const product: Record<string, unknown> = { title: fields.title, status: fields.status };
    if (fields.description_html !== undefined) product.descriptionHtml = fields.description_html;
    if (fields.category_id) product.category = fields.category_id;
    if (fields.tags?.length) product.tags = fields.tags;
    if (fields.vendor) product.vendor = fields.vendor;
    const media = (fields.images ?? []).map((i) => ({ originalSource: i.url, alt: i.alt, mediaContentType: "IMAGE" }));
    const d = await this.gql<{ productCreate: { product: { id: string; variants: { nodes: { id: string }[] } } | null; userErrors: unknown } | null }>(
      "mutation($product: ProductCreateInput!, $media: [CreateMediaInput!]) { productCreate(product: $product, media: $media) { product { id variants(first: 1) { nodes { id } } } userErrors { field message } } }",
      { product, media },
    );
    ShopifyClient.check(d.productCreate?.userErrors);
    const made = d.productCreate?.product;
    if (!made) throw new ShopifyApiError(422, "sm_shopify_invalid", "Shopify did not create the product.");
    return { id: made.id, variant_id: made.variants.nodes[0]?.id ?? null };
  }

  /** Deletes a product for good. True when it existed. */
  async deleteProduct(id: string): Promise<boolean> {
    const d = await this.gql<{ productDelete: { deletedProductId: string | null; userErrors: unknown } | null }>(
      "mutation($input: ProductDeleteInput!) { productDelete(input: $input) { deletedProductId userErrors { field message } } }",
      { input: { id } },
    );
    ShopifyClient.check(d.productDelete?.userErrors);
    return Boolean(d.productDelete?.deletedProductId);
  }

  async updateVariantPrices(productId: string, variants: ShopifyVariantPrice[]): Promise<void> {
    const input = variants.map((v) => {
      const row: Record<string, unknown> = { id: v.id };
      if (v.price !== undefined) row.price = v.price;
      if (v.compare_at_price !== undefined) row.compareAtPrice = v.compare_at_price;
      return row;
    });
    const d = await this.gql<{ productVariantsBulkUpdate: { userErrors: unknown } | null }>(
      "mutation($productId: ID!, $variants: [ProductVariantsBulkInput!]!) { productVariantsBulkUpdate(productId: $productId, variants: $variants) { productVariants { id } userErrors { field message } } }",
      { productId, variants: input },
    );
    ShopifyClient.check(d.productVariantsBulkUpdate?.userErrors);
  }

  async listPages(first = 50): Promise<ShopifyPageSummary[]> {
    const d = await this.gql<{ pages: { nodes: { id: string; title: string; handle: string; isPublished: boolean }[] } }>(
      "query($first: Int!) { pages(first: $first) { nodes { id title handle isPublished } } }",
      { first },
    );
    return d.pages.nodes.map((n) => ({ id: n.id, title: n.title, handle: n.handle, published: n.isPublished }));
  }

  async page(id: string): Promise<ShopifyPage> {
    const d = await this.gql<{ page: { id: string; title: string; handle: string; isPublished: boolean; body: string | null; updatedAt: string } | null }>(`query($id: ID!) { page(id: $id) { ${PAGE_FIELDS} } }`, { id });
    if (!d.page) throw new ShopifyApiError(404, "sm_shopify_missing", "No such page.", { retry: false });
    const p = d.page;
    return { id: p.id, title: p.title, handle: p.handle, published: p.isPublished, body: p.body ?? "", updated_at: p.updatedAt };
  }

  async updatePage(id: string, fields: ShopifyPageFields): Promise<void> {
    const page: Record<string, unknown> = {};
    if (fields.title !== undefined) page.title = fields.title;
    if (fields.body !== undefined) page.body = fields.body;
    const d = await this.gql<{ pageUpdate: { userErrors: unknown } | null }>(
      "mutation($id: ID!, $page: PageUpdateInput!) { pageUpdate(id: $id, page: $page) { page { id } userErrors { field message } } }",
      { id, page },
    );
    ShopifyClient.check(d.pageUpdate?.userErrors);
  }

  // --- Orders (level 1 protected data: no customer fields in any query) ---

  /** Orders matching a Shopify search, newest first (oldest first with `oldest`), up to `limit` in pages of 25 (Shopify refuses a query above 1,000 cost points). `more` = there were others. */
  async orders(query: string, limit: number, o: { oldest?: boolean } = {}): Promise<{ orders: ShopifyOrder[]; more: boolean }> {
    interface Node {
      id: string; name: string; createdAt: string; cancelledAt: string | null; test: boolean; displayFinancialStatus: string | null; displayFulfillmentStatus: string;
      currentSubtotalLineItemsQuantity: number; currentTotalPriceSet: { shopMoney: { amount: string; currencyCode: string } };
      lineItems: { nodes: { title: string; variantTitle: string | null; currentQuantity: number; product: { id: string } | null }[] };
    }
    const out: ShopifyOrder[] = [];
    let after: string | null = null;
    for (;;) {
      const d: { orders: { nodes: Node[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } } = await this.gql(
        "query($first: Int!, $after: String, $query: String, $reverse: Boolean) { orders(first: $first, after: $after, query: $query, sortKey: CREATED_AT, reverse: $reverse) { nodes { id name createdAt cancelledAt test displayFinancialStatus displayFulfillmentStatus currentSubtotalLineItemsQuantity currentTotalPriceSet { shopMoney { amount currencyCode } } lineItems(first: 10) { nodes { title variantTitle currentQuantity product { id } } } } pageInfo { hasNextPage endCursor } } }",
        { first: Math.min(25, limit - out.length), after, query, reverse: !o.oldest },
      );
      for (const n of d.orders.nodes) {
        out.push({
          id: n.id, name: n.name, created_at: n.createdAt, total: n.currentTotalPriceSet.shopMoney.amount, currency: n.currentTotalPriceSet.shopMoney.currencyCode, items_count: n.currentSubtotalLineItemsQuantity,
          payment: n.displayFinancialStatus ?? "", fulfillment: n.displayFulfillmentStatus, cancelled: n.cancelledAt !== null, test: n.test,
          items: n.lineItems.nodes.map((i) => ({ title: i.variantTitle ? `${i.title} (${i.variantTitle})` : i.title, quantity: i.currentQuantity, product_id: i.product?.id ?? null })),
        });
      }
      after = d.orders.pageInfo.endCursor;
      if (!d.orders.pageInfo.hasNextPage || !after || out.length >= limit) return { orders: out, more: d.orders.pageInfo.hasNextPage };
    }
  }

  /** What is still to be shipped of an order, per location. Orders on hold or already shipped have none in status OPEN or IN_PROGRESS. */
  async fulfillmentOrders(orderId: string): Promise<{ status: string; cancelled: boolean; open: ShopifyFulfillmentOrder[]; held: number }> {
    interface Node { id: string; status: string; assignedLocation: { name: string; location: { id: string } | null }; lineItems: { nodes: { remainingQuantity: number; lineItem: { title: string } }[] } }
    const d = await this.gql<{ order: { displayFulfillmentStatus: string; cancelledAt: string | null; fulfillmentOrders: { nodes: Node[] } } | null }>(
      "query($id: ID!) { order(id: $id) { displayFulfillmentStatus cancelledAt fulfillmentOrders(first: 10) { nodes { id status assignedLocation { name location { id } } lineItems(first: 30) { nodes { remainingQuantity lineItem { title } } } } } } }",
      { id: orderId },
    );
    if (!d.order) throw new ShopifyApiError(404, "sm_shopify_missing", "No such order.", { retry: false });
    const rows = d.order.fulfillmentOrders.nodes;
    const open = rows
      .filter((f) => f.status === "OPEN" || f.status === "IN_PROGRESS")
      .map((f) => ({ id: f.id, status: f.status, location: f.assignedLocation.location?.id ?? f.assignedLocation.name, items: f.lineItems.nodes.filter((i) => i.remainingQuantity > 0).map((i) => ({ title: i.lineItem.title, quantity: i.remainingQuantity })) }))
      .filter((f) => f.items.length > 0);
    return { status: d.order.displayFulfillmentStatus, cancelled: d.order.cancelledAt !== null, open, held: rows.filter((f) => f.status === "ON_HOLD" || f.status === "SCHEDULED").length };
  }

  /** Marks everything left of these fulfilment orders (one location) as shipped. Shopify emails the customer when `notify`. Cannot be undone from here. */
  async createFulfillment(fulfillmentOrderIds: string[], tracking: ShopifyTracking, notify: boolean): Promise<void> {
    const fulfillment = { lineItemsByFulfillmentOrder: fulfillmentOrderIds.map((id) => ({ fulfillmentOrderId: id })), notifyCustomer: notify, ...(Object.keys(tracking).length > 0 ? { trackingInfo: tracking } : {}) };
    const d = await this.gql<{ fulfillmentCreate: { userErrors: unknown } | null }>(
      "mutation($fulfillment: FulfillmentInput!) { fulfillmentCreate(fulfillment: $fulfillment) { fulfillment { id } userErrors { field message } } }",
      { fulfillment },
    );
    ShopifyClient.check(d.fulfillmentCreate?.userErrors);
  }

  // --- Stock ---

  /** Tracked variants of active products with at most `max` left, lowest first; `inStock` leaves out the ones already at zero. */
  async lowStock(max: number, first = 20, o: { inStock?: boolean } = {}): Promise<ShopifyLowStock[]> {
    interface Node { id: string; title: string; inventoryQuantity: number | null; inventoryItem: { tracked: boolean }; product: { id: string; title: string } }
    const d = await this.gql<{ productVariants: { nodes: Node[] } }>(
      "query($first: Int!, $query: String) { productVariants(first: $first, sortKey: INVENTORY_QUANTITY, query: $query) { nodes { id title inventoryQuantity inventoryItem { tracked } product { id title } } } }",
      { first: 100, query: `${o.inStock ? "inventory_quantity:>0 " : ""}inventory_quantity:<=${Math.floor(max)} managed:true product_status:ACTIVE` },
    );
    return d.productVariants.nodes
      .filter((n) => n.inventoryItem.tracked && n.inventoryQuantity !== null && n.inventoryQuantity <= max && (!o.inStock || n.inventoryQuantity > 0))
      .slice(0, first)
      .map((n) => ({ variant_id: n.id, title: n.title, product_id: n.product.id, product_title: n.product.title, quantity: n.inventoryQuantity! }));
  }

  /** Stock per location of these variants (asked five at a time, which keeps each query cheap). A variant that is gone is left out. */
  async stock(variantIds: string[]): Promise<ShopifyStock[]> {
    interface Node { id: string; title: string; inventoryPolicy: string; product: { id: string; title: string }; inventoryItem: { id: string; tracked: boolean; inventoryLevels: { nodes: { location: { id: string; name: string }; quantities: { name: string; quantity: number }[] }[]; pageInfo: { hasNextPage: boolean } } } }
    const out: ShopifyStock[] = [];
    for (let i = 0; i < variantIds.length; i += 5) {
      const d = await this.gql<{ nodes: (Node | null)[] }>(
        'query($ids: [ID!]!) { nodes(ids: $ids) { ... on ProductVariant { id title inventoryPolicy product { id title } inventoryItem { id tracked inventoryLevels(first: 50) { nodes { location { id name } quantities(names: ["available"]) { name quantity } } pageInfo { hasNextPage } } } } } }',
        { ids: variantIds.slice(i, i + 5) },
      );
      for (const n of d.nodes) {
        if (!n?.inventoryItem) continue;
        out.push({ variant_id: n.id, title: n.title, product_id: n.product.id, product_title: n.product.title, item_id: n.inventoryItem.id, tracked: n.inventoryItem.tracked, policy: n.inventoryPolicy, levels: n.inventoryItem.inventoryLevels.nodes.map((l) => ({ location_id: l.location.id, location: l.location.name, quantity: l.quantities[0]?.quantity ?? 0 })), more_levels: n.inventoryItem.inventoryLevels.pageInfo.hasNextPage });
      }
    }
    return out;
  }

  /** Whether stock is counted, and whether the variant still sells at zero (CONTINUE) or stops (DENY). */
  async updateVariantStockRules(productId: string, variants: { id: string; tracked?: boolean; policy?: string }[]): Promise<void> {
    const d = await this.gql<{ productVariantsBulkUpdate: { userErrors: unknown } | null }>(
      "mutation($productId: ID!, $variants: [ProductVariantsBulkInput!]!) { productVariantsBulkUpdate(productId: $productId, variants: $variants) { productVariants { id } userErrors { field message } } }",
      { productId, variants: variants.map((v) => ({ id: v.id, ...(v.policy !== undefined ? { inventoryPolicy: v.policy } : {}), ...(v.tracked !== undefined ? { inventoryItem: { tracked: v.tracked } } : {}) })) },
    );
    ShopifyClient.check(d.productVariantsBulkUpdate?.userErrors);
  }

  /** Sets available quantities; each is written only if it is still `from` (a sale in between makes Shopify refuse, and the push reads again). */
  async setQuantities(rows: { item_id: string; location_id: string; from: number; to: number }[], key: string): Promise<void> {
    const input = { name: "available", reason: "correction", quantities: rows.map((r) => ({ inventoryItemId: r.item_id, locationId: r.location_id, quantity: r.to, changeFromQuantity: r.from })) };
    const d = await this.gql<{ inventorySetQuantities: { userErrors: { code?: string | null; message?: string }[] } | null }>(
      "mutation($input: InventorySetQuantitiesInput!, $key: String!) { inventorySetQuantities(input: $input) @idempotent(key: $key) { userErrors { code field message } } }",
      { input, key },
    );
    const errs = d.inventorySetQuantities?.userErrors ?? [];
    if (errs.some((e) => e.code === "CHANGE_FROM_QUANTITY_STALE")) throw new ShopifyApiError(409, "sm_shopify_busy", "The stock changed at the same moment.", { retry: true });
    ShopifyClient.check(errs);
  }

  // --- Collections, categories, sales channels ---

  async listCollections(first = 50, search?: string): Promise<{ collections: ShopifyCollection[]; more: boolean }> {
    const d = await this.gql<{ collections: { nodes: { id: string; title: string; handle: string; productsCount: { count: number } | null }[]; pageInfo: { hasNextPage: boolean } } }>(
      "query($first: Int!, $query: String) { collections(first: $first, sortKey: TITLE, query: $query) { nodes { id title handle productsCount { count } } pageInfo { hasNextPage } } }",
      { first, query: productQuery(search) },
    );
    return { collections: d.collections.nodes.map((n) => ({ id: n.id, title: n.title, handle: n.handle, products_count: n.productsCount?.count ?? 0 })), more: d.collections.pageInfo.hasNextPage };
  }

  async collection(id: string): Promise<{ id: string; title: string; handle: string }> {
    const d = await this.gql<{ collection: { id: string; title: string; handle: string } | null }>("query($id: ID!) { collection(id: $id) { id title handle } }", { id });
    if (!d.collection) throw new ShopifyApiError(404, "sm_shopify_missing", "No such collection.", { retry: false });
    return d.collection;
  }

  /** The best match in Shopify's own product categories for a few English words ("scented candles"); null when nothing matches. */
  async findCategory(words: string): Promise<{ id: string; name: string } | null> {
    const d = await this.gql<{ taxonomy: { categories: { nodes: { id: string; fullName: string; isArchived: boolean }[] } } | null }>(
      "query($search: String) { taxonomy { categories(first: 5, search: $search) { nodes { id fullName isArchived } } } }",
      { search: words },
    );
    const hit = d.taxonomy?.categories.nodes.find((c) => !c.isArchived);
    return hit ? { id: hit.id, name: hit.fullName } : null;
  }

  /** The Online Store's publication id; null when the store has none. `title` is what Shopify calls the channel's catalog. */
  async onlineStorePublication(): Promise<string | null> {
    const d = await this.gql<{ publications: { nodes: { id: string; catalog: { title: string } | null; channels: { nodes: { handle: string; name: string }[] } | null }[] } }>(
      "query { publications(first: 25, catalogType: APP) { nodes { id catalog { title } channels(first: 3) { nodes { handle name } } } } }",
    );
    const online = (p: { catalog: { title: string } | null; channels: { nodes: { handle: string; name: string }[] } | null }) =>
      /online store/i.test(p.catalog?.title ?? "") || (p.channels?.nodes ?? []).some((c) => /^online[-_ ]store$/i.test(c.handle) || /^online store$/i.test(c.name));
    return d.publications.nodes.find(online)?.id ?? null;
  }

  async publish(id: string, publicationId: string): Promise<void> {
    const d = await this.gql<{ publishablePublish: { userErrors: unknown } | null }>(
      "mutation($id: ID!, $input: [PublicationInput!]!) { publishablePublish(id: $id, input: $input) { userErrors { field message } } }",
      { id, input: [{ publicationId }] },
    );
    ShopifyClient.check(d.publishablePublish?.userErrors);
  }

  // --- Promotions ---

  /** An automatic percentage discount with a start and an end: Shopify itself switches it on and off. Returns its id. */
  async createDiscount(i: ShopifyDiscountInput): Promise<string> {
    const items = i.collection_ids.length > 0 ? { collections: { add: i.collection_ids } } : i.product_ids.length > 0 ? { products: { productsToAdd: i.product_ids } } : { all: true };
    const input = { title: i.title, startsAt: i.starts_at, endsAt: i.ends_at, context: { all: "ALL" }, customerGets: { value: { percentage: i.percent / 100 }, items }, combinesWith: { shippingDiscounts: true } };
    const d = await this.gql<{ discountAutomaticBasicCreate: { automaticDiscountNode: { id: string } | null; userErrors: unknown } | null }>(
      "mutation($input: DiscountAutomaticBasicInput!) { discountAutomaticBasicCreate(automaticBasicDiscount: $input) { automaticDiscountNode { id } userErrors { field message } } }",
      { input },
    );
    ShopifyClient.check(d.discountAutomaticBasicCreate?.userErrors);
    const id = d.discountAutomaticBasicCreate?.automaticDiscountNode?.id;
    if (!id) throw new ShopifyApiError(422, "sm_shopify_invalid", "Shopify did not create the discount.");
    return id;
  }

  /** An automatic discount with exactly this title and start, if one exists (a create whose answer was lost). Shopify keeps whole seconds. */
  async findDiscount(title: string, startsAt: string): Promise<string | null> {
    const d = await this.gql<{ discountNodes: { nodes: { id: string; discount: { title?: string; startsAt?: string } }[] } }>(
      "query($query: String) { discountNodes(first: 20, query: $query) { nodes { id discount { ... on DiscountAutomaticBasic { title startsAt } } } } }",
      { query: productQuery(title) },
    );
    return d.discountNodes.nodes.find((n) => n.discount.title === title && Math.floor(Date.parse(n.discount.startsAt ?? "") / 1000) === Math.floor(Date.parse(startsAt) / 1000))?.id ?? null;
  }

  /** Is there an automatic discount of any kind, running or over, with this title? */
  async discountTitleTaken(title: string): Promise<boolean> {
    const d = await this.gql<{ discountNodes: { nodes: { discount: { title?: string } }[] } }>(
      "query($query: String) { discountNodes(first: 50, query: $query) { nodes { discount { ... on DiscountAutomaticBasic { title } ... on DiscountAutomaticBxgy { title } ... on DiscountAutomaticFreeShipping { title } ... on DiscountAutomaticApp { title } } } } }",
      { query: productQuery(title) },
    );
    return d.discountNodes.nodes.some((n) => n.discount.title?.toLowerCase() === title.toLowerCase());
  }

  /** ACTIVE, SCHEDULED or EXPIRED; null when the discount no longer exists. */
  async discountStatus(id: string): Promise<string | null> {
    const d = await this.gql<{ discountNode: { discount: { status?: string } } | null }>("query($id: ID!) { discountNode(id: $id) { discount { ... on DiscountAutomaticBasic { status } } } }", { id });
    return d.discountNode?.discount.status ?? null;
  }

  /** Ends a running automatic discount now. */
  async endDiscount(id: string): Promise<void> {
    const d = await this.gql<{ discountAutomaticDeactivate: { userErrors: unknown } | null }>("mutation($id: ID!) { discountAutomaticDeactivate(id: $id) { userErrors { field message } } }", { id });
    ShopifyClient.check(d.discountAutomaticDeactivate?.userErrors);
  }

  async deleteDiscount(id: string): Promise<void> {
    const d = await this.gql<{ discountAutomaticDelete: { userErrors: unknown } | null }>("mutation($id: ID!) { discountAutomaticDelete(id: $id) { deletedAutomaticDiscountId userErrors { field message } } }", { id });
    ShopifyClient.check(d.discountAutomaticDelete?.userErrors);
  }

  /** A value only Claudia's app can write and Claudia's theme block can read (`app.metafields.<namespace>.<key>`). */
  async appMetafield(namespace: string, key: string): Promise<{ owner_id: string; field: ShopifyMetafield | null }> {
    const d = await this.gql<{ currentAppInstallation: { id: string; metafield: { value: string; compareDigest: string } | null } }>(
      "query($namespace: String!, $key: String!) { currentAppInstallation { id metafield(namespace: $namespace, key: $key) { value compareDigest } } }",
      { namespace, key },
    );
    const m = d.currentAppInstallation.metafield;
    return { owner_id: d.currentAppInstallation.id, field: m ? { value: m.value, digest: m.compareDigest } : null };
  }

  /** Writes the value only if it is still the one read (`digest`; null = there was none). */
  async setAppMetafield(ownerId: string, namespace: string, key: string, value: unknown, digest: string | null): Promise<void> {
    const d = await this.gql<{ metafieldsSet: { userErrors: { code?: string | null }[] } | null }>(
      "mutation($metafields: [MetafieldsSetInput!]!) { metafieldsSet(metafields: $metafields) { userErrors { code field message } } }",
      { metafields: [{ ownerId, namespace, key, type: "json", value: JSON.stringify(value), compareDigest: digest }] },
    );
    const errs = d.metafieldsSet?.userErrors ?? [];
    if (errs.some((e) => e.code === "STALE_OBJECT")) throw new ShopifyApiError(409, "sm_shopify_busy", "The banner changed at the same moment.", { retry: true });
    ShopifyClient.check(errs);
  }
}
