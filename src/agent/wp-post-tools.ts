// src/agent/wp-post-tools.ts
// News posts on a connected WordPress site: list, write a new one, take one down. Like every wp_* write, nothing reaches the
// site before the owner's ✅. The text of an existing post is edited with wp_read_page / wp_edit_page and the post's id.
import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { WpPostsApi } from "../destinations/wp-post-types";
import type { Change } from "../domain/types";
import { postBlocks } from "../domain/wp-post-content";
import type { ToolKit } from "./tools";
import { WpPhotoSchema, WpSummary } from "./wp-tool-schemas";

export const WpAddPostSchema = z.object({
  ...WpSummary,
  title: z.string().trim().min(1).max(120).describe("Headline, in the site's own language"),
  text: z.string().trim().min(1).max(3000).describe("The whole news text, in the site's own language (one language only). Plain text, no HTML: a blank line between paragraphs, \"## \" before a subheading, \"- \" before each list item."),
  excerpt: z.string().trim().max(300).optional().describe("One sentence for the list of news, in the same language"),
  photos: z.array(WpPhotoSchema.omit({ as_featured: true })).max(6).optional().describe("Photos the owner sent for this news. The first is the post's main photo; the others follow the text."),
  category_id: z.number().int().positive().optional().describe("A fitting category from wp_list_posts; leave it out when none fits"),
  draft: z.boolean().optional().describe("true only when the owner asks for a draft: it waits hidden in WordPress"),
});
export const WpRemovePostSchema = z.object({ ...WpSummary, post_id: z.number().int().positive().describe("An id from wp_list_posts") });

export interface WpToolParts {
  api: <T>(fn: () => Promise<T>) => Promise<T>;
  requireOwner: () => void;
  photoRows: (photos: z.infer<typeof WpPhotoSchema>[], page: null, startPosition: number) => Promise<{ rows: Change[] }>;
  propose: (summary_bg: string, summary_en: string, changes: Change[], extra?: Record<string, unknown>) => Promise<Record<string, unknown>>;
}

export function wpPostTools(wp: WpPostsApi, k: ToolKit, { api, requireOwner, photoRows, propose }: WpToolParts) {
  const listPosts = betaZodTool({
    name: "wp_list_posts",
    description: "The newest news posts (blog posts) of the owner's WordPress site with their ids, the site's post categories, and news_url: the page where visitors see the posts (null = the site has no such page).",
    inputSchema: z.object({}),
    run: () => k.attempt(async () => ({ ...(await api(() => wp.posts())), note: "To correct a post's text or title use wp_read_page and wp_edit_page with its id as page_id." })),
  });

  const addPost = betaZodTool({
    name: "wp_add_post",
    description: "Propose a new news post (blog post) on the owner's WordPress site: news, an event, a new menu, a promotion. Call wp_list_posts first. The owner sees the whole text and it goes live only after ✅; undo takes it down.",
    inputSchema: WpAddPostSchema,
    run: (input) =>
      k.attempt(async () => {
        requireOwner();
        const list = await api(() => wp.posts());
        const twin = list.posts.find((p) => p.status !== "trash" && p.title.trim().toLowerCase() === input.title.toLowerCase());
        if (twin) throw new Error(`The site already has a post named "${twin.title}" (id ${twin.id}, ${twin.status}). Change that one with wp_edit_page, or use another headline if the owner wants a second one.`);
        const category = input.category_id === undefined ? null : list.categories.find((c) => c.id === input.category_id);
        if (category === undefined) throw new Error(`There is no category ${input.category_id}; use an id from wp_list_posts or leave it out.`);
        const photos = input.photos ?? [];
        if (new Set(photos.map((p) => p.media_id)).size !== photos.length) throw new Error("The same photo is listed twice.");
        const { rows } = await photoRows(photos, null, 0);
        const bg = (await k.site()).venue.default_lang === "bg"; // the same rule as the uploaded photo's own alt text
        rows.push({
          position: rows.length, op: "wp_add_post", entity: "wp_page", entity_id: `new:${randomUUID()}`, before: null,
          after: {
            title: input.title, text: input.text, content: postBlocks(input.text, photos.slice(1).map((p) => ({ media_id: p.media_id, alt: bg ? p.alt_bg : p.alt_en }))), excerpt: input.excerpt ?? "",
            category_id: category?.id ?? null, category_name: category?.name ?? "", featured_source: photos[0]?.media_id ?? null, status: input.draft ? "draft" : "publish", listed: list.news_url !== null,
          },
        });
        return propose(input.summary_bg, input.summary_en, rows, { news_url: list.news_url });
      }),
  });

  const removePost = betaZodTool({
    name: "wp_remove_post",
    description: "Propose taking a news post off the WordPress site. WordPress keeps it in its bin for 30 days and undo brings it back.",
    inputSchema: WpRemovePostSchema,
    run: (input) =>
      k.attempt(async () => {
        requireOwner();
        const post = (await api(() => wp.posts())).posts.find((p) => p.id === input.post_id);
        if (!post) throw new Error(`There is no post ${input.post_id} among the newest 20; use an id from wp_list_posts. An older post is removed in WordPress itself (Posts).`);
        if (!["publish", "draft", "private"].includes(post.status)) throw new Error(`"${post.title}" is scheduled in WordPress; the owner changes it there (Posts).`);
        const row: Change = { position: 0, op: "wp_remove_post", entity: "wp_page", entity_id: String(post.id), before: { title: post.title, status: post.status }, after: { title: post.title, status: "trash" } };
        return propose(input.summary_bg, input.summary_en, [row]);
      }),
  });

  return [listPosts, addPost, removePost];
}
