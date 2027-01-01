// src/destinations/wp-core-posts.ts
// News posts over WordPress core's own REST API (wp/v2/posts), for sites connected without the plugin.
import { htmlText } from "../domain/html-text";
import { WordPressApiError } from "./wordpress-client";
import type { WpNewPost, WpPostList, WpPostSummary, WpPostWritten } from "./wp-post-types";

type Json = Record<string, unknown>;
export type CoreCall = <T>(method: string, route: string, o?: { query?: Record<string, string | number>; body?: unknown }) => Promise<T>;

const field = (v: unknown): string => {
  const o = v as { raw?: string; rendered?: string } | string | undefined;
  return typeof o === "string" ? o : o?.raw ?? o?.rendered ?? "";
};
const written = (p: Json): WpPostWritten => ({ id: Number(p.id), url: String(p.link ?? ""), status: String(p.status ?? "") });
const isGone = (e: unknown) => e instanceof WordPressApiError && (e.status === 404 || e.status === 410);

/** The name a post carries only while it is being made, so that an attempt whose answer was lost is found again. */
export function draftSlug(sourceId: string): string {
  return `claudia-${sourceId.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")}`.slice(0, 190);
}

export async function corePosts(call: CoreCall): Promise<WpPostList> {
  const [posts, categories, settings, index] = await Promise.all([
    call<Json[]>("GET", "/wp/v2/posts", { query: { context: "edit", per_page: 20, status: "publish,future,draft,private", _fields: "id,title,link,status,date,excerpt" } }),
    call<Json[]>("GET", "/wp/v2/categories", { query: { per_page: 50, orderby: "count", order: "desc" } }),
    call<Json>("GET", "/wp/v2/settings"),
    call<Json>("GET", "/"),
  ]);
  let news_url: string | null = null;
  if (settings.show_on_front !== "page") news_url = String(index.home ?? index.url ?? "") || null;
  else if (Number(settings.page_for_posts)) {
    news_url = await call<Json>("GET", `/wp/v2/pages/${Number(settings.page_for_posts)}`).then((p) => String(p.link ?? "") || null, (e) => {
      if (isGone(e)) return null;
      throw e;
    });
  }
  return {
    posts: posts.map((p): WpPostSummary => ({ id: Number(p.id), title: htmlText(field(p.title)), url: String(p.link ?? ""), status: String(p.status ?? ""), date: String(p.date ?? ""), excerpt: htmlText(field(p.excerpt)).slice(0, 200) })),
    categories: categories.map((c) => ({ id: Number(c.id), name: htmlText(String(c.name ?? "")), count: Number(c.count) || 0 })),
    news_url,
  };
}

/**
 * Two steps, so that neither a lost answer nor a retry can publish the same news twice (subscribers may get an email for each):
 * first a hidden draft under a name made from our id, then it goes live under WordPress's own address for its title.
 */
export async function coreAddPost(call: CoreCall, input: WpNewPost, known?: number | null, made?: (id: number) => Promise<void>): Promise<WpPostWritten> {
  let post: Json | null = null;
  if (known) {
    post = await call<Json>("GET", `/wp/v2/posts/${known}`, { query: { context: "edit" } }).catch((e) => {
      if (isGone(e)) return null;
      throw e;
    });
    // The first attempt finished and only its answer was lost (or the owner has touched the post since): leave it as it is.
    if (post && String(post.slug ?? "") !== draftSlug(input.source_id)) return written(post);
  }
  post ??= (await call<Json[]>("GET", "/wp/v2/posts", { query: { context: "edit", slug: draftSlug(input.source_id), status: "draft", per_page: 1 } }))[0] ?? null;
  post ??= await call<Json>("POST", "/wp/v2/posts", {
    body: {
      title: input.title, content: input.content, excerpt: input.excerpt, status: "draft", slug: draftSlug(input.source_id),
      comment_status: "closed", ping_status: "closed", // a small business has nobody to clear comment spam
      ...(input.category_id ? { categories: [input.category_id] } : {}), ...(input.featured_media ? { featured_media: input.featured_media } : {}),
    },
  });
  const id = Number(post.id);
  await made?.(id);
  return written(await call<Json>("POST", `/wp/v2/posts/${id}`, { body: { status: input.status, slug: "" } }));
}

export async function coreSetPostStatus(call: CoreCall, id: number, status: "trash" | "publish" | "draft" | "private"): Promise<WpPostWritten | null> {
  try {
    if (status !== "trash") return written(await call<Json>("POST", `/wp/v2/posts/${id}`, { body: { status } }));
    // Without `force` WordPress moves the post to its bin.
    await call("DELETE", `/wp/v2/posts/${id}`);
    return { id, url: "", status: "trash" };
  } catch (e) {
    if (isGone(e)) return null; // deleted for good, or in the bin already
    throw e;
  }
}
