// test/fake-shopify.ts
// In-memory stand-in for the parts of Shopify the Shopify destination uses, served through `fetch`:
// - POST https://<shop>/admin/api/<version>/graphql.json: shop, products, product, productUpdate,
//   productVariantsBulkUpdate, pages, page, pageUpdate (the operation is recognised by its root field),
// - POST https://<shop>/admin/oauth/access_token (grant_type refresh_token): a new access token and a new refresh
//   token; the old refresh token is spent
//   and an authorization code (issueCode) for the first pair
// - in the same way: orders and their fulfilment orders, stock per location, collections, categories, publications, automatic
//   discounts and the app's own metafield (one per namespace.key)
// An unknown or expired access token answers 401. Seed with addProduct/addPage; `failNext` queues one failure.
import { randomBytes } from "node:crypto";
import { appendFileSync } from "node:fs";
import { SHOPIFY_API_VERSION, ShopifyClient } from "@/src/destinations/shopify-client";

export interface FakeVariant { id: string; title: string; price: string; compareAtPrice: string | null; tracked: boolean; policy: string; stock: { location: string; quantity: number }[] }
export interface FakeProduct { id: string; title: string; handle: string; status: string; descriptionHtml: string; updatedAt: string; variants: FakeVariant[]; images?: string[]; category?: string; tags?: string[]; publishedTo?: string[] }
export interface FakePage { id: string; title: string; handle: string; isPublished: boolean; body: string; updatedAt: string }
export interface FakeOrder { id: string; name: string; createdAt: string; cancelledAt: string | null; test: boolean; total: string; items: { title: string; quantity: number; productId: string | null }[]; fulfillmentOrders: { id: string; status: string; location: string; remaining: number }[] }
export interface FakeDiscount { id: string; title: string; startsAt: string; endsAt: string; input: Record<string, unknown> }
export interface FakeShopifyCall { path: string; root: string; variables: Record<string, unknown> }
export type FakeShopifyFailure = ({ status: number } | { graphql: string } | { userError: string }) & { /** Only a call of this root field fails; others pass and the failure waits. */ root?: string };

type Json = Record<string, unknown>;
const tok = (p: string) => `${p}${randomBytes(12).toString("hex")}`;
/** Shopify keeps a discount's times in whole seconds. */
const whole = (v: unknown) => new Date(Math.floor(Date.parse(String(v)) / 1000) * 1000).toISOString();
const PUBLICATION = "gid://shopify/Publication/1";

export class FakeShopify {
  readonly shop = "smoke-shop.myshopify.com";
  readonly clientId = "client-id";
  readonly clientSecret = "client-secret";
  name = "Smoke Shop";
  currency = "EUR";
  products: FakeProduct[] = [];
  tz = "Europe/Sofia";
  country = "BG";
  pages: FakePage[] = [];
  orders: FakeOrder[] = [];
  collections: { id: string; title: string; handle: string }[] = [];
  discounts: FakeDiscount[] = [];
  fulfillments: Json[] = [];
  /** "namespace.key" → value and digest. */
  metafields = new Map<string, { value: string; digest: string }>();
  codes = new Set<string>();
  scope = "write_products,write_content,read_orders,write_inventory,read_locations,write_merchant_managed_fulfillment_orders,write_publications,write_discounts";
  calls: FakeShopifyCall[] = [];
  accessTokens = new Set<string>();
  refreshTokens = new Set<string>();
  private failures: FakeShopifyFailure[] = [];
  private nextId = 100;
  private clock = Date.parse("2026-11-01T10:00:00.000Z");

  constructor() {
    this.addProduct({ title: "Linen shirt", descriptionHtml: "<p>Soft washed linen.</p>", variants: [{ title: "S", price: "49.00" }, { title: "M", price: "49.00" }] });
    this.addProduct({ title: "Blue mug", descriptionHtml: "<p>Hand-thrown stoneware.</p>", variants: [{ title: "Default Title", price: "18.00" }] });
    this.addPage({ title: "About", body: "<p>We sew every shirt in Plovdiv.</p><p>Delivery takes 3 days.</p>" });
  }

  private stamp(): string {
    this.clock += 1000;
    return new Date(this.clock).toISOString();
  }

  addProduct(p: { title: string; descriptionHtml?: string; status?: string; variants: { title: string; price: string; compareAtPrice?: string | null; tracked?: boolean; stock?: { location: string; quantity: number }[] }[] }): FakeProduct {
    const id = `gid://shopify/Product/${this.nextId++}`;
    const row: FakeProduct = { id, title: p.title, handle: p.title.toLowerCase().replace(/\s+/g, "-"), status: p.status ?? "ACTIVE", descriptionHtml: p.descriptionHtml ?? "", updatedAt: this.stamp(), variants: p.variants.map((v) => ({ id: `gid://shopify/ProductVariant/${this.nextId++}`, title: v.title, price: v.price, compareAtPrice: v.compareAtPrice ?? null, tracked: v.tracked ?? false, policy: "DENY", stock: v.stock ?? [{ location: "Shop", quantity: 0 }] })) };
    this.products.push(row);
    return row;
  }

  addPage(p: { title: string; body: string }): FakePage {
    const row: FakePage = { id: `gid://shopify/Page/${this.nextId++}`, title: p.title, handle: p.title.toLowerCase(), isPublished: true, body: p.body, updatedAt: this.stamp() };
    this.pages.push(row);
    return row;
  }

  addOrder(o: { name: string; createdAt: string; total?: string; items?: FakeOrder["items"]; cancelledAt?: string | null; test?: boolean; locations?: string[]; status?: string }): FakeOrder {
    const items = o.items ?? [{ title: "Blue mug", quantity: 1, productId: this.products[1]?.id ?? null }];
    const row: FakeOrder = { id: `gid://shopify/Order/${this.nextId++}`, name: o.name, createdAt: o.createdAt, cancelledAt: o.cancelledAt ?? null, test: o.test ?? false, total: o.total ?? "18.00", items, fulfillmentOrders: (o.locations ?? ["Shop"]).map((location) => ({ id: `gid://shopify/FulfillmentOrder/${this.nextId++}`, status: o.status ?? "OPEN", location, remaining: 1 })) };
    this.orders.push(row);
    return row;
  }

  addCollection(title: string): { id: string; title: string; handle: string } {
    const row = { id: `gid://shopify/Collection/${this.nextId++}`, title, handle: title.toLowerCase().replace(/\s+/g, "-") };
    this.collections.push(row);
    return row;
  }

  issueCode(): string {
    const c = tok("code");
    this.codes.add(c);
    return c;
  }

  /** The next GraphQL call fails this way (HTTP status, a top-level GraphQL error code, or a userError). */
  failNext(f: FakeShopifyFailure): void {
    this.failures.push(f);
  }

  issueTokens(): { access_token: string; refresh_token: string } {
    const access_token = tok("shpat_");
    const refresh_token = tok("shprt_");
    this.accessTokens.add(access_token);
    this.refreshTokens.add(refresh_token);
    return { access_token, refresh_token };
  }

  /** A client holding a fresh access token. */
  connected(): ShopifyClient {
    return new ShopifyClient({ shop: this.shop, accessToken: this.issueTokens().access_token, fetch: this.fetch });
  }

  writes(): FakeShopifyCall[] {
    return this.calls.filter((c) => /(Update|Create|Delete|Deactivate|Set|SetQuantities|Publish)$/.test(c.root));
  }

  fetch: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.hostname !== this.shop) return new Response("not found", { status: 404 });
    const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as Json;
    if (url.pathname === "/admin/oauth/access_token") return this.token(body);
    if (url.pathname !== `/admin/api/${SHOPIFY_API_VERSION}/graphql.json`) return new Response("not found", { status: 404 });
    const headers = new Headers(init?.headers);
    if (!this.accessTokens.has(headers.get("x-shopify-access-token") ?? "")) return Response.json({ errors: "[API] Invalid API key or access token" }, { status: 401 });
    const query = String(body.query ?? "");
    const variables = (body.variables ?? {}) as Json;
    // Every query with its variables, one JSON per line, to check against Shopify's published schema (docs/SHOPIFY.md).
    if (process.env.SHOPIFY_QUERY_LOG) appendFileSync(process.env.SHOPIFY_QUERY_LOG, `${JSON.stringify({ query, variables })}\n`);
    const root = /\{\s*(\w+)/.exec(query)?.[1] ?? "unknown"; // the operation's first field
    this.calls.push({ path: url.pathname, root, variables });
    const failure = this.failures[0] && (this.failures[0].root === undefined || this.failures[0].root === root) ? this.failures.shift() : undefined;
    if (failure && "status" in failure) return new Response("", { status: failure.status });
    if (failure && "graphql" in failure) return Response.json({ errors: [{ message: failure.graphql, extensions: { code: failure.graphql } }] });
    const userErrors = failure && "userError" in failure ? [{ field: ["input"], message: failure.userError }] : [];
    return Response.json({ data: this.resolve(root, variables, userErrors) });
  };

  private token(body: Json): Response {
    if (body.client_id !== this.clientId || body.client_secret !== this.clientSecret) return Response.json({ error: "invalid_client" }, { status: 401 });
    if (typeof body.code === "string") {
      if (!this.codes.delete(body.code) || Number(body.expiring) !== 1) return Response.json({ error: "invalid_request" }, { status: 400 });
      return Response.json({ ...this.issueTokens(), expires_in: 3600, refresh_token_expires_in: 7776000, scope: this.scope });
    }
    if (body.grant_type !== "refresh_token" || !this.refreshTokens.has(String(body.refresh_token))) return Response.json({ error: "invalid_request" }, { status: 400 });
    this.refreshTokens.delete(String(body.refresh_token));
    return Response.json({ ...this.issueTokens(), expires_in: 3600, refresh_token_expires_in: 7776000, scope: this.scope });
  }

  private resolve(root: string, v: Json, userErrors: Json[]): Json {
    const failed = userErrors.length > 0;
    switch (root) {
      case "shop":
        return { shop: { name: this.name, myshopifyDomain: this.shop, currencyCode: this.currency, ianaTimezone: this.tz, billingAddress: { countryCodeV2: this.country }, primaryDomain: { url: "https://smoke-shop.example" } } };
      case "products": {
        const words = typeof v.query === "string" ? [...v.query.matchAll(/title:(\S+?)\*(?=\s|$)/g)].map((m) => m[1]) : [];
        const all = this.products.filter((p) => words.every((w) => p.title.toLowerCase().split(/[^\p{L}\p{N}\p{M}]+/u).some((t) => t.startsWith(w)))).sort((a, b) => a.title.localeCompare(b.title));
        const first = Number(v.first ?? 50);
        return {
          products: {
            nodes: all.slice(0, first).map((p) => {
              const prices = p.variants.map((x) => Number(x.price));
              return { id: p.id, title: p.title, handle: p.handle, status: p.status, variantsCount: { count: p.variants.length }, priceRangeV2: { minVariantPrice: { amount: Math.min(...prices).toFixed(2) }, maxVariantPrice: { amount: Math.max(...prices).toFixed(2) } } };
            }),
            pageInfo: { hasNextPage: all.length > first },
          },
        };
      }
      case "product": {
        const p = this.products.find((x) => x.id === v.id);
        return { product: p ? { ...p, onlineStoreUrl: `https://smoke-shop.example/products/${p.handle}`, variants: { nodes: p.variants.slice(0, 100), pageInfo: { hasNextPage: p.variants.length > 100 } } } : null };
      }
      case "productUpdate": {
        const input = (v.product ?? {}) as Json;
        const p = this.products.find((x) => x.id === input.id);
        if (!p) return { productUpdate: { product: null, userErrors: [{ field: ["id"], message: "Product does not exist" }] } };
        if (!failed) {
          if (typeof input.title === "string") p.title = input.title;
          if (typeof input.descriptionHtml === "string") p.descriptionHtml = input.descriptionHtml;
          if (typeof input.status === "string") p.status = input.status;
          p.updatedAt = this.stamp();
        }
        return { productUpdate: { product: failed ? null : { id: p.id }, userErrors } };
      }
      case "productCreate": {
        const input = (v.product ?? {}) as Json;
        if (failed || typeof input.title !== "string" || !input.title) return { productCreate: { product: null, userErrors: failed ? userErrors : [{ field: ["title"], message: "Title can't be blank" }] } };
        const p = this.addProduct({ title: input.title, descriptionHtml: typeof input.descriptionHtml === "string" ? input.descriptionHtml : "", status: typeof input.status === "string" ? input.status : "ACTIVE", variants: [{ title: "Default Title", price: "0.00" }] });
        p.images = (Array.isArray(v.media) ? (v.media as Json[]) : []).map((m) => String(m.originalSource));
        if (typeof input.category === "string") p.category = input.category;
        if (Array.isArray(input.tags)) p.tags = input.tags as string[];
        return { productCreate: { product: { id: p.id, variants: { nodes: p.variants.map((x) => ({ id: x.id })) } }, userErrors: [] } };
      }
      case "productDelete": {
        const id = ((v.input ?? {}) as Json).id;
        const i = this.products.findIndex((x) => x.id === id);
        if (i < 0) return { productDelete: { deletedProductId: null, userErrors: [{ field: ["id"], message: "Product does not exist" }] } };
        if (!failed) this.products.splice(i, 1);
        return { productDelete: { deletedProductId: failed ? null : id, userErrors } };
      }
      case "productVariantsBulkUpdate": {
        const p = this.products.find((x) => x.id === v.productId);
        if (!p) return { productVariantsBulkUpdate: { productVariants: null, userErrors: [{ field: ["productId"], message: "Product does not exist" }] } };
        const rows = (Array.isArray(v.variants) ? v.variants : []) as Json[];
        if (!failed) {
          for (const r of rows) {
            const variant = p.variants.find((x) => x.id === r.id);
            if (!variant) return { productVariantsBulkUpdate: { productVariants: null, userErrors: [{ field: ["variants"], message: "Variant does not exist" }] } };
            if (typeof r.price === "string") variant.price = Number(r.price).toFixed(2);
            if ("compareAtPrice" in r) variant.compareAtPrice = r.compareAtPrice === null ? null : Number(r.compareAtPrice).toFixed(2);
            if (typeof r.inventoryPolicy === "string") variant.policy = r.inventoryPolicy;
            const item = r.inventoryItem as { tracked?: boolean } | undefined;
            if (typeof item?.tracked === "boolean") variant.tracked = item.tracked;
          }
          p.updatedAt = this.stamp();
        }
        return { productVariantsBulkUpdate: { productVariants: failed ? null : rows.map((r) => ({ id: r.id })), userErrors } };
      }
      case "pages":
        return { pages: { nodes: this.pages.slice(0, Number(v.first ?? 50)).map((p) => ({ id: p.id, title: p.title, handle: p.handle, isPublished: p.isPublished })) } };
      case "page":
        return { page: this.pages.find((x) => x.id === v.id) ?? null };
      case "pageUpdate": {
        const p = this.pages.find((x) => x.id === v.id);
        if (!p) return { pageUpdate: { page: null, userErrors: [{ field: ["id"], message: "Page does not exist" }] } };
        const input = (v.page ?? {}) as Json;
        if (!failed) {
          if (typeof input.title === "string") p.title = input.title;
          if (typeof input.body === "string") p.body = input.body;
          p.updatedAt = this.stamp();
        }
        return { pageUpdate: { page: failed ? null : { id: p.id }, userErrors } };
      }
      case "orders":
        return this.findOrders(v);
      case "order": {
        const o = this.orders.find((x) => x.id === v.id);
        if (!o) return { order: null };
        return { order: { displayFulfillmentStatus: this.shipping(o), cancelledAt: o.cancelledAt, fulfillmentOrders: { nodes: o.fulfillmentOrders.map((f) => ({ id: f.id, status: f.status, assignedLocation: { name: f.location, location: { id: `gid://shopify/Location/${f.location}` } }, lineItems: { nodes: o.items.map((i) => ({ remainingQuantity: f.remaining ? i.quantity : 0, lineItem: { title: i.title } })) } })) } } };
      }
      case "fulfillmentCreate": {
        const f = (v.fulfillment ?? {}) as Json;
        const ids = ((f.lineItemsByFulfillmentOrder ?? []) as { fulfillmentOrderId: string }[]).map((x) => x.fulfillmentOrderId);
        const rows = this.orders.flatMap((o) => o.fulfillmentOrders).filter((x) => ids.includes(x.id));
        // One fulfilment may cover only one location (Shopify's rule).
        if (new Set(rows.map((r) => r.location)).size !== 1) return { fulfillmentCreate: { fulfillment: null, userErrors: [{ field: null, message: "All fulfillment orders must have the same location" }] } };
        if (!failed) {
          for (const r of rows) Object.assign(r, { remaining: 0, status: "CLOSED" });
          this.fulfillments.push(f);
        }
        return { fulfillmentCreate: { fulfillment: failed ? null : { id: "gid://shopify/Fulfillment/1" }, userErrors } };
      }
      case "productVariants": {
        const max = Number(/inventory_quantity:<=(\d+)/.exec(String(v.query))?.[1] ?? 0);
        const min = String(v.query).includes("inventory_quantity:>0") ? 1 : -Infinity;
        const rows = this.products.filter((p) => p.status === "ACTIVE").flatMap((p) => p.variants.filter((x) => x.tracked && this.left(x) <= max && this.left(x) >= min).map((x) => ({ id: x.id, title: x.title, inventoryQuantity: this.left(x), inventoryItem: { tracked: x.tracked }, product: { id: p.id, title: p.title } })));
        return { productVariants: { nodes: rows.sort((a, b) => a.inventoryQuantity - b.inventoryQuantity).slice(0, Number(v.first)) } };
      }
      case "nodes":
        return {
          nodes: (v.ids as string[]).map((id) => {
            const p = this.products.find((x) => x.variants.some((y) => y.id === id));
            const x = p?.variants.find((y) => y.id === id);
            if (!p || !x) return null;
            return { id, title: x.title, inventoryPolicy: x.policy, product: { id: p.id, title: p.title }, inventoryItem: { id: id.replace("ProductVariant", "InventoryItem"), tracked: x.tracked, inventoryLevels: { pageInfo: { hasNextPage: x.stock.length > 50 }, nodes: x.stock.slice(0, 50).map((l) => ({ location: { id: `gid://shopify/Location/${l.location}`, name: l.location }, quantities: [{ name: "available", quantity: l.quantity }] })) } } };
          }),
        };
      case "inventorySetQuantities": {
        const rows = ((v.input as Json).quantities ?? []) as { inventoryItemId: string; locationId: string; quantity: number; changeFromQuantity: number }[];
        const levels = rows.map((r) => this.products.flatMap((p) => p.variants).find((x) => x.id === r.inventoryItemId.replace("InventoryItem", "ProductVariant"))?.stock.find((l) => `gid://shopify/Location/${l.location}` === r.locationId));
        if (rows.some((r, i) => levels[i]?.quantity !== r.changeFromQuantity)) return { inventorySetQuantities: { userErrors: [{ code: "CHANGE_FROM_QUANTITY_STALE", field: ["input"], message: "stale" }] } };
        if (!failed) rows.forEach((r, i) => (levels[i]!.quantity = r.quantity));
        return { inventorySetQuantities: { userErrors } };
      }
      case "collections":
        return { collections: { nodes: this.collections.map((c) => ({ ...c, productsCount: { count: 1 } })), pageInfo: { hasNextPage: false } } };
      case "collection":
        return { collection: this.collections.find((c) => c.id === v.id) ?? null };
      case "taxonomy":
        return { taxonomy: { categories: { nodes: /candle/i.test(String(v.search)) ? [{ id: "gid://shopify/TaxonomyCategory/hg-3-8", fullName: "Home & Garden > Decor > Candles", isArchived: false }] : [] } } };
      case "publications":
        return { publications: { nodes: [{ id: "gid://shopify/Publication/9", catalog: { title: "Point of Sale" }, channels: { nodes: [] } }, { id: PUBLICATION, catalog: { title: "Online Store" }, channels: { nodes: [{ handle: "online_store", name: "Online Store" }] } }] } };
      case "publishablePublish": {
        const p = this.products.find((x) => x.id === v.id);
        if (p && !failed) p.publishedTo = (v.input as { publicationId: string }[]).map((i) => i.publicationId);
        return { publishablePublish: { userErrors } };
      }
      case "discountAutomaticBasicCreate": {
        const input = v.input as Json;
        if (failed) return { discountAutomaticBasicCreate: { automaticDiscountNode: null, userErrors } };
        const row: FakeDiscount = { id: `gid://shopify/DiscountAutomaticNode/${this.nextId++}`, title: String(input.title), startsAt: whole(input.startsAt), endsAt: whole(input.endsAt), input };
        this.discounts.push(row);
        return { discountAutomaticBasicCreate: { automaticDiscountNode: { id: row.id }, userErrors } };
      }
      case "discountNodes":
        return { discountNodes: { nodes: this.discounts.map((x) => ({ id: x.id, discount: { title: x.title, startsAt: x.startsAt } })) } };
      case "discountNode": {
        const x = this.discounts.find((y) => y.id === v.id);
        const now = this.now.getTime();
        return { discountNode: x ? { discount: { status: Date.parse(x.endsAt) <= now ? "EXPIRED" : Date.parse(x.startsAt) > now ? "SCHEDULED" : "ACTIVE" } } : null };
      }
      case "discountAutomaticDeactivate": {
        const x = this.discounts.find((y) => y.id === v.id);
        if (x && !failed) x.endsAt = this.now.toISOString();
        return { discountAutomaticDeactivate: { userErrors } };
      }
      case "discountAutomaticDelete":
        if (!failed) this.discounts = this.discounts.filter((y) => y.id !== v.id);
        return { discountAutomaticDelete: { deletedAutomaticDiscountId: v.id, userErrors } };
      case "currentAppInstallation": {
        const m = this.metafields.get(`${v.namespace}.${v.key}`);
        return { currentAppInstallation: { id: "gid://shopify/AppInstallation/1", metafield: m ? { value: m.value, compareDigest: m.digest } : null } };
      }
      case "metafieldsSet": {
        const m = (v.metafields as { namespace: string; key: string; value: string; compareDigest: string | null }[])[0];
        const key = `${m.namespace}.${m.key}`;
        if ((this.metafields.get(key)?.digest ?? null) !== m.compareDigest) return { metafieldsSet: { userErrors: [{ code: "STALE_OBJECT", field: null, message: "stale" }] } };
        if (!failed) this.metafields.set(key, { value: m.value, digest: tok("d") });
        return { metafieldsSet: { userErrors } };
      }
      default:
        return {};
    }
  }

  /** The clock discounts are judged by. */
  now = new Date("2026-11-20T09:00:00.000Z");
  /** The banners Claudia's theme block would read. */
  banners(): Json[] {
    return (JSON.parse(this.metafields.get("claudia.banners")?.value ?? '{"banners":[]}') as { banners: Json[] }).banners;
  }

  private left(x: FakeVariant): number {
    return x.stock.reduce((n, l) => n + l.quantity, 0);
  }
  private shipping(o: FakeOrder): string {
    const open = o.fulfillmentOrders.filter((f) => f.remaining > 0).length;
    return open === 0 ? "FULFILLED" : open < o.fulfillmentOrders.length ? "PARTIALLY_FULFILLED" : "UNFULFILLED";
  }
  /** Understands the filters the code sends: name, created_at from/to, and "still to ship". */
  private findOrders(v: Json): Json {
    const q = String(v.query ?? "");
    const name = /name:(\S+)/.exec(q)?.[1];
    const from = /created_at:>='([^']+)'/.exec(q)?.[1];
    const to = /created_at:<'([^']+)'/.exec(q)?.[1];
    const rows = this.orders
      .filter((o) => (!name || o.name.replace(/^#/, "").startsWith(name)) && (!from || Date.parse(o.createdAt) >= Date.parse(from)) && (!to || Date.parse(o.createdAt) < Date.parse(to)) && (!q.includes("fulfillment_status") || (this.shipping(o) !== "FULFILLED" && !o.cancelledAt)))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) * (v.reverse ? -1 : 1));
    const start = Number(v.after ?? 0);
    const end = start + Number(v.first);
    const nodes = rows.slice(start, end).map((o) => ({
      id: o.id, name: o.name, createdAt: o.createdAt, cancelledAt: o.cancelledAt, test: o.test, displayFinancialStatus: "PAID", displayFulfillmentStatus: this.shipping(o),
      currentSubtotalLineItemsQuantity: o.items.reduce((n, i) => n + i.quantity, 0), currentTotalPriceSet: { shopMoney: { amount: o.total, currencyCode: this.currency } },
      lineItems: { nodes: o.items.map((i) => ({ title: i.title, variantTitle: null, currentQuantity: i.quantity, product: i.productId ? { id: i.productId } : null })) },
    }));
    return { orders: { nodes, pageInfo: { hasNextPage: rows.length > end, endCursor: String(end) } } };
  }
}
