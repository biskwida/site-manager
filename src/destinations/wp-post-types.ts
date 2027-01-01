// src/destinations/wp-post-types.ts
// News posts (WordPress "posts", as opposed to pages), the same shape over the plugin and over core REST.
export interface WpPostSummary { id: number; title: string; url: string; status: string; date: string; excerpt: string }
export interface WpPostList {
  posts: WpPostSummary[];
  categories: { id: number; name: string; count: number }[];
  /** The page where visitors see the list of posts; null = the site shows posts nowhere by itself, each one only has its own address. */
  news_url: string | null;
}
export interface WpNewPost {
  /** Our id of the post; a second call with the same one never makes a second post. */
  source_id: string;
  title: string;
  content: string;
  excerpt: string;
  category_id: number | null;
  featured_media: number | null;
  /** publish = visible at once; draft = only in the WordPress admin. */
  status: "publish" | "draft";
}
export interface WpPostWritten { id: number; url: string; status: string }

/** What the news-post tools and the push adapter need; both WordPress clients have it. */
export interface WpPostsApi {
  posts(): Promise<WpPostList>;
  /** `known`: the post an earlier, interrupted attempt already made. `made` is called with the id as soon as the post exists, before it goes live. */
  addPost(input: WpNewPost, known?: number | null, made?: (id: number) => Promise<void>): Promise<WpPostWritten>;
  /** "trash" takes a post off the site (WordPress keeps it in its bin); any other status brings it back. Null when the post is gone. */
  setPostStatus(id: number, status: "trash" | "publish" | "draft" | "private"): Promise<WpPostWritten | null>;
}
