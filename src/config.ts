// src/config.ts
// Server-only: never import from app/ client components or src/i18n.
import { resolveAppHost } from "./server/host";
import { parseOpsChats } from "./ops/notify";

export type Effort = "low" | "medium" | "high";

export interface Config {
  anthropicApiKey: string;
  agentModel: string;
  agentEffort: Effort;
  /** Small model for comment reply drafts (COMMENT_DRAFT_MODEL); one short call per comment. */
  commentDraftModel: string;
  /** Model for the weekly post ideas (POST_IDEAS_MODEL, src/social/post-ideas); one call per venue a week. */
  postIdeasModel: string;
  /** Model that writes a campaign (CAMPAIGN_MODEL, src/campaigns/writer.ts); one call per venue and date. */
  campaignModel: string;
  /**
   * Who gets the weekly post ideas and campaigns (PROACTIVE_VENUES): "all", or the slugs of a trial. Empty = nobody, so a deploy alone
   * never starts messages to customers.
   */
  proactiveVenues: "all" | string[];
  /**
   * Small model that names the language of an owner's message and of a customer's comment (LANG_CLASSIFY_MODEL, src/bot/lang-classify.ts).
   * For an owner it is asked first about Latin-only text of four words or more, and about Cyrillic without a marker letter of four
   * words or more from a member not stored as Bulgarian; the letters (the English word list for Latin text) are only the fallback. For
   * a comment (src/social/comments-draft.ts) it is asked about Latin text of two words or more, and English is the fallback. One
   * five-token call on at most 300 characters, thinking off (claude-haiku-5-5 accepts that), 3 s limit, no retries.
   */
  langClassifyModel: string;
  /** Small model that translates Claudia's fixed texts into a conversation language other than Bulgarian or English (TRANSLATE_MODEL, src/bot/translate.ts), cached per text in the translations table. */
  translateModel: string;
  telegramToken: string;
  telegramWebhookSecret: string;
  /** Any OpenAI-compatible transcription endpoint; Groq free tier by default. */
  sttApiKey: string | null;
  sttBaseUrl: string;
  /**
   * A Whisper model that answers verbose_json with the language it heard (whisper-large-v3, whisper-large-v3-turbo or whisper-1): the
   * owner may speak any language and that label tells which (src/bot/voice.ts). OpenAI's gpt-4o transcribe models answer json only and
   * are not supported: every voice note would fail.
   */
  sttModel: string;
  supabaseUrl: string;
  supabaseAnonKey: string;
  supabaseServiceKey: string;
  publicBaseUrl: string;
  tickSecret: string;
  demoVenueSlug: string;
  /** Vercel token scoped to the team that hosts the venue sites; null disables real deploys (FakeDeployer). */
  vercelToken: string | null;
  vercelTeamId: string | null;
  /** Salt for hashed IPs in rate-limit keys. */
  rateSalt: string;
  maxSitesPerDay: number;
  /** For https://t.me/<bot>?start=<code> links on the wizard's done page. */
  telegramBotUsername: string | null;
  /**
   * TELEGRAM_OLD_BOT_TOKEN: the bot Claudia used before her own @handle (@restaurant_site_manager_bot). Its webhook points at
   * /api/telegram-moved, which tells anyone who writes there to open the new bot (src/server/telegram-moved.ts). null = route off.
   */
  telegramOldBotToken: string | null;
  /**
   * CHAT_BUILDER_ENABLED (default false): a chat with no venue can build a site by answering questions (src/builder): it opens
   * t.me/<bot>?start=NEW or writes /new. Off = such a chat gets the no-access line, as before. Turn it on only after
   * supabase/migrations/2026-12-20-chat-built-sites.sql is applied (the publish writes created_via 'chat').
   */
  chatBuilderEnabled: boolean;
  /**
   * CHAT_BUILDER_ASK_PART (default true): the builder first asks "a website, social media or both"; social media only creates a venue
   * without a website. false = every build is a website and the question is not asked.
   */
  chatBuilderAskPart: boolean;
  /**
   * CHAT_BUILDER_SORT_MODEL (default claude-haiku-5-5): the small model that files each message of a chat build under the question it
   * really answers (src/builder/sort.ts): a correction of an earlier answer, an answer to a later question, several at once.
   */
  chatBuilderSortModel: string;
  /** MODERATION_MODEL: the small model that reads a new site's name and texts before it is published (src/server/moderation.ts). */
  moderationModel: string;
  /**
   * CHAT_BUILDER_PREVIEW (default true): a website built in the chat starts as a PREVIEW (src/billing/preview.ts): a "Preview" bar on
   * the page, hidden from search engines, PREVIEW_CHANGE_LIMIT changes, taken down after PREVIEW_DAYS. It becomes a normal site when the
   * owner pays, or with `npm run venue:set -- --slug <slug> --preview off`. false = such sites are normal from the start.
   * Sites from the web wizard follow it too while billing is off (webPreview).
   */
  chatBuilderPreview: boolean;
  /**
   * PREVIEW_AUTO_DELETE (default true): a preview that ended and stayed unpaid and unused is deleted for good PREVIEW_DELETE_DAYS after
   * its end, with a warning to the owner's chat PREVIEW_DELETE_WARN_DAYS before (src/billing/preview-delete.ts). false = nothing is
   * warned or deleted.
   */
  previewAutoDelete: boolean;
  /**
   * CHAT_SOCIAL_FREE (default true): the social media part of a venue made in the chat costs nothing for now: no free trial is started
   * for it, so with billing on it is not limited and never paused. false = it follows billing like a venue made on /start (the free
   * trial starts when the venue is created). Without BILLING_ENABLED the switch changes nothing.
   */
  chatSocialFree: boolean;
  /** Meta app secret (App settings → Basic); verifies webhook signatures. Required with any Meta token. */
  metaAppSecret: string | null;
  /** Random string pasted into the app's Webhooks "Verify token" field. */
  metaVerifyToken: string | null;
  /** Page access token; enables Messenger and Instagram. */
  metaPageToken: string | null;
  /** WhatsApp Cloud API token; enables WhatsApp. */
  whatsappToken: string | null;
  /** WhatsApp phone number id shown in API Setup; required with whatsappToken. */
  whatsappPhoneNumberId: string | null;
  /** Page username for the m.me/<handle> invite link. */
  messengerPageHandle: string | null;
  /** Instagram username (no @) for the ig.me/m/<user> invite link. */
  instagramUsername: string | null;
  /** WhatsApp number, digits only with country code, for the wa.me/<digits> invite link. */
  whatsappNumber: string | null;
  /** 32-byte key for destination secrets (WordPress plugin tokens); null = destinations cannot be connected (memory mode falls back to a dev key). */
  destinationSecretKey: string | null;
  /** Meta app (Instagram API with Instagram Login) for the wizard's photo import; the feature is off unless both are set. */
  instagramAppId: string | null;
  instagramAppSecret: string | null;
  /** Google OAuth client (Business Profile connect); the feature is off unless both are set. */
  googleClientId: string | null;
  googleClientSecret: string | null;
  /** Claudia's Shopify app (client id and secret from the Shopify Dev Dashboard); the Shopify token refresh is off unless both are set. */
  shopifyClientId: string | null;
  shopifyClientSecret: string | null;
  /**
   * CHANNELS_ENABLED (default false): the wizard and dashboard offer Messenger, Instagram and WhatsApp owner links only when
   * true AND that channel's token is configured (META_PAGE_TOKEN / WHATSAPP_TOKEN), so a link never points at an app this
   * deployment does not answer. Turn it on once the Meta webhooks point at this deployment (docs/CHANNELS.md). Telegram is unaffected.
   */
  channelsEnabled: boolean;
  /** Meta app id (App settings → Basic), public; with META_APP_SECRET it enables "Connect Facebook" for posting to the venue's Page. */
  metaAppId: string | null;
  /** Facebook Login for Business configuration id; when set the login sends config_id instead of a scope list. */
  metaLoginConfigId: string | null;
  /** Host that serves the owner's browser pages (APP_HOST, default getclaudia.app, used to build links). proxy.ts redirects to it only when APP_HOST is set explicitly and the request's host is in LEGACY_HOSTS. */
  appHost: string;
  /** Resend API key (RESEND_API_KEY); null = no email goes out (src/server/email.ts reports "disabled"). */
  resendApiKey: string | null;
  /** The From header of mail Claudia sends (EMAIL_FROM, default "Claudia <hello@getclaudia.app>"). */
  emailFrom: string;
  /**
   * BILLING_ENABLED (default false): off = everything stays free and unlimited, exactly as before (no trial, no gating, no billing pages or
   * routes). On only after supabase/migrations/2026-10-19-billing.sql is applied (docs/BILLING-SETUP.md). The Stripe webhook still verifies
   * and records events either way.
   */
  billingEnabled: boolean;
  /** TRIAL_DAYS (default 14): the free trial, counted from the venue's creation. */
  trialDays: number;
  /** TRIAL_CHANGE_LIMIT (default 20): owner changes allowed over the whole trial (enforced in Task 7). */
  trialChangeLimit: number;
  /** TRIAL_REQUIRES_CARD (default false): the owner is sent to Checkout (card collected) before the checklist. */
  trialRequiresCard: boolean;
  /** STRIPE_SECRET_KEY (sk_test_… in test mode); null = Checkout and the Portal answer 503. */
  stripeSecretKey: string | null;
  /** STRIPE_WEBHOOK_SECRET (whsec_…), the secret of the /api/stripe/webhook endpoint; null = the webhook answers 503. */
  stripeWebhookSecret: string | null;
  /** Stripe price ids: the three monthly plans and the one-time website setup (199 €). */
  stripePrices: { admin: string | null; social: string | null; both: string | null; websiteSetup: string | null };
  /** GEMINI_API_KEY: key for the AI restyle photo feature (Gemini image model); null when unset. */
  geminiApiKey: string | null;
  /** RESTYLE_MODEL (default "gemini-nano-banana-2.1"): the Gemini image model used to restyle a photo. */
  restyleModel: string;
  /** RESTYLE_MONTHLY_LIMIT (default 30, 0 to 10000): restyled photos per venue per month; 0 = every photo is refused. */
  restyleMonthlyLimit: number;
  /** RESTYLE_TRIAL_LIMIT (default 5, 0 to 10000): restyled photos per venue during the free trial. */
  restyleTrialLimit: number;
  /**
   * Daily backups (src/backup/): the S3-compatible bucket at another provider (BACKUP_S3_ENDPOINT, BACKUP_S3_BUCKET,
   * BACKUP_S3_ACCESS_KEY_ID, BACKUP_S3_SECRET_ACCESS_KEY, BACKUP_S3_REGION default "auto" for Cloudflare R2). null = backups are off
   * (all four must be set; offline memory mode keeps them in memory instead).
   */
  backupS3: { endpoint: string; bucket: string; accessKeyId: string; secretAccessKey: string; region: string } | null;
  /** BACKUP_HOUR (default 4, 0 to 23): the venue's local hour from which its daily backup is taken. */
  backupHour: number;
  /** BACKUP_KEEP (default 3, 1 to 30): backups kept per venue; the next one deletes the oldest. */
  backupKeep: number;
  /** OPS_EMAILS (comma separated, lower case): signed-in accounts that may open /ops/backups and restore any venue. Empty = nobody. */
  opsEmails: string[];
  /**
   * OPS_TELEGRAM_CHATS (comma separated Telegram chat ids): the operator's chats with the bot. Every new site, every site the check
   * refused and every visitor's report is sent there (src/ops/notify.ts). Empty = only the log (and OPS_EMAILS when RESEND_API_KEY is set).
   */
  opsTelegramChats: string[];
}

type Env = Record<string, string | undefined>;

const HANDLE = /^[A-Za-z0-9_.]{1,64}$/;
/**
 * A Page or Instagram handle from MESSENGER_PAGE_HANDLE / INSTAGRAM_USERNAME: a leading "@" is dropped and a pasted profile
 * link on one of `hosts` (with or without https://, trailing slash or query) is reduced to its single path segment. Anything
 * else is null, never an error: the app still starts and that app's link is simply not offered.
 */
export function parseHandle(raw: string | null, hosts: readonly string[]): string | null {
  if (!raw) return null;
  let v = raw.trim();
  if (v.includes("/") || v.includes(":")) {
    let url: URL;
    try {
      url = new URL(/^https?:\/\//i.test(v) ? v : `https://${v}`);
    } catch {
      return null;
    }
    if (!/^https?:$/.test(url.protocol) || !hosts.includes(url.hostname.toLowerCase())) return null;
    const parts = url.pathname.split("/").filter(Boolean);
    if (parts.length !== 1) return null;
    v = parts[0];
  }
  v = v.replace(/^@/, "");
  return HANDLE.test(v) ? v : null;
}

/** `lenient` (offline memory-store mode) returns "" for missing secrets instead of throwing. */
export function loadConfig(env: Env = process.env, opts: { lenient?: boolean } = {}): Config {
  const need = (key: string): string => {
    const v = env[key]?.trim();
    if (!v) {
      if (opts.lenient) return "";
      throw new Error(`Missing ${key} (set it in .env.local or the Vercel project env; see .env.example)`);
    }
    return v;
  };
  const optional = (key: string): string | null => env[key]?.trim() || null;
  const effort = optional("AGENT_EFFORT") ?? "medium";
  if (effort !== "low" && effort !== "medium" && effort !== "high") throw new Error("AGENT_EFFORT must be low, medium or high");
  const maxSites = Number(optional("MAX_SITES_PER_DAY") ?? 50);
  if (!Number.isInteger(maxSites) || maxSites < 1) throw new Error("MAX_SITES_PER_DAY must be a positive integer");
  const metaPageToken = optional("META_PAGE_TOKEN");
  const whatsappToken = optional("WHATSAPP_TOKEN");
  const metaAppSecret = optional("META_APP_SECRET");
  const metaVerifyToken = optional("META_VERIFY_TOKEN");
  if ((metaPageToken || whatsappToken) && (!metaAppSecret || !metaVerifyToken)) throw new Error("META_APP_SECRET and META_VERIFY_TOKEN are required when META_PAGE_TOKEN or WHATSAPP_TOKEN is set");
  const whatsappPhoneNumberId = optional("WHATSAPP_PHONE_NUMBER_ID");
  if (whatsappToken && !whatsappPhoneNumberId) throw new Error("WHATSAPP_PHONE_NUMBER_ID is required with WHATSAPP_TOKEN");
  const trialDays = Number(optional("TRIAL_DAYS") ?? 14);
  if (!Number.isInteger(trialDays) || trialDays < 0 || trialDays > 365) throw new Error("TRIAL_DAYS must be a whole number of days from 0 to 365");
  const trialChangeLimit = Number(optional("TRIAL_CHANGE_LIMIT") ?? 20);
  if (!Number.isInteger(trialChangeLimit) || trialChangeLimit < 0) throw new Error("TRIAL_CHANGE_LIMIT must be a whole number >= 0");
  const restyleMonthlyLimit = Number(optional("RESTYLE_MONTHLY_LIMIT") ?? 30);
  if (!Number.isInteger(restyleMonthlyLimit) || restyleMonthlyLimit < 0 || restyleMonthlyLimit > 10000) throw new Error("RESTYLE_MONTHLY_LIMIT must be a whole number from 0 to 10000");
  const restyleTrialLimit = Number(optional("RESTYLE_TRIAL_LIMIT") ?? 5);
  if (!Number.isInteger(restyleTrialLimit) || restyleTrialLimit < 0 || restyleTrialLimit > 10000) throw new Error("RESTYLE_TRIAL_LIMIT must be a whole number from 0 to 10000");
  const backupHour = Number(optional("BACKUP_HOUR") ?? 4);
  if (!Number.isInteger(backupHour) || backupHour < 0 || backupHour > 23) throw new Error("BACKUP_HOUR must be a whole hour from 0 to 23");
  const backupKeep = Number(optional("BACKUP_KEEP") ?? 3);
  if (!Number.isInteger(backupKeep) || backupKeep < 1 || backupKeep > 30) throw new Error("BACKUP_KEEP must be a whole number from 1 to 30");
  const s3 = { endpoint: optional("BACKUP_S3_ENDPOINT"), bucket: optional("BACKUP_S3_BUCKET"), accessKeyId: optional("BACKUP_S3_ACCESS_KEY_ID"), secretAccessKey: optional("BACKUP_S3_SECRET_ACCESS_KEY") };
  const s3Set = Object.values(s3).filter(Boolean).length;
  if (s3Set > 0 && s3Set < 4 && !opts.lenient) throw new Error("BACKUP_S3_ENDPOINT, BACKUP_S3_BUCKET, BACKUP_S3_ACCESS_KEY_ID and BACKUP_S3_SECRET_ACCESS_KEY go together: set all four or none");
  if (s3.endpoint && !/^https:\/\//i.test(s3.endpoint) && !opts.lenient) throw new Error("BACKUP_S3_ENDPOINT must start with https://");
  // Without a scheme the admin link is a bare domain that the translation layer would not recognise as a link (src/bot/translate.ts).
  const publicBaseUrl = need("PUBLIC_BASE_URL");
  if (publicBaseUrl && !opts.lenient && !/^https?:\/\//i.test(publicBaseUrl)) throw new Error("PUBLIC_BASE_URL must start with http:// or https://");
  return {
    anthropicApiKey: need("ANTHROPIC_API_KEY"),
    agentModel: optional("AGENT_MODEL") ?? "claude-haiku-5-5",
    agentEffort: effort,
    commentDraftModel: optional("COMMENT_DRAFT_MODEL") ?? "claude-haiku-5-5",
    postIdeasModel: optional("POST_IDEAS_MODEL") ?? "claude-sonnet-5-5",
    campaignModel: optional("CAMPAIGN_MODEL") ?? "claude-sonnet-5-5",
    proactiveVenues: optional("PROACTIVE_VENUES")?.toLowerCase() === "all" ? "all" : (optional("PROACTIVE_VENUES") ?? "").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean),
    langClassifyModel: optional("LANG_CLASSIFY_MODEL") ?? "claude-haiku-5-5",
    translateModel: optional("TRANSLATE_MODEL") ?? "claude-haiku-5-5",
    telegramToken: need("TELEGRAM_BOT_TOKEN"),
    telegramWebhookSecret: need("TELEGRAM_WEBHOOK_SECRET"),
    sttApiKey: optional("STT_API_KEY"),
    sttBaseUrl: (optional("STT_BASE_URL") ?? "https://api.groq.com/openai/v1").replace(/\/+$/, ""),
    sttModel: optional("STT_MODEL") ?? "whisper-large-v3",
    supabaseUrl: need("NEXT_PUBLIC_SUPABASE_URL"),
    supabaseAnonKey: need("NEXT_PUBLIC_SUPABASE_ANON_KEY"),
    supabaseServiceKey: need("SUPABASE_SERVICE_ROLE_KEY"),
    publicBaseUrl: (publicBaseUrl || "http://localhost:3000").replace(/\/+$/, ""),
    tickSecret: need("TICK_SECRET"),
    demoVenueSlug: optional("DEMO_VENUE_SLUG") ?? "agala",
    vercelToken: optional("VERCEL_TOKEN"),
    vercelTeamId: optional("VERCEL_TEAM_ID"),
    rateSalt: optional("RATE_SALT") ?? "dev-salt",
    maxSitesPerDay: maxSites,
    telegramBotUsername: optional("TELEGRAM_BOT_USERNAME")?.replace(/^@/, "") ?? null,
    telegramOldBotToken: optional("TELEGRAM_OLD_BOT_TOKEN"),
    chatBuilderEnabled: /^(1|true)$/i.test(optional("CHAT_BUILDER_ENABLED") ?? ""),
    chatBuilderAskPart: !/^(0|false)$/i.test(optional("CHAT_BUILDER_ASK_PART") ?? ""),
    chatBuilderSortModel: optional("CHAT_BUILDER_SORT_MODEL") ?? "claude-haiku-5-5",
    moderationModel: optional("MODERATION_MODEL") ?? "claude-haiku-5-5",
    chatBuilderPreview: !/^(0|false)$/i.test(optional("CHAT_BUILDER_PREVIEW") ?? ""),
    previewAutoDelete: !/^(0|false)$/i.test(optional("PREVIEW_AUTO_DELETE") ?? ""),
    chatSocialFree: !/^(0|false)$/i.test(optional("CHAT_SOCIAL_FREE") ?? ""),
    metaAppSecret,
    metaVerifyToken,
    metaPageToken,
    whatsappToken,
    whatsappPhoneNumberId,
    destinationSecretKey: optional("DESTINATION_SECRET_KEY"),
    instagramAppId: optional("INSTAGRAM_APP_ID"),
    instagramAppSecret: optional("INSTAGRAM_APP_SECRET"),
    googleClientId: optional("GOOGLE_CLIENT_ID"),
    googleClientSecret: optional("GOOGLE_CLIENT_SECRET"),
    shopifyClientId: optional("SHOPIFY_CLIENT_ID"),
    shopifyClientSecret: optional("SHOPIFY_CLIENT_SECRET"),
    messengerPageHandle: parseHandle(optional("MESSENGER_PAGE_HANDLE"), ["m.me"]),
    instagramUsername: parseHandle(optional("INSTAGRAM_USERNAME"), ["instagram.com", "www.instagram.com"]),
    whatsappNumber: optional("WHATSAPP_NUMBER")?.replace(/\D/g, "") || null,
    channelsEnabled: /^(1|true)$/i.test(optional("CHANNELS_ENABLED") ?? ""),
    metaAppId: optional("META_APP_ID"),
    metaLoginConfigId: optional("META_LOGIN_CONFIG_ID"),
    appHost: resolveAppHost(env),
    resendApiKey: optional("RESEND_API_KEY"),
    emailFrom: optional("EMAIL_FROM") ?? "Claudia <hello@getclaudia.app>",
    billingEnabled: /^(1|true)$/i.test(optional("BILLING_ENABLED") ?? ""),
    trialDays,
    trialChangeLimit,
    trialRequiresCard: /^(1|true)$/i.test(optional("TRIAL_REQUIRES_CARD") ?? ""),
    stripeSecretKey: optional("STRIPE_SECRET_KEY"),
    stripeWebhookSecret: optional("STRIPE_WEBHOOK_SECRET"),
    stripePrices: { admin: optional("STRIPE_PRICE_ADMIN"), social: optional("STRIPE_PRICE_SOCIAL"), both: optional("STRIPE_PRICE_BOTH"), websiteSetup: optional("STRIPE_PRICE_WEBSITE_SETUP") },
    geminiApiKey: optional("GEMINI_API_KEY"),
    restyleModel: optional("RESTYLE_MODEL") ?? "gemini-nano-banana-2.1",
    restyleMonthlyLimit,
    restyleTrialLimit,
    backupS3: s3Set === 4 ? { endpoint: s3.endpoint!, bucket: s3.bucket!, accessKeyId: s3.accessKeyId!, secretAccessKey: s3.secretAccessKey!, region: optional("BACKUP_S3_REGION") ?? "auto" } : null,
    backupHour,
    backupKeep,
    opsEmails: (optional("OPS_EMAILS") ?? "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean),
    opsTelegramChats: parseOpsChats(optional("OPS_TELEGRAM_CHATS")),
  };
}

/**
 * A site published in the web wizard starts as a preview, like one built in the chat, so an unpaid site does not stay up for free. With
 * billing on the wizard needs an account and starts the trial instead, which has its own end.
 */
export function webPreview(config: Pick<Config, "billingEnabled" | "chatBuilderPreview">): boolean {
  return config.chatBuilderPreview && !config.billingEnabled;
}
