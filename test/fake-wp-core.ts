// test/fake-wp-core.ts
// A WordPress site WITHOUT our plugin, as WordPress core's REST API answers it (wp/v2 pages, media, settings, menus,
// menu-items, users/me; the REST index with the Application Passwords authorize endpoint), behind a fetch function.
// Only one Application Password works: the one the test "approves". Also serves the home page HTML and one photo.

type Json = Record<string, unknown>;

export interface CorePage { id: number; title: string; content: string; html?: string; status: string; slug: string; featured_media: number; elementor?: string }
export interface CoreMedia { id: number; slug: string; title: string; alt_text: string; source_url: string }
export interface CoreMenuItem { id: number; title: string; url: string; menu_order: number; parent: number; menus: number; type: string; object: string; object_id: number }

export class FakeWpCore {
  readonly siteUrl = "https://cafe.example";
  readonly photoUrl = "https://cdn.example/photo.jpg";
  user = "maria";
  password = "abcd EFGH 1234 ijkl MNOP 5678";
  canEditPages = true;
  appPasswordsOn = true;
  /** true = the host's web server answers DELETE itself with an HTML 405, as TasteWP does. */
  blocksDelete = false;
  /** false = Elementor's cache route refuses (the user is no administrator). */
  cacheAllowed = true;
  cacheClears = 0;
  /** Set to turn WooCommerce on. */
  currency: string | null = null;
  calls: { method: string; url: string }[] = [];
  pages = new Map<number, CorePage>([
    [2, { id: 2, title: "About", content: "<!-- wp:paragraph --><p>We bake banitsa every morning.</p><!-- /wp:paragraph -->", status: "publish", slug: "about", featured_media: 0 }],
    [5, { id: 5, title: "Events", content: "", html: '<div data-elementor-type="wp-page" class="elementor elementor-5">Live jazz</div>', status: "publish", slug: "events", featured_media: 0 }],
  ]);
  posts = new Map<number, CorePage & { excerpt: string; categories: number[]; trashed?: string }>();
  /** The next N-th write to a post is saved, but its answer never arrives. */
  loseAnswer = 0;
  media = new Map<number, CoreMedia>();
  settings = { title: "Smoke Café", description: "Coffee", site_logo: 0, site_icon: 0, show_on_front: "page", page_on_front: 2, language: "bg_BG", timezone: "Europe/Sofia" };
  menuItems = new Map<number, CoreMenuItem>([
    [11, { id: 11, title: "Home", url: "https://cafe.example/", menu_order: 1, parent: 0, menus: 3, type: "custom", object: "custom", object_id: 0 }],
    [12, { id: 12, title: "About", url: "https://cafe.example/about/", menu_order: 2, parent: 0, menus: 3, type: "post_type", object: "page", object_id: 2 }],
  ]);
  private nextId = 100;

  homeHtml = `<!doctype html><html><head><meta name="generator" content="WordPress 6.9"><link rel="stylesheet" href="https://cafe.example/wp-content/themes/x/style.css"></head><body>Hi</body></html>`;

  readonly fetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const sent = (init?.method ?? "GET").toUpperCase();
    this.calls.push({ method: sent, url: url.toString() });
    if (sent === "DELETE" && this.blocksDelete) return new Response("<html>405 Not Allowed</html>", { status: 405 });
    const method = (init?.headers as Record<string, string> | undefined)?.["x-http-method-override"] ?? sent;
    if (url.toString() === this.photoUrl) return new Response(new Uint8Array([0xff, 0xd8, 0xff]), { headers: { "content-type": "image/jpeg" } });
    if (url.origin !== this.siteUrl) return new Response("not found", { status: 404 });
    if (url.pathname === "/" && !url.search) return new Response(this.homeHtml, { headers: { "content-type": "text/html", link: '<https://cafe.example/wp-json/>; rel="https://api.w.org/"' } });
    if (!url.pathname.startsWith("/wp-json")) return new Response("not found", { status: 404 });
    const route = url.pathname.slice("/wp-json".length) || "/";
    if (route === "/" || route === "") return json(this.index());
    const auth = init?.headers ? (init.headers as Record<string, string>).authorization : undefined;
    const want = `Basic ${Buffer.from(`${this.user}:${this.password}`).toString("base64")}`;
    if (auth !== want) return json({ code: "rest_not_logged_in", message: "You are not currently logged in." }, 401);
    const body = typeof init?.body === "string" ? (JSON.parse(init.body) as Json) : null;
    const answer = this.route(method, route, url.searchParams, body, init?.body);
    if (method === "POST" && route.startsWith("/wp/v2/posts") && this.loseAnswer > 0 && --this.loseAnswer === 0) throw new TypeError("connection reset");
    return answer;
  };

  index(): Json {
    return {
      name: this.settings.title, description: this.settings.description, url: this.siteUrl, home: this.siteUrl, namespaces: ["oembed/1.0", "wp/v2", ...(this.currency ? ["wc/v3"] : [])],
      authentication: this.appPasswordsOn ? { "application-passwords": { endpoints: { authorization: `${this.siteUrl}/wp-admin/authorize-application.php` } } } : {},
    };
  }

  private pageJson(p: CorePage): Json {
    return { id: p.id, slug: p.slug, status: p.status, link: `${this.siteUrl}/${p.slug}/`, modified_gmt: "2026-10-01T00:00:00", featured_media: p.featured_media, title: { raw: p.title, rendered: p.title }, content: { raw: p.content, rendered: p.html ?? p.content.replace(/<!--[^>]*-->/g, "") }, meta: p.elementor === undefined ? {} : { _elementor_data: p.elementor } };
  }

  private route(method: string, route: string, q: URLSearchParams, body: Json | null, rawBody: unknown): Response {
    let m: RegExpMatchArray | null;
    if (route === "/wp/v2/users/me") return json({ id: 1, username: this.user, capabilities: { edit_pages: this.canEditPages, manage_options: this.canEditPages } });
    if (route === "/wp/v2/settings") {
      if (method === "POST" && body) Object.assign(this.settings, body);
      return json(this.settings);
    }
    if (route === "/wp/v2/pages") return json([...this.pages.values()].map((p) => this.pageJson(p)));
    if ((m = route.match(/^\/wp\/v2\/pages\/(\d+)$/))) {
      const p = this.pages.get(Number(m[1]));
      if (!p) return json({ code: "rest_post_invalid_id", message: "Invalid post ID." }, 404);
      if (method === "POST" && body) {
        if (typeof body.title === "string") p.title = body.title;
        if (typeof body.content === "string") p.content = body.content;
        const meta = body.meta as { _elementor_data?: string } | undefined;
        if (p.elementor !== undefined && typeof meta?._elementor_data === "string") p.elementor = meta._elementor_data;
        if (typeof body.featured_media === "number") p.featured_media = body.featured_media;
      }
      return json(this.pageJson(p));
    }
    if (route === "/wp/v2/categories") return json([{ id: 7, name: "News &amp; events", count: 3 }, { id: 1, name: "Uncategorized", count: 1 }]);
    const postJson = (p: CorePage & { excerpt: string; categories: number[] }): Json => ({ ...this.pageJson(p), date: "2026-10-01T10:00:00", excerpt: { raw: p.excerpt }, categories: p.categories });
    // As WordPress does it: an empty slug becomes one made from the title, but only once the post is no longer a draft.
    const slugOf = (p: CorePage) => (p.slug || p.status === "draft" ? p.slug : p.title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-"));
    if (route === "/wp/v2/posts") {
      if (method === "POST" && body) {
        const id = this.nextId++;
        const p = { id, title: String(body.title), content: String(body.content), excerpt: String(body.excerpt ?? ""), status: String(body.status), slug: String(body.slug ?? ""), featured_media: Number(body.featured_media ?? 0), categories: (body.categories as number[] | undefined) ?? [1] };
        this.posts.set(id, { ...p, slug: slugOf(p) });
        return json(postJson(this.posts.get(id)!), 201);
      }
      const statuses = (q.get("status") ?? "publish").split(",");
      return json([...this.posts.values()].filter((p) => statuses.includes(p.status) && (!q.get("slug") || p.slug === q.get("slug"))).map(postJson));
    }
    if ((m = route.match(/^\/wp\/v2\/posts\/(\d+)$/))) {
      const p = this.posts.get(Number(m[1]));
      if (!p) return json({ code: "rest_post_invalid_id", message: "Invalid post ID." }, 404);
      if (method === "DELETE") {
        if (p.status === "trash") return json({ code: "rest_already_trashed", message: "The post has already been deleted." }, 410);
        p.status = "trash";
      } else if (method === "POST" && body) {
        for (const k of ["title", "content", "status", "slug"] as const) if (typeof body[k] === "string") p[k] = body[k] as string;
        p.slug = slugOf(p);
      }
      return json(postJson(p));
    }
    if (route === "/wp/v2/media") {
      if (method === "GET") return json([...this.media.values()].filter((x) => !q.get("slug") || x.slug === q.get("slug")).map((x) => ({ ...x })));
      const id = this.nextId++;
      const item: CoreMedia = { id, slug: `upload-${id}`, title: "", alt_text: "", source_url: `${this.siteUrl}/wp-content/uploads/${id}.jpg` };
      if (!(rawBody instanceof ArrayBuffer)) return json({ code: "rest_upload_no_data", message: "No data supplied." }, 400);
      this.media.set(id, item);
      return json({ ...item }, 201);
    }
    if ((m = route.match(/^\/wp\/v2\/media\/(\d+)$/))) {
      const item = this.media.get(Number(m[1]));
      if (!item) return json({ code: "rest_post_invalid_id", message: "Invalid post ID." }, 404);
      if (method === "DELETE") {
        this.media.delete(item.id);
        return json({ deleted: true });
      }
      if (body) Object.assign(item, body);
      return json({ ...item });
    }
    if (route === "/wp/v2/menus") return json([{ id: 3, name: "Main", locations: ["primary"] }]);
    if (route === "/wp/v2/menus/3") return json({ id: 3, name: "Main", locations: ["primary"] });
    if (route === "/wp/v2/menu-items") {
      if (method === "POST" && body) {
        const id = this.nextId++;
        this.menuItems.set(id, { id, title: String(body.title), url: String(body.url ?? ""), menu_order: Number(body.menu_order), parent: Number(body.parent ?? 0), menus: Number(body.menus), type: String(body.type), object: String(body.object ?? "custom"), object_id: Number(body.object_id ?? 0) });
        return json({ id }, 201);
      }
      return json([...this.menuItems.values()].filter((x) => x.menus === Number(q.get("menus"))).map((x) => ({ ...x, title: { raw: x.title } })));
    }
    if ((m = route.match(/^\/wp\/v2\/menu-items\/(\d+)$/)) && method === "DELETE") {
      this.menuItems.delete(Number(m[1]));
      return json({ deleted: true });
    }
    if (route === "/elementor/v1/cache" && method === "DELETE") {
      if (!this.cacheAllowed) return json({ code: "rest_forbidden", message: "Sorry, you are not allowed to do that." }, 403);
      this.cacheClears++;
      return new Response("", { status: 200 });
    }
    if (this.currency && route === "/wc/v3/products") return json([{ id: 18, name: "Beans", regular_price: "12.00" }]);
    if (this.currency && route === "/wc/v3/products/18") return json({ id: 18, name: "Beans", regular_price: "12.00" });
    if (this.currency && route === "/wc/v3/data/currencies/current") return json({ code: this.currency });
    if (route === "/wp/v2/themes") return json([{ name: { raw: "Twenty" }, stylesheet: "twenty" }]);
    return json({ code: "rest_no_route", message: "No route was found." }, 404);
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}
