// src/destinations/wp-post-push.ts
// Writes approved news-post changes to WordPress: a new post, its undo (to WordPress's bin), a post taken down and its undo.
import type { Change } from "../domain/types";
import type { PushContext } from "./types";
import type { WpPostsApi } from "./wp-post-types";

type Pushed = Record<string, unknown>;

/** The WordPress id an earlier push stored for a post that had only our own id ("new:<uuid>"). */
export function postIdIn(results: Pushed[], sourceId: string): number | null {
  for (const r of results) for (const p of (Array.isArray(r.pushed) ? r.pushed : []) as Pushed[]) if (p.entity === "wp_post" && p.source_id === sourceId && typeof p.id === "number") return p.id;
  return null;
}

export async function pushAddedPost(client: WpPostsApi, c: Change, ctx: Pick<PushContext, "prior" | "resultsOf" | "checkpoint" | "changeSet">, uploaded: Map<string, { id: number; url: string }>, resolve: (s: string) => string, pushed: Pushed[]): Promise<Pushed> {
  const a = c.after;
  if (!a) {
    const set = ctx.changeSet.undoes_id;
    const id = set && ctx.resultsOf ? postIdIn(await ctx.resultsOf(set), c.entity_id) : null;
    if (id === null) return { entity: "wp_post", source_id: c.entity_id, removed: false }; // it never reached the site
    const r = await client.setPostStatus(id, "trash");
    return { entity: "wp_post", source_id: c.entity_id, id, removed: r !== null };
  }
  const made = (id: number): Pushed => ({ entity: "wp_post", source_id: c.entity_id, id });
  const r = await client.addPost(
    {
      source_id: c.entity_id, title: String(a.title ?? ""), content: resolve(String(a.content ?? "")), excerpt: String(a.excerpt ?? ""),
      category_id: typeof a.category_id === "number" ? a.category_id : null,
      featured_media: typeof a.featured_source === "string" ? uploaded.get(a.featured_source)?.id ?? null : null,
      status: a.status === "draft" ? "draft" : "publish",
    },
    postIdIn(ctx.prior ?? [], c.entity_id),
    async (id) => ctx.checkpoint?.({ pushed: [...pushed, made(id)] }),
  );
  return { ...made(r.id), url: r.url, status: r.status };
}

export async function pushPostStatus(client: WpPostsApi, c: Change): Promise<Pushed> {
  const status = String(c.after?.status ?? "") as Parameters<WpPostsApi["setPostStatus"]>[1];
  const r = await client.setPostStatus(Number(c.entity_id), status);
  return { entity: "wp_post_status", id: Number(c.entity_id), status: r?.status ?? "gone" };
}

/** The public address of a post this push put live, for the owner's confirmation. */
export function publishedPostUrl(result: Pushed | null | undefined): string | null {
  const p = (Array.isArray(result?.pushed) ? (result.pushed as Pushed[]) : []).find((x) => x.entity === "wp_post" && x.status === "publish" && typeof x.url === "string" && x.url);
  if (!p) return null;
  try {
    return decodeURI(String(p.url)); // a Bulgarian headline gives a Bulgarian address: show the letters, not %d0%b5
  } catch {
    return String(p.url);
  }
}
