// src/destinations/wp-core-client.ts
// WordPress without our plugin: the same surface as WordPressClient (the agent's wp_* tools and the push adapter use
// either), built on WordPress core's own REST API (wp/v2, and wc/v3 for WooCommerce) with an Application Password that
// the owner approved with one tap (src/destinations/wp-approve.ts). Server-only: it carries the password. Never log it.
//
// Differences from the plugin: no pending-page preview on the real site (preview_url is null; the chat preview shows the
// diff), Elementor texts are edited through the `_elementor_data` meta when the site's REST API shows it (other page
// builders are refused), photos are uploaded from our storage by us, keyed by the slug "claudia-<source_id>" so a
// retried upload never duplicates.
import { htmlText } from "../domain/html-text";
import { elementorTexts, parseElementor, replaceInElementor } from "./elementor";
import { WordPressApiError } from "./wordpress-client";
import type { WordPressClient } from "./wordpress-client";
import { coreAddPost, corePosts, coreSetPostStatus, type CoreCall } from "./wp-core-posts";
import type { WpNewPost, WpPostList, WpPostsApi, WpPostWritten } from "./wp-post-types";
import type {
  WpBuilder, WpMedia, WpMenu, WpMenuItem, WpMenuItemInput, WpOptionKey, WpOptions, WpPage, WpPageApplied, WpPageEdit, WpPageFields, WpPagePreview, WpPageSummary, WpProduct, WpProductPatch, WpSiteInfo,
} from "./wordpress-types";

/** What the wp_* agent tools and the push adapter need from a WordPress connection (plugin or core). */
export type WpApi = Pick<WordPressClient, "site" | "page" | "previewPage" | "applyPage" | "uploadMedia" | "updateMedia" | "deleteMedia" | "options" | "setOption" | "menu" | "setMenu" | "product" | "setProduct"> & WpPostsApi;

export interface WpCoreClientOptions {
  /** The REST root as WordPress announces it: "https://site/wp-json/" or "https://site/?rest_route=/". */
  apiRoot: string;
  user: string;
  appPassword: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;

type Json = Record<string, unknown>;
type Rendered = { raw?: string; rendered?: string } | string | undefined;

const raw = (v: Rendered): string => (typeof v === "string" ? v : v?.raw ?? v?.rendered ?? "");
const rendered = (v: Rendered): string => (typeof v === "string" ? v : v?.rendered ?? v?.raw ?? "");

/** Which editor made the page, from its stored and rendered content. Divi and WPBakery pages are not editable through core. */
export function detectBuilder(content: string, html: string): WpBuilder {
  if (/class="[^"]*\belementor\b/.test(html) || /data-elementor-type=/.test(html)) return "elementor";
  if (/\[et_pb_/.test(content)) return "divi";
  if (/\[vc_row/.test(content)) return "unknown";
  if (/<!-- wp:/.test(content)) return "gutenberg";
  return "classic";
}

/** "claudia-<source id>", lower case, only the characters WordPress keeps in a slug. */
export function mediaSlug(sourceId: string): string {
  return `claudia-${sourceId.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "")}`.slice(0, 190);
}

function applyPlaceholders(s: string, placeholders: Record<string, string> | undefined): string {
  let out = s;
  for (const [token, value] of Object.entries(placeholders ?? {})) out = out.split(token).join(value);
  return out;
}

export class WpCoreClient implements WpApi {
  constructor(private o: WpCoreClientOptions) {}

  /** Full URL of a REST route ("/wp/v2/pages") with query parameters, for both permalink styles. */
  url(route: string, query: Record<string, string | number> = {}): string {
    const root = this.o.apiRoot;
    const qs = Object.entries(query).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join("&");
    if (root.includes("rest_route=")) return `${root.replace(/\/+$/, "")}${route}${qs ? `&${qs}` : ""}`;
    return `${root.replace(/\/+$/, "")}${route}${qs ? `?${qs}` : ""}`;
  }

  /** Some hosts' web servers refuse DELETE before WordPress sees it (405, no JSON); WordPress takes the same request as a POST that names the method. */
  private async remove(route: string, query: Record<string, string | number> = {}): Promise<void> {
    try {
      await this.call("DELETE", route, { query, emptyOk: true });
    } catch (e) {
      if (!(e instanceof WordPressApiError) || e.code !== "http_405") throw e;
      await this.call("POST", route, { query, emptyOk: true, headers: { "x-http-method-override": "DELETE" } });
    }
  }

  private async call<T>(method: string, route: string, o: { headers?: Record<string, string>; emptyOk?: boolean; query?: Record<string, string | number>; body?: unknown; bytes?: { data: ArrayBuffer; type: string; filename: string } } = {}): Promise<T> {
    const f = this.o.fetch ?? fetch;
    const headers: Record<string, string> = { accept: "application/json", authorization: `Basic ${Buffer.from(`${this.o.user}:${this.o.appPassword}`).toString("base64")}`, ...o.headers };
    let body: BodyInit | undefined;
    if (o.bytes) {
      headers["content-type"] = o.bytes.type;
      headers["content-disposition"] = `attachment; filename="${o.bytes.filename.replace(/["\\\r\n]/g, "")}"`;
      body = o.bytes.data;
    } else if (o.body !== undefined) {
      headers["content-type"] = "application/json";
      body = JSON.stringify(o.body);
    }
    let res: Response;
    try {
      // Never follow redirects: they could carry the password to another (private) host.
      res = await f(this.url(route, o.query), { method, headers, body, redirect: "manual", signal: AbortSignal.timeout(this.o.timeoutMs ?? 20_000) });
    } catch (e) {
      throw new WordPressApiError(0, "sm_unreachable", `WordPress unreachable: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (res.status >= 300 && res.status < 400) throw new WordPressApiError(res.status, "sm_redirect", "The site redirected the request; use its final address.");
    const text = await res.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    if (!res.ok) {
      const err = (json && typeof json === "object" ? json : {}) as { code?: string; message?: string };
      const code = res.status === 401 ? "sm_unauthorized" : err.code ?? `http_${res.status}`;
      throw new WordPressApiError(res.status, code, err.message ?? `HTTP ${res.status}`);
    }
    if (json === null && !(o.emptyOk && !text)) throw new WordPressApiError(res.status, "sm_bad_json", "WordPress returned no JSON (is the REST API turned off?)");
    return json as T;
  }

  private async optional<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof WordPressApiError && (e.code === "sm_unauthorized" || e.status === 0)) throw e;
      return fallback;
    }
  }

  /** The approving user: login and whether they may edit pages (checked when connecting). */
  async me(): Promise<{ id: number; login: string; canEditPages: boolean; canManageOptions: boolean }> {
    const u = await this.call<Json>("GET", "/wp/v2/users/me", { query: { context: "edit" } });
    const caps = (u.capabilities ?? {}) as Record<string, boolean>;
    return { id: Number(u.id), login: String(u.username ?? u.slug ?? ""), canEditPages: caps.edit_pages === true || caps.edit_others_pages === true, canManageOptions: caps.manage_options === true };
  }

  private pageSummary(p: Json, frontId: number): WpPageSummary & { content: string; html: string } {
    const content = raw(p.content as Rendered);
    const html = rendered(p.content as Rendered);
    return {
      id: Number(p.id), title: htmlText(raw(p.title as Rendered)), slug: String(p.slug ?? ""), url: String(p.link ?? ""), status: String(p.status ?? ""),
      builder: detectBuilder(content, html), modified: String(p.modified_gmt ?? p.modified ?? ""), featured_media: Number(p.featured_media) || null, is_front_page: Number(p.id) === frontId,
      content, html,
    };
  }

  private settings() {
    return this.call<Json>("GET", "/wp/v2/settings");
  }

  async site(): Promise<WpSiteInfo> {
    const [index, settings, pages, menus, me, themes] = await Promise.all([
      this.call<Json>("GET", "/"),
      this.optional(() => this.settings(), {} as Json),
      this.call<Json[]>("GET", "/wp/v2/pages", { query: { context: "edit", per_page: 100, status: "publish,draft,private,future", _fields: "id,title,slug,link,status,modified,modified_gmt,featured_media,content" } }),
      this.optional(() => this.call<Json[]>("GET", "/wp/v2/menus", { query: { context: "edit", per_page: 100 } }), [] as Json[]),
      this.optional(() => this.me(), null),
      this.optional(() => this.call<Json[]>("GET", "/wp/v2/themes", { query: { status: "active" } }), [] as Json[]),
    ]);
    const namespaces = Array.isArray(index.namespaces) ? (index.namespaces as string[]) : [];
    const woocommerce = namespaces.includes("wc/v3");
    const [products, currency] = woocommerce
      ? await Promise.all([
          this.optional(() => this.call<Json[]>("GET", "/wc/v3/products", { query: { per_page: 50 } }), [] as Json[]),
          this.currency(),
        ])
      : [[] as Json[], undefined];
    const menuCounts = await Promise.all(menus.map((m) => this.optional(() => this.call<Json[]>("GET", "/wp/v2/menu-items", { query: { menus: Number(m.id), per_page: 100, context: "edit" } }).then((r) => r.length), 0)));
    const frontId = settings.show_on_front === "page" ? Number(settings.page_on_front) || 0 : 0;
    const theme = themes[0];
    return {
      name: String(settings.title ?? index.name ?? ""), description: String(settings.description ?? index.description ?? ""), url: String(index.url ?? ""), home_url: String(index.home ?? index.url ?? ""),
      wp_version: "", plugin_version: "", locale: String(settings.language ?? ""), timezone: String(settings.timezone ?? index.timezone_string ?? ""),
      theme: { name: theme ? htmlText(raw(theme.name as Rendered)) : "", slug: theme ? String(theme.stylesheet ?? "") : "" },
      pages: pages.map((p) => {
        const { content: _c, html: _h, ...s } = this.pageSummary(p, frontId);
        void _c;
        void _h;
        return s;
      }),
      menus: menus.map((m, i) => ({ id: Number(m.id), name: String(m.name ?? ""), locations: Array.isArray(m.locations) ? (m.locations as string[]) : [], count: menuCounts[i] })),
      options: this.optionsFrom(settings),
      woocommerce,
      ...(currency ? { currency } : {}),
      products: products.map((p) => { const x = this.productFrom(p); return { id: x.id, name: x.name, regular_price: x.regular_price, sale_price: x.sale_price, stock_status: x.stock_status }; }),
      connected_user: me ? { id: me.id, login: me.login } : null,
    };
  }

  /** A page, or the news post with this id (WordPress numbers both in one series, each under its own route). */
  private async pageOrPost(id: number): Promise<{ json: Json; post: boolean }> {
    try {
      return { json: await this.call<Json>("GET", `/wp/v2/pages/${id}`, { query: { context: "edit" } }), post: false };
    } catch (e) {
      if (!(e instanceof WordPressApiError) || e.status !== 404) throw e;
      try {
        return { json: await this.call<Json>("GET", `/wp/v2/posts/${id}`, { query: { context: "edit" } }), post: true };
      } catch (second) {
        throw second instanceof WordPressApiError && second.status === 404 ? e : second;
      }
    }
  }

  async page(id: number): Promise<WpPage> {
    const { json: p, post } = await this.pageOrPost(id);
    const s = this.pageSummary(p, -1);
    const text = htmlText(s.html);
    const data = s.builder === "elementor" ? (p.meta as Json | undefined)?._elementor_data : null;
    const tree = parseElementor(data);
    return {
      ...(post ? { post: true } : {}),
      id: s.id, title: s.title, slug: s.slug, url: s.url, status: s.status, builder: s.builder, modified: s.modified, featured_media: s.featured_media, is_front_page: false,
      content: s.content, elementor_data: tree ? String(data) : null, text, texts: tree ? elementorTexts(tree, text) : [], editable: tree !== null || s.builder === "gutenberg" || s.builder === "classic",
    };
  }

  private fieldsOf(p: WpPage): WpPageFields {
    return { title: p.title, content: p.content, elementor_data: p.elementor_data, featured_media: p.featured_media };
  }

  /** The page as it would be after the edit; computed here (core has no pending preview). */
  async previewPage(id: number, edit: WpPageEdit): Promise<WpPagePreview> {
    const page = await this.page(id);
    if (!page.editable) throw this.unsupported(page);
    const before = this.fieldsOf(page);
    if (page.builder === "elementor" && edit.content !== undefined) throw new WordPressApiError(422, "sm_builder_unsupported", "Elementor pages take replacements, not full content", { builder: page.builder });
    let content = edit.content ?? page.content;
    let tree = parseElementor(page.elementor_data);
    for (const r of edit.replacements ?? []) {
      let count = r.find ? content.split(r.find).length - 1 : 0;
      if (tree) {
        const done = r.find ? replaceInElementor(tree, page.text, r.find, applyPlaceholders(r.replace, edit.placeholders)) : { tree, count: 0 };
        count = done.count;
        tree = done.tree;
      } else if (count === 1) content = content.replace(r.find, () => r.replace);
      if (count !== 1) throw new WordPressApiError(422, "sm_replace_failed", "replacement anchor must occur exactly once", { find: r.find, count });
    }
    const after: WpPageFields = {
      title: applyPlaceholders(edit.title ?? page.title, edit.placeholders),
      content: applyPlaceholders(content, edit.placeholders),
      elementor_data: tree && edit.replacements?.length ? JSON.stringify(tree) : page.elementor_data,
      featured_media: edit.featured_media === undefined ? page.featured_media : edit.featured_media,
    };
    return { before, after, preview_url: null, pending_key: "" };
  }

  async applyPage(id: number, fields: Partial<WpPageFields> & { placeholders?: Record<string, string> }): Promise<WpPageApplied> {
    const page = await this.page(id);
    const before = this.fieldsOf(page);
    const body: Json = {};
    if (typeof fields.title === "string") body.title = applyPlaceholders(fields.title, fields.placeholders);
    if (typeof fields.elementor_data === "string") {
      const data = applyPlaceholders(fields.elementor_data, fields.placeholders);
      if (!parseElementor(data)) throw new WordPressApiError(400, "sm_invalid", "not Elementor page data");
      if (page.elementor_data === null) throw this.unsupported(page);
      if (data !== page.elementor_data) body.meta = { _elementor_data: data };
    } else if (typeof fields.content === "string") {
      if (!page.editable || page.builder === "elementor") throw this.unsupported(page);
      body.content = applyPlaceholders(fields.content, fields.placeholders);
    }
    if (fields.featured_media !== undefined) body.featured_media = fields.featured_media ?? 0;
    const p = Object.keys(body).length ? await this.call<Json>("POST", `/wp/v2/${page.post ? "posts" : "pages"}/${id}`, { body, query: { context: "edit" } }) : null;
    let cacheCleared: boolean | undefined;
    if (body.meta) {
      // WordPress drops a meta value it may not write without an error, so compare what is stored now.
      const stored = parseElementor((p?.meta as Json | undefined)?._elementor_data);
      const wanted = parseElementor((body.meta as Json)._elementor_data);
      if (JSON.stringify(stored) !== JSON.stringify(wanted)) throw new WordPressApiError(422, "sm_write_failed", "WordPress did not save the Elementor text");
      // Elementor keeps showing the cached old page until its cache is cleared (administrators only; missing in old versions).
      cacheCleared = await this.remove("/elementor/v1/cache").then(() => true, () => false);
    }
    const now = p ? this.pageSummary(p, -1) : null;
    const after: WpPageFields = now ? { title: now.title, content: now.content, elementor_data: typeof (body.meta as Json | undefined)?._elementor_data === "string" ? String((body.meta as Json)._elementor_data) : before.elementor_data, featured_media: now.featured_media } : before;
    return { id, url: now?.url ?? page.url, revision_id: null, before, after, ...(cacheCleared === undefined ? {} : { cache_cleared: cacheCleared }) };
  }

  /** `needs_plugin`: an Elementor page whose texts this site's REST API does not show; only the plugin reaches them. */
  private unsupported(page: WpPage): WordPressApiError {
    return new WordPressApiError(422, "sm_builder_unsupported", "page builder not supported", { builder: page.builder, needs_plugin: page.builder === "elementor" && page.elementor_data === null });
  }

  private async mediaBySlug(slug: string): Promise<Json | null> {
    const found = await this.call<Json[]>("GET", "/wp/v2/media", { query: { slug, context: "edit", per_page: 1 } });
    return found[0] ?? null;
  }

  async uploadMedia(input: { url: string; source_id: string; filename?: string; title?: string; alt?: string }): Promise<WpMedia> {
    const slug = mediaSlug(input.source_id);
    const existing = await this.mediaBySlug(slug);
    if (existing) return { id: Number(existing.id), url: String(existing.source_url ?? ""), alt: String(existing.alt_text ?? ""), existed: true };
    if (!/^https:\/\//i.test(input.url) && !/^http:\/\/(localhost|127\.0\.0\.1)[:/]/i.test(input.url)) throw new WordPressApiError(400, "sm_invalid", "photo URL must be https");
    const f = this.o.fetch ?? fetch;
    let res: Response;
    try {
      res = await f(input.url, { redirect: "error", signal: AbortSignal.timeout(20_000) });
    } catch (e) {
      throw new WordPressApiError(0, "sm_unreachable", `photo download failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (!res.ok) throw new WordPressApiError(res.status >= 500 ? 503 : 400, "sm_photo", `photo download failed: HTTP ${res.status}`);
    const data = await res.arrayBuffer();
    if (data.byteLength > MAX_UPLOAD_BYTES) throw new WordPressApiError(400, "sm_photo", "photo is larger than 15 MB");
    const type = (res.headers.get("content-type") ?? "image/jpeg").split(";")[0].trim();
    if (!/^image\/(jpeg|png|webp|gif)$/.test(type)) throw new WordPressApiError(400, "sm_photo", `not a photo (${type})`);
    const ext = type === "image/jpeg" ? "jpg" : type.slice(6);
    const filename = (input.filename && /^[\w.-]{1,100}$/.test(input.filename) ? input.filename : `${slug}.${ext}`);
    const created = await this.call<Json>("POST", "/wp/v2/media", { bytes: { data, type, filename } });
    const m = await this.call<Json>("POST", `/wp/v2/media/${Number(created.id)}`, { body: { slug, title: input.title ?? "", alt_text: input.alt ?? "" } });
    return { id: Number(m.id), url: String(m.source_url ?? created.source_url ?? ""), alt: String(m.alt_text ?? ""), existed: false };
  }

  async updateMedia(id: number, patch: { alt?: string; title?: string; caption?: string }): Promise<WpMedia> {
    const body: Json = {};
    if (patch.alt !== undefined) body.alt_text = patch.alt;
    if (patch.title !== undefined) body.title = patch.title;
    if (patch.caption !== undefined) body.caption = patch.caption;
    const m = await this.call<Json>("POST", `/wp/v2/media/${id}`, { body });
    return { id: Number(m.id), url: String(m.source_url ?? ""), alt: String(m.alt_text ?? ""), existed: true };
  }

  async deleteMedia(by: { id?: number; source_id?: string }): Promise<{ ok: true; deleted: boolean }> {
    let id = by.id;
    if (id === undefined) {
      if (!by.source_id) throw new WordPressApiError(400, "sm_invalid", "deleteMedia needs id or source_id");
      const m = await this.mediaBySlug(mediaSlug(by.source_id));
      if (!m) return { ok: true, deleted: false };
      id = Number(m.id);
    }
    try {
      await this.remove(`/wp/v2/media/${id}`, { force: "true" });
    } catch (e) {
      if (e instanceof WordPressApiError && e.status === 404) return { ok: true, deleted: false };
      throw e;
    }
    return { ok: true, deleted: true };
  }

  private optionsFrom(s: Json): WpOptions {
    return { blogname: String(s.title ?? ""), blogdescription: String(s.description ?? ""), custom_logo: Number(s.site_logo) || null, site_icon: Number(s.site_icon) || null };
  }

  async options(): Promise<WpOptions> {
    return this.optionsFrom(await this.settings());
  }

  async setOption(key: WpOptionKey, value: string | number | null): Promise<{ key: WpOptionKey; before: string | number | null; after: string | number | null }> {
    const field = { blogname: "title", blogdescription: "description", custom_logo: "site_logo", site_icon: "site_icon" }[key];
    if (!field) throw new WordPressApiError(400, "sm_invalid", `unknown option ${String(key)}`);
    const before = (await this.options())[key];
    const sendValue = key === "custom_logo" || key === "site_icon" ? Number(value) || 0 : String(value ?? "");
    const after = this.optionsFrom(await this.call<Json>("POST", "/wp/v2/settings", { body: { [field]: sendValue } }))[key];
    return { key, before, after };
  }

  private async menuItems(id: number): Promise<WpMenuItem[]> {
    const rows = await this.call<Json[]>("GET", "/wp/v2/menu-items", { query: { menus: id, per_page: 100, context: "edit" } });
    const sorted = rows.slice().sort((a, b) => Number(a.menu_order ?? 0) - Number(b.menu_order ?? 0));
    const indexOf = new Map(sorted.map((r, i) => [Number(r.id), i]));
    return sorted.map((r, i) => ({
      id: Number(r.id), title: htmlText(raw(r.title as Rendered)), url: String(r.url ?? ""),
      parent_index: Number(r.parent) ? indexOf.get(Number(r.parent)) ?? null : null, position: i,
      type: r.type === "post_type" ? "post_type" : "custom", object_id: Number(r.object_id) || null,
      ...(typeof r.object === "string" ? { object: r.object } : {}),
    }));
  }

  async menu(id: number): Promise<WpMenu> {
    const [m, items] = await Promise.all([this.call<Json>("GET", `/wp/v2/menus/${id}`, { query: { context: "edit" } }), this.menuItems(id)]);
    return { id: Number(m.id), name: String(m.name ?? ""), locations: Array.isArray(m.locations) ? (m.locations as string[]) : [], items };
  }

  /** Replaces the menu's items wholesale (like the plugin): deletes the old ones, then adds the new ones in order. */
  async setMenu(id: number, items: WpMenuItemInput[]): Promise<{ id: number; before: WpMenuItem[]; after: WpMenuItem[] }> {
    const before = await this.menuItems(id);
    for (const it of before) await this.remove(`/wp/v2/menu-items/${it.id}`, { force: "true" });
    const created: number[] = [];
    for (const [i, it] of items.entries()) {
      const parent = it.parent_index !== null && it.parent_index !== undefined ? created[it.parent_index] ?? 0 : 0;
      const postType = it.type === "post_type" && it.object_id;
      const body: Json = postType
        ? { title: it.title, menus: id, menu_order: i + 1, parent, status: "publish", type: "post_type", object: (it as { object?: string }).object ?? "page", object_id: it.object_id }
        : { title: it.title, url: it.url, menus: id, menu_order: i + 1, parent, status: "publish", type: "custom" };
      const r = await this.call<Json>("POST", "/wp/v2/menu-items", { body });
      created.push(Number(r.id));
    }
    return { id, before, after: await this.menuItems(id) };
  }

  private productFrom(p: Json): WpProduct {
    const stock = String(p.stock_status ?? "instock");
    return {
      id: Number(p.id), name: String(p.name ?? ""), regular_price: String(p.regular_price ?? ""), sale_price: String(p.sale_price ?? ""),
      stock_status: stock === "outofstock" || stock === "onbackorder" ? stock : "instock",
      description: String(p.description ?? ""), short_description: String(p.short_description ?? ""), url: String(p.permalink ?? ""),
    };
  }

  private readonly core: CoreCall = (method, route, o) => (method === "DELETE" ? this.remove(route, o?.query) as Promise<never> : this.call(method, route, o));

  posts(): Promise<WpPostList> {
    return corePosts(this.core);
  }

  addPost(input: WpNewPost, known?: number | null, made?: (id: number) => Promise<void>): Promise<WpPostWritten> {
    return coreAddPost(this.core, input, known, made);
  }

  setPostStatus(id: number, status: "trash" | "publish" | "draft" | "private"): Promise<WpPostWritten | null> {
    return coreSetPostStatus(this.core, id, status);
  }

  private async currency(): Promise<string | undefined> {
    const c = await this.optional(() => this.call<Json>("GET", "/wc/v3/data/currencies/current"), {} as Json);
    return typeof c.code === "string" ? c.code : undefined;
  }

  async product(id: number): Promise<WpProduct> {
    const [p, currency] = await Promise.all([this.call<Json>("GET", `/wc/v3/products/${id}`), this.currency()]);
    return { ...this.productFrom(p), ...(currency ? { currency } : {}) };
  }

  async setProduct(id: number, patch: WpProductPatch): Promise<{ id: number; before: WpProduct; after: WpProduct }> {
    const before = await this.product(id);
    const after = this.productFrom(await this.call<Json>("PUT", `/wc/v3/products/${id}`, { body: patch }));
    return { id, before, after };
  }
}
