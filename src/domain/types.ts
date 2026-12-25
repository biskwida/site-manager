/** The site's two languages, and the two that have hand-written bot texts (src/bot/copy.ts). */
export type Lang = "bg" | "en";
export const LANGS: readonly Lang[] = ["bg", "en"];

/**
 * The language a member chats in: a lower-case ISO 639-1 code ("bg", "en", "de", "el", …), the language of their last message
 * that showed one. Texts with a Bulgarian and an English version use baseLang(chat) (src/domain/format.ts).
 */
export type ChatLang = string;
/** venue_members.lang has the same check (supabase/schema.sql). */
export function isChatLang(s: unknown): s is ChatLang {
  return typeof s === "string" && /^[a-z]{2}$/.test(s);
}

import type { WizardDraft } from "../wizard/schema";

export type Weekday = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";
export const WEEKDAYS: readonly Weekday[] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

/** "HH:MM" 24-hour wall-clock times in the venue's zone. */
export interface DayHours {
  open: string;
  close: string;
}
/** null = closed that day. */
export type WeekHours = Record<Weekday, DayHours | null>;

export interface Holiday {
  id: string;
  venue_id: string;
  /** YYYY-MM-DD in the venue's zone. */
  date: string;
  note_bg: string;
  note_en: string;
}

export type TemplateId = "classic" | "nocturne" | "lumen" | "furna" | "mehana" | "kvartal" | "crema";
// Newest designs first: this order drives the wizard chooser, the Look step and the dashboard template menu.
export const TEMPLATE_IDS: readonly TemplateId[] = ["crema", "furna", "mehana", "kvartal", "classic", "nocturne", "lumen"];
export type BusinessType = "cafe" | "bar" | "restaurant";
export const BUSINESS_TYPES: readonly BusinessType[] = ["cafe", "bar", "restaurant"];
export type VenueStatus = "draft" | "live";
/**
 * What the venue's website is. claudia = the hosted /<slug> or a template deploy that we build and run; own = a site built and hosted
 * elsewhere (site_url) that reads our feed; none = no website of its own (social media only): no deploy, and /<slug> shows the default template with what data exists.
 */
export type SiteMode = "claudia" | "own" | "none";
export const SITE_MODES: readonly SiteMode[] = ["claudia", "own", "none"];
/**
 * How the venue was made. operator = by us (venue:create, the demo, seeds; the default, and every venue before this column), wizard =
 * published from the website wizard, start = created by the owner on /start (paths B and C), chat = built by the owner in the chat
 * (src/builder). Self-serve own sites ("start") never redirect visitors off our domain (see ownSiteRedirect).
 */
export type CreatedVia = "operator" | "wizard" | "start" | "chat";
export const CREATED_VIA: readonly CreatedVia[] = ["operator", "wizard", "start", "chat"];

/** Billing plans (2026-10-19): admin = website changes, social = social media, comments and boosts, both = everything. */
export type Plan = "admin" | "social" | "both";
export const PLAN_IDS: readonly Plan[] = ["admin", "social", "both"];
/** trialing = in the free trial (or in a Stripe trial); active = paying; past_due = a payment failed; paused = no new owner changes; canceled = the subscription ended. */
export type BillingStatus = "trialing" | "active" | "past_due" | "paused" | "canceled";
export const BILLING_STATUSES: readonly BillingStatus[] = ["trialing", "active", "past_due", "paused", "canceled"];
/** Which trial reminder has gone out: 3 days before the end ("soon"), or after it ended ("ended"). */
export type TrialReminder = "soon" | "ended";

/** Server-only billing columns of a venue (supabase/migrations/2026-10-19-billing.sql). Never in PublicVenue, never granted to anon. */
export interface VenueBilling {
  /** null = not chosen yet (a venue in its free trial). */
  plan: Plan | null;
  /** null = billing never touched this venue (it was made while BILLING_ENABLED was off). */
  billing_status: BillingStatus | null;
  trial_started_at: string | null;
  trial_ends_at: string | null;
  /** ISO of the first failed payment of the current run of failures; cleared when a payment succeeds. */
  past_due_since: string | null;
  stripe_customer_id: string | null;
  stripe_subscription_id: string | null;
  trial_reminder_sent: TrialReminder | null;
  /** The 199 € website setup was paid in Checkout. Never turned back to false. */
  website_fee_paid: boolean;
}
/** What an own-site venue's website is built with (asked at onboarding; picks how the website step of the checklist connects it). */
export type SitePlatform = "wordpress" | "wix" | "squarespace" | "shopify" | "other" | "unknown";
export const SITE_PLATFORMS: readonly SitePlatform[] = ["wordpress", "wix", "squarespace", "shopify", "other", "unknown"];
export type DeployStatus = "pending" | "building" | "ready" | "error";
export interface DeployInfo {
  provider: "vercel" | "fake";
  project_id: string;
  deployment_id: string;
  /** Real production URL from the provider, with https://; null until the first deployment is ready. */
  url: string | null;
  status: DeployStatus;
  /** Short, secret-free. */
  error: string | null;
  /** Template that was deployed. */
  template: TemplateId;
  /** ISO; set on every status transition (pollDeployments measures its 20-minute timeout from it). */
  updated_at: string;
  /** Optional custom domain attached to the provider project (Task 11); absent or null when none. */
  custom_domain?: string | null;
  /** Whether the provider confirmed the DNS records for custom_domain at the last connect/check; absent or null when no domain. */
  domain_verified?: boolean | null;
}
/** Moved here from src/server/site.ts (which re-exports it) so templates can import it. */
export interface DraftInfo {
  id: string;
  status: string;
  summary_bg: string;
  summary_en: string;
  preview_bg: string;
  preview_en: string;
  /** The admin key the preview link carried; the banner's Apply/Reject calls use it. */
  key: string;
}

export interface Venue extends VenueBilling {
  id: string;
  slug: string;
  name: string;
  tagline_bg: string;
  tagline_en: string;
  about_bg: string;
  about_en: string;
  address: string;
  phone: string;
  maps_url: string;
  instagram: string;
  cover_media_id: string | null;
  logo_media_id: string | null;
  hours: WeekHours;
  /** Change sets the owner may apply per calendar month in `tz` (src/domain/limits.ts); null = unlimited. Server-only. */
  change_limit: number | null;
  /** Comment replies (2026-10-15). Server-only, never in the public feed. */
  comment_mode: CommentMode;
  /** Automatic replies (src/social/comments-auto.ts): the level the owner chose. "off" unless they turned it on. */
  comment_auto: CommentAuto;
  /** 0–23, the venue's local hour for the daily digest. */
  comment_digest_hour: number;
  /** Comment actions (replies + moderations) per calendar month; null = unlimited. Default 300. */
  comment_limit: number | null;
  /** ISO of the last digest sent (or skipped for lack of comments); one per local day. */
  last_comment_digest_at: string | null;
  /** Legacy (unused since 2026-12-20): restyled pictures are now always labelled as AI-made, whatever this says. Server-only; null in the DB = off. */
  ai_label: boolean;
  /** Weekly post ideas (src/social/post-ideas): false = the owner turned them off. Server-only; null in the DB = on. */
  post_ideas: boolean;
  /** ISO of the last weekly post ideas (one per local week). Server-only. */
  last_post_ideas_at: string | null;
  /** Campaign proposals around holidays (src/campaigns): false = the owner turned them off. Server-only; null in the DB = on. */
  campaigns: boolean;
  tz: string;
  default_lang: Lang;
  theme: Theme;
  template: TemplateId;
  business_type: BusinessType;
  status: VenueStatus;
  deploy: DeployInfo | null;
  /** The wizard's unpublished form; null for every live venue. */
  wizard_draft: WizardDraft | null;
  /** Server-only: photos the owner may import from their Instagram (wizard drafts; cleared on publish). Never in the public feed. */
  instagram_import: InstagramImport | null;
  /**
   * The venue's own site, built and hosted outside Site Manager (https only), which reads our public feed. null = the hosted
   * /<slug> or a template deploy, as before. When set, no provider project is ever created and the dashboard links here.
   * Not in the public feed.
   */
  site_url: string | null;
  /** Server-only (never in the public feed). Replaces the old implicit rule "site_url set = own site"; site_url is only the address of an own site. */
  site_mode: SiteMode;
  /** Server-only (never in the public feed). What an own-site venue's site is built with; null = not asked (every other venue). */
  site_platform: SitePlatform | null;
  /** Server-only (never in the public feed). */
  created_via: CreatedVia;
  /**
   * Server-only (never in the public feed). ISO of the moment a site became a PREVIEW: shown with a preview bar, kept out of search
   * engines, limited to a few changes and taken down after PREVIEW_DAYS (src/billing/preview.ts). null = a normal site. Set when a
   * site is built in the chat; cleared when the owner pays or the operator puts it live.
   */
  preview_since: string | null;
  /** Server-only. Which preview reminder has gone out ("soon" = it ends in a few days, "ended" = it is over); null = none yet. */
  preview_reminder_sent: TrialReminder | null;
  /**
   * Server-only. ISO of the moment the owner was warned that the ended, unpaid preview will be deleted (src/billing/preview-delete.ts);
   * the venue is deleted no sooner than PREVIEW_DELETE_WARN_DAYS after it. null = no warning stands (none sent, or the venue came back to
   * life). Only written by the deletion job and /live, never when a preview starts or ends: a warning counts only for the preview it
   * was made in (previewDeleteWarning reads it that way), and the app works before the column exists.
   */
  preview_delete_warned_at: string | null;
  created_at: string;
}

/** One image the owner can pick (a single-image post or one image of a carousel), as read once from the Instagram API. */
export interface InstagramCandidate {
  id: string;
  /** Instagram CDN URL (https, *.cdninstagram.com or *.fbcdn.net); the import route fetches only these stored URLs. */
  url: string;
  thumb: string;
  /** At most 280 characters. */
  caption: string;
  /** https://www.instagram.com/... or "". */
  permalink: string;
  /** ISO timestamp or "". */
  taken_at: string;
}
export interface InstagramImport {
  fetched_at: string;
  username?: string;
  items: InstagramCandidate[];
}

export interface Category {
  id: string;
  venue_id: string;
  name_bg: string;
  name_en: string;
  position: number;
  active: boolean;
}

export interface Item {
  id: string;
  venue_id: string;
  category_id: string;
  name_bg: string;
  name_en: string;
  desc_bg: string;
  desc_en: string;
  price_eur: number;
  allergens: number[];
  image_media_id: string | null;
  sold_out_until: string | null;
  is_special: boolean;
  special_expires_at: string | null;
  position: number;
  active: boolean;
  created_at: string;
  updated_at: string;
}

export interface Announcement {
  id: string;
  venue_id: string;
  text_bg: string;
  text_en: string;
  expires_at: string | null;
  created_at: string;
}

export interface Media {
  id: string;
  venue_id: string;
  storage_path: string;
  public_url: string;
  is_gallery: boolean;
  position: number;
  created_at: string;
}

export const SITE_TEXT_KEYS = ["welcome", "footer_note"] as const;
export type SiteTextKey = (typeof SITE_TEXT_KEYS)[number];
export const VENUE_TEXT_KEYS = ["tagline", "about", "address", "phone", "maps_url", "instagram"] as const;
export type VenueTextKey = (typeof VENUE_TEXT_KEYS)[number];
export type TextKey = SiteTextKey | VenueTextKey;
/** Single-language keys: the agent passes the same value as text_bg and text_en; only text_bg is stored. */
export const MONO_TEXT_KEYS: readonly TextKey[] = ["address", "phone", "maps_url", "instagram"];

export interface SiteText {
  venue_id: string;
  key: SiteTextKey;
  text_bg: string;
  text_en: string;
}

/** Everything the public site, the preview and the agent need for one venue. */
export interface SiteState {
  venue: Venue;
  categories: Category[];
  items: Item[];
  holidays: Holiday[];
  announcements: Announcement[];
  media: Media[];
  texts: SiteText[];
}

export interface NewItemInput {
  category_id: string;
  name_bg: string;
  name_en: string;
  desc_bg: string;
  desc_en: string;
  price_eur: number;
  allergens: number[];
  is_special: boolean;
  special_expires_at: string | null;
  image_media_id?: string | null;
}
export type ItemPatch = Partial<Pick<Item, "category_id" | "name_bg" | "name_en" | "desc_bg" | "desc_en" | "price_eur" | "allergens" | "position">>;

/**
 * The venue's colours, as lower-case #rrggbb. `background` absent or null is the design's own page colour; when set, templates
 * paint the page with it and pick light or dark text by its luminance (src/domain/color.ts inkFor).
 */
export interface Theme {
  accent: string;
  background?: string | null;
}

export type ChangeOp =
  | { op: "set_price"; item_id: string; price_eur: number }
  | { op: "set_sold_out"; item_id: string; until: string | null }
  | { op: "add_item"; item: NewItemInput; id?: string }
  | { op: "update_item"; item_id: string; patch: ItemPatch }
  | { op: "remove_item"; item_id: string }
  | { op: "set_item_image"; item_id: string; media_id: string | null }
  | { op: "set_cover_image"; media_id: string | null }
  | { op: "set_logo_image"; media_id: string | null }
  | { op: "add_gallery_image"; media_id: string }
  | { op: "remove_gallery_image"; media_id: string }
  | { op: "set_hours"; hours: WeekHours }
  | { op: "add_holiday"; date: string; note_bg: string; note_en: string; id?: string }
  | { op: "remove_holiday"; holiday_id: string }
  | { op: "add_announcement"; text_bg: string; text_en: string; expires_at: string | null; id?: string }
  | { op: "remove_announcement"; announcement_id: string }
  | { op: "set_text"; key: TextKey; text_bg: string; text_en: string }
  | { op: "set_theme"; accent?: string; background?: string | null }
  | { op: "set_comment_mode"; mode: CommentMode; digest_hour?: number; auto?: CommentAuto };
export type OpName = ChangeOp["op"];
export const OP_NAMES: readonly OpName[] = [
  "set_price", "set_sold_out", "add_item", "update_item", "remove_item", "set_item_image", "set_cover_image", "set_logo_image",
  "add_gallery_image", "remove_gallery_image", "set_hours", "add_holiday", "remove_holiday", "add_announcement", "remove_announcement",
  "set_text", "set_theme", "set_comment_mode",
];

export type Entity = "venue" | "category" | "item" | "holiday" | "announcement" | "media" | "site_text" | WpEntity | ShopifyEntity | SocialEntity | BoostEntity;
export type Row = Record<string, unknown>;

/**
 * One entity write. `before`/`after` are patches (the touched keys only) for updates,
 * `before: null` + full row for inserts, full row + `after: null` for deletes.
 * Undo swaps them. For `site_text`, entity_id is the text key.
 */
export interface Change {
  position: number;
  /** "restore": a row of a backup restore (src/backup/snapshot.ts) that no chat op writes (a category, a photo row, the venue name). */
  op: OpName | WpOpName | ShopifyOpName | SocialOpName | BoostOpName | "restore";
  entity: Entity;
  entity_id: string;
  before: Row | null;
  after: Row | null;
}

/** "comment": made by the comment poller or reply_to_comments; sent to every owner, 24 h TTL, outside the monthly change limit. */
/** "campaign": the site part of a campaign and each of its scheduled posts (src/campaigns). */
/** "video": a turn started by a video the owner sent. "idea": a weekly post idea Claudia proposed on her own (src/social/post-ideas). */
export type ChangeSource = "text" | "voice" | "photo" | "dashboard" | "auto" | "undo" | "comment" | "restore" | "season" | "idea" | "video" | "campaign";
export type ChangeSetStatus = "proposed" | "scheduled" | "applied" | "rejected" | "expired" | "cancelled" | "reverted";

export interface ChangeSet {
  id: string;
  venue_id: string;
  chat_ref: string | null;
  summary_bg: string;
  summary_en: string;
  preview_bg: string;
  preview_en: string;
  source: ChangeSource;
  status: ChangeSetStatus;
  apply_at: string | null;
  reminded_at: string | null;
  decided_at: string | null;
  applied_at: string | null;
  reverted_by: string | null;
  /** For source "undo": the set this one reverts. */
  undoes_id: string | null;
  /** The proposal message on the owner's channel (Telegram message id as text; Meta ids as given). */
  message_ref: string | null;
  /** Comment sets: one proposal message per owner chat, `{ "<chat_ref>": "<message_ref>" }`; chat_ref/message_ref keep the first owner. */
  proposal_refs: Record<string, string> | null;
  created_at: string;
  changes: Change[];
}

export type Role = "owner" | "staff";
export interface Member {
  venue_id: string;
  /** "<channel>:<id>", see src/channels/ref.ts. */
  chat_ref: string;
  role: Role;
  lang: ChatLang;
  /** Last inbound message from this member; Meta channels may only be messaged proactively within 24 h of it. */
  last_seen_at: string | null;
  created_at: string;
}

export interface ConversationTurn {
  at: string;
  owner: string;
  agent: string;
  outcome?: string;
  /** Photos this turn is about (stored media ids). */
  media_ids?: string[];
  /** Photos sent without instructions, held for the owner's next message. */
  waiting?: boolean;
}
export interface Conversation {
  turns: ConversationTurn[];
  /** Set by the ✏️ Change button: the next message corrects this proposal. */
  correction_for: string | null;
  updated_at: string;
}

// --- WordPress write channel (integrations track, appended 2026-10-10) ---
/** Ops produced by the WordPress tools (src/agent/wp-tools.ts) from live WordPress data; never by planChange. */
export type WpOpName = "wp_edit_page" | "wp_upload_photo" | "wp_set_option" | "wp_edit_menu" | "wp_edit_product";
export const WP_OP_NAMES: readonly WpOpName[] = ["wp_edit_page", "wp_upload_photo", "wp_set_option", "wp_edit_menu", "wp_edit_product"];
/** Entities that live on the owner's WordPress site, not in our database: the store applies them as no-ops and the destination push writes them. */
export type WpEntity = "wp_page" | "wp_media" | "wp_option" | "wp_menu" | "wp_product";
export const WP_ENTITIES: readonly WpEntity[] = ["wp_page", "wp_media", "wp_option", "wp_menu", "wp_product"];
export function isWpEntity(e: string): e is WpEntity {
  return (WP_ENTITIES as readonly string[]).includes(e);
}

// --- Shopify write channel (appended 2026-11-20) ---
/** Ops produced by the Shopify tools (src/agent/shopify-tools.ts) from live store data; never by planChange. */
export type ShopifyOpName = "shopify_edit_product" | "shopify_edit_page" | "shopify_add_product" | "shopify_set_stock" | "shopify_ship_order" | "shopify_promo";
export const SHOPIFY_OP_NAMES: readonly ShopifyOpName[] = ["shopify_edit_product", "shopify_edit_page", "shopify_add_product", "shopify_set_stock", "shopify_ship_order", "shopify_promo"];
/** Entities that live in the owner's Shopify store: the store applies them as no-ops and the destination push writes them. entity_id is Shopify's global id (gid://shopify/Product/1); a product or discount that does not exist yet (shopify_add_product, shopify_promo) has a local id "new:<uuid>" and its Shopify id is in the push result. */
export type ShopifyEntity = "shopify_product" | "shopify_page" | "shopify_order" | "shopify_discount";
export const SHOPIFY_ENTITIES: readonly ShopifyEntity[] = ["shopify_product", "shopify_page", "shopify_order", "shopify_discount"];
export function isShopifyEntity(e: string): e is ShopifyEntity {
  return (SHOPIFY_ENTITIES as readonly string[]).includes(e);
}
/** An order marked as shipped: Shopify has emailed the customer, so there is nothing to put back. Such a set is never undone. */
export function cannotUndo(changes: readonly Pick<Change, "op">[]): boolean {
  return changes.some((c) => c.op === "shopify_ship_order");
}

// --- Social posting (social track, appended 2026-10-11) and comment replies (2026-10-15) ---
/** Ops produced by the social tools (src/agent/social-tools.ts, src/agent/comment-tools.ts) and the comment poller; never by planChange. */
export type SocialOpName = "social_post" | "social_reply" | "social_moderate";
/** Entities that live on Facebook/Instagram: the store applies them as no-ops, the destinations publish them. */
export type SocialEntity = "social_post" | "social_reply" | "social_moderate";
export const SOCIAL_ENTITIES: readonly SocialEntity[] = ["social_post", "social_reply", "social_moderate"];
export function isSocialEntity(e: string): e is SocialEntity {
  return (SOCIAL_ENTITIES as readonly string[]).includes(e);
}
export type SocialTarget = "facebook_post" | "facebook_story" | "instagram_post" | "instagram_story";
export const SOCIAL_TARGETS: readonly SocialTarget[] = ["facebook_post", "facebook_story", "instagram_post", "instagram_story"];
/** `after` of a social_post row (entity_id = our media id); undo swaps it into `before`. */
export interface SocialPostRow {
  media_id: string;
  image_url: string;
  caption: string;
  targets: SocialTarget[];
  /** Instagram feed only: a padded JPEG copy (our storage) when the photo is outside 4:5..1.91:1. */
  ig_feed_image_url?: string;
  ig_feed_ratio?: "4:5" | "1.91:1";
  /** Stories (Instagram and Facebook): a 1080×1920 JPEG copy (our storage, https) with the whole photo on the café's colour. Absent when the photo is already 9:16, when none could be made, and on older rows: the story then publishes `image_url`. */
  story_image_url?: string;
  /** True only for a restyled picture (storage path under `/restyle/`), always: Instagram then gets `is_ai_generated: true`, and the caption already carries the "made with AI" suffix. Absent otherwise. */
  ai_generated?: boolean;
  /** A video the owner sent (2026-12-17): `image_url` is the video's address; Instagram gets a Reel (post) or a video story, Facebook a video post. Absent for photos. */
  video?: boolean;
}
/** Entities that live outside our database (the owner's WordPress site, Shopify store, Facebook, Instagram): applied as no-ops, written by destination pushes. */
export function isExternalEntity(e: string): e is WpEntity | ShopifyEntity | SocialEntity {
  return isWpEntity(e) || isShopifyEntity(e) || isSocialEntity(e);
}

// --- Comment replies (2026-10-15) ---
export type CommentNetwork = "facebook" | "instagram" | "google";
/** The networks that Meta's Graph API serves: the functions that talk to Meta take this, so the compiler decides what Google does there. */
export type MetaNetwork = "facebook" | "instagram";
/** The one display name per network (previews, sync lines, dashboard). */
export const NETWORK_NAMES: Readonly<Record<CommentNetwork, string>> = { facebook: "Facebook", instagram: "Instagram", google: "Google" };
/** How the owner hears about new comments: one proposal each, one digest a day, or only on the dashboard. */
export type CommentMode = "each" | "digest" | "off";
export const COMMENT_MODES: readonly CommentMode[] = ["each", "digest", "off"];
/** Which comments are answered without asking the owner; each level includes the ones before it (src/social/comments-auto.ts). */
export type CommentAuto = "off" | "thanks" | "facts" | "most";
export const COMMENT_AUTO: readonly CommentAuto[] = ["off", "thanks", "facts", "most"];
export type ModerateAction = "hide" | "unhide" | "delete";
/** `after` of a social_reply row (entity_id = Meta's comment id); undo swaps it into `before` and the adapter deletes the reply. */
export interface SocialReplyRow {
  network: CommentNetwork;
  comment_id: string;
  post_ref: string;
  /** A reply inside a thread: the comment it hangs under. The answer is posted under the thread's top-level comment. */
  parent_id?: string;
  author_name: string;
  comment_text: string;
  reply_text: string;
  permalink?: string;
  /** Stars, 1-5: Google review rows only. */
  rating?: number;
  /** Posted without the owner's approval (src/social/comments-auto.ts). */
  auto?: true;
}
/** `after` of a social_moderate row (entity_id = Meta's comment id). Undo of hide un-hides; a delete cannot be undone. */
export interface SocialModerateRow {
  network: CommentNetwork;
  comment_id: string;
  author_name: string;
  comment_text: string;
  action: ModerateAction;
}

// --- Boost proposals (2026-10-18, docs/superpowers/plans/2026-10-18-boost-proposals.md) ---
/**
 * The ad plan propose_boost makes for one post (src/agent/boost-tools.ts); never by planChange. Phase 1 only records it: the plan
 * lives in the change row itself, so applying it writes nothing, pushes nothing and calls nobody, and its undo removes the record.
 */
export type BoostOpName = "boost_plan";
export type BoostEntity = "boost_plan";
/** An entity whose whole content is its change row (a saved plan): applied as a no-op, never pushed to a destination. */
export function isRecordOnlyEntity(e: string): e is BoostEntity {
  return e === "boost_plan";
}
/** A set made only of saved ad plans (not their undo): ✅ saves it, so it is asked and confirmed as "save", never "apply". */
export function isBoostPlanSet(changes: readonly Pick<Change, "op" | "after">[]): boolean {
  return changes.length > 0 && changes.every((c) => c.op === "boost_plan" && c.after !== null);
}
/** The undo of saved ad plans: every row is boost_plan with after null. ✅ on it removes the plan, so it never says "applied". */
export function isBoostPlanUndoSet(changes: readonly Pick<Change, "op" | "after">[]): boolean {
  return changes.length > 0 && changes.every((c) => c.op === "boost_plan" && c.after === null);
}
/** One reason in a plan: a fact (the café's own data, OpenStreetMap or Meta), a hypothesis, or an input that is missing. */
export interface BoostReasonRow {
  kind: "fact" | "hypothesis" | "missing";
  bg: string;
  en: string;
}
/**
 * What the owner set by hand, field by field (src/boost/plan.ts reads it). A field that is absent is Claudia's analysis; null in
 * `ageMax` means "65+", null in `schedule` means every day, all day. Kept in the plan so a later change keeps every earlier choice.
 */
export interface BoostOwnerChoices {
  radiusKm?: number;
  place?: string;
  ageMin?: number;
  ageMax?: number | null;
  gender?: "all" | "women" | "men";
  audience?: string;
  schedule?: { days: Weekday[]; from: string; to: string } | null;
  budgetEur?: number;
  days?: number;
  goal?: "reach" | "profile_visits" | "website_visits";
  placements?: "automatic" | "instagram" | "facebook";
  variant?: "default" | "morning" | "weekend";
}
/** The plan as src/boost/plan.ts makes it (BoostPlan), restated here: src/domain goes into every venue's site and must not import it. */
export interface BoostPlanData {
  variant: "default" | "morning" | "weekend";
  radiusKm: number;
  /** The centre of the radius when the owner named another place; null = the business itself. */
  place: string | null;
  /** The hard minimum age: the owner's, else 18. */
  ageMin: number;
  /** The owner's maximum age; null = none (65+). */
  ageMax: number | null;
  /** The analysis' age range, only a suggestion to Meta; null when the owner set an age bound or the followers show no concentration. Rows saved before this field read as null. */
  suggestedAge: { min: number; max: number | null } | null;
  /** A suggestion to Meta. */
  gender: "all" | "women" | "men";
  /** The owner's own words about who the customers are, as written; null when they said nothing. */
  audience: string | null;
  /** null = every day, all day. */
  schedule: null | { days: Weekday[]; from: string; to: string };
  budgetEur: number;
  days: number;
  placements: "automatic" | "instagram" | "facebook";
  goal: "reach" | "profile_visits" | "website_visits";
  reasons: BoostReasonRow[];
  /** What the owner set; drives the carry-over of earlier choices and the "your choice" marks. */
  owner: BoostOwnerChoices;
}
/** `after` of a boost_plan row (entity_id = a new id); undo swaps it into `before`. */
export interface BoostPlanRow {
  plan: BoostPlanData;
  /** Meta's id of the published post (Instagram media id or Facebook post id); null for a photo that is not published yet. */
  post_ref: string | null;
  permalink: string | null;
  /** Our media id when the post is a photo the owner sent (or the photo of a post Claudia published). */
  media_id: string | null;
  caption: string;
  /** The picture shown above the proposal; null when there is none. */
  image_url: string | null;
  /** The café's pin, the centre of the radius; null when its address was not found on the map. */
  lat: number | null;
  lng: number | null;
  /** The name of what the radius is around: the business's name, or the owner's place. Absent on rows saved before it existed. */
  place_label: string;
  /** Nominatim's name for the owner's place, so the preview can show which place was found; null when there is no owner place or no name. Absent on older rows. */
  place_display: string | null;
}
