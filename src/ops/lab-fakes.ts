// src/ops/lab-fakes.ts
// What a lab venue can be connected to (src/ops/agent-lab.ts): Instagram and Facebook with customers' comments, a WordPress site, a
// Shopify store, and the campaign pictures. Small in-memory stand-ins with fixed content: they answer the agent's reads and make no
// request anywhere. An approved change is only marked as applied in the lab's own store.
import { ORDERS_TO_SHIP, type ShopifyClient, type ShopifyOrder, type ShopifyProduct } from "../destinations/shopify-client";
import type { WpApi } from "../destinations/wp-core-client";
import { WordPressApiError } from "../destinations/wordpress-client";
import type { WpPage } from "../destinations/wordpress-types";
import type { Media } from "../domain/types";
import type { Store } from "../store/types";

/** A plain 64 × 64 JPEG: a real picture, so the size checks before an Instagram post can read it. */
export const LAB_JPEG = new Uint8Array(Buffer.from("/9j/2wBDABQODxIPDRQSEBIXFRQYHjIhHhwcHj0sLiQySUBMS0dARkVQWnNiUFVtVkVGZIhlbXd7gYKBTmCNl4x9lnN+gXz/2wBDARUXFx4aHjshITt8U0ZTfHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHz/wAARCABAAEADASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAL/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAAT/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCAEisAAAAAAAAAAAAAAAAAAAAAAAAAAAAAB//Z", "base64"));

/** Photos get an https address, as on the hosted site, and the returned fetch serves them: Instagram posts need both. */
export function hostedPhotos(store: Store): typeof fetch {
  const files = new Map<string, Uint8Array>();
  const url = (m: Media): Media => ({ ...m, public_url: `https://lab.invalid/media/${m.id}.jpg` });
  const getMedia = store.getMedia.bind(store);
  const saveMedia = store.saveMedia.bind(store);
  store.getMedia = async (id) => {
    const m = await getMedia(id);
    return m && url(m);
  };
  store.saveMedia = async (...a) => {
    const m = url(await saveMedia(...a));
    files.set(m.public_url, a[1]);
    return m;
  };
  return async (input) => {
    const bytes = files.get(String(input));
    return bytes ? new Response(bytes as BodyInit, { headers: { "content-type": "image/jpeg" } }) : new Response("not found", { status: 404 });
  };
}

export interface LabComment {
  author: string;
  text: string;
  network?: "instagram" | "facebook";
}
/** Stores unanswered comments under one post, the first one newest, and returns the ids the agent's changes carry, by author. */
export async function addComments(store: Store, venueId: string, comments: LabComment[], now: Date): Promise<Map<string, string>> {
  await store.upsertComments(venueId, comments.map((c, i) => ({
    network: c.network ?? "instagram", post_ref: "post-1", comment_id: `comment-${i + 1}`, parent_id: null, author_id: `author-${i + 1}`, author_name: c.author, text: c.text,
    created_at: new Date(now.getTime() - (i + 1) * 10 * 60_000).toISOString(), seen_at: now.toISOString(), status: "new" as const, post_caption: "Прясна баница всяка сутрин",
  })));
  return new Map(comments.map((c, i) => [c.author, `comment-${i + 1}`]));
}

/** A WordPress site with the pages given as plain paragraphs (page ids 1, 2, …). Page edits work by exact replacement, as in the plugin. */
export function labWordPress(pages: { title: string; paragraphs: string[] }[]): WpApi {
  const url = "https://cafe.invalid";
  const rows: WpPage[] = pages.map((p, i) => ({
    id: i + 1, title: p.title, slug: `page-${i + 1}`, url: `${url}/page-${i + 1}/`, status: "publish", builder: "gutenberg", modified: "2027-01-01T10:00:00", featured_media: null, is_front_page: i === 0,
    content: p.paragraphs.map((t) => `<!-- wp:paragraph --><p>${t}</p><!-- /wp:paragraph -->`).join("\n"), elementor_data: null, text: p.paragraphs.join("\n"), texts: [], editable: true,
  }));
  const options = { blogname: "Кафе Ъгъла", blogdescription: "Кафе и закуски", custom_logo: null, site_icon: null };
  const menu = { id: 3, name: "Main", locations: ["primary"], items: rows.map((p, i) => ({ id: 10 + i, title: p.title, url: p.url, parent_index: null, position: i, type: "post_type" as const, object_id: p.id })) };
  const page = (id: number) => {
    const p = rows.find((x) => x.id === id);
    if (!p) throw new WordPressApiError(404, "sm_not_found", "No such page.");
    return p;
  };
  const notHere = async (): Promise<never> => {
    throw new WordPressApiError(400, "sm_lab", "This is not available on this site.");
  };
  return {
    site: async () => ({
      name: options.blogname, description: options.blogdescription, url, home_url: url, wp_version: "6.9", plugin_version: "1.0", locale: "bg_BG", timezone: "Europe/Sofia", theme: { name: "Simple", slug: "simple" },
      pages: rows, menus: [{ id: menu.id, name: menu.name, locations: menu.locations, count: menu.items.length }], options, woocommerce: false, products: [], connected_user: null,
    }),
    page: async (id) => page(id),
    previewPage: async (id, edit) => {
      const p = page(id);
      const before = { title: p.title, content: p.content, elementor_data: null, featured_media: null };
      let content = edit.content ?? p.content;
      for (const r of edit.replacements ?? []) {
        const count = content.split(r.find).length - 1;
        if (count !== 1) throw new WordPressApiError(400, "sm_replace_failed", "Replacement failed.", { find: r.find, count });
        content = content.replace(r.find, () => r.replace);
      }
      return { before, after: { ...before, title: edit.title ?? p.title, content }, preview_url: `${p.url}?sm_preview=lab`, pending_key: "lab" };
    },
    options: async () => options,
    menu: async () => menu,
    applyPage: notHere, uploadMedia: notHere, updateMedia: notHere, deleteMedia: notHere, setOption: notHere, setMenu: notHere, product: notHere, setProduct: notHere,
  };
}

export const LAB_SHOP = "lab-shop.myshopify.com";
export const SHIRT = "gid://shopify/Product/1";
export const MUG = "gid://shopify/Product/2";
const PRODUCTS: ShopifyProduct[] = [
  { id: SHIRT, title: "Ленена риза", handle: "linen-shirt", status: "ACTIVE", description_html: "<p>Мек изпран лен.</p>", url: null, updated_at: "2027-01-01T10:00:00Z", variants: [{ id: "gid://shopify/ProductVariant/11", title: "S", price: "49.00", compare_at_price: null }, { id: "gid://shopify/ProductVariant/12", title: "M", price: "49.00", compare_at_price: null }], more_variants: false },
  { id: MUG, title: "Синя чаша", handle: "blue-mug", status: "ACTIVE", description_html: "<p>Ръчна керамика.</p>", url: null, updated_at: "2027-01-01T10:00:00Z", variants: [{ id: "gid://shopify/ProductVariant/21", title: "Default Title", price: "18.00", compare_at_price: null }], more_variants: false },
];
const ORDERS: ShopifyOrder[] = [
  { id: "gid://shopify/Order/1042", name: "#1042", created_at: "2027-01-12T09:00:00Z", total: "18.00", currency: "EUR", items_count: 1, payment: "PAID", fulfillment: "UNFULFILLED", cancelled: false, test: false, items: [{ title: "Синя чаша", quantity: 1, product_id: MUG }] },
];

/** A Shopify store with two products, the page "За нас" (its text can be given) and order #1042, still to be shipped. Reads only. */
export function labShopify(aboutText = "Шием всяка риза в Пловдив."): ShopifyClient {
  const about = { id: "gid://shopify/Page/1", title: "За нас", handle: "about", published: true, body: `<p>${aboutText}</p>`, updated_at: "2027-01-01T10:00:00Z" };
  const product = async (id: string) => {
    const p = PRODUCTS.find((x) => x.id === id);
    if (!p) throw new Error("No such product.");
    return p;
  };
  const reads: Partial<ShopifyClient> = {
    shopDomain: LAB_SHOP,
    shop: async () => ({ name: "Магазин Ъгъла", domain: LAB_SHOP, url: "https://shop.invalid", currency: "EUR", tz: "Europe/Sofia", country: "BG" }),
    listProducts: async (_first, search) => ({
      products: PRODUCTS.filter((p) => !search || p.title.toLowerCase().includes(search.toLowerCase())).map((p) => ({ id: p.id, title: p.title, handle: p.handle, status: p.status, price_min: p.variants[0].price, price_max: p.variants[0].price, variants_count: p.variants.length })),
      more: false,
    }),
    product,
    listPages: async () => [about],
    page: async () => about,
    orders: async (query) => {
      const name = /name:(\S+)/.exec(query)?.[1];
      return { orders: ORDERS.filter((o) => (name ? o.name === `#${name}` : query !== ORDERS_TO_SHIP || o.fulfillment === "UNFULFILLED")), more: false };
    },
    fulfillmentOrders: async () => ({ status: "UNFULFILLED", cancelled: false, held: 0, open: [{ id: "gid://shopify/FulfillmentOrder/1", status: "OPEN", location: "Магазин", items: [{ title: "Синя чаша", quantity: 1 }] }] }),
    lowStock: async () => [],
    stock: async (ids) => PRODUCTS.flatMap((p) => p.variants.filter((v) => ids.includes(v.id)).map((v) => ({
      variant_id: v.id, title: v.title, product_id: p.id, product_title: p.title, item_id: v.id.replace("ProductVariant", "InventoryItem"), tracked: true, policy: "DENY",
      levels: [{ location_id: "gid://shopify/Location/1", location: "Магазин", quantity: 7 }], more_levels: false,
    }))),
    listCollections: async () => ({ collections: [], more: false }),
    findCategory: async () => null,
    discountTitleTaken: async () => false,
  };
  return reads as ShopifyClient;
}
