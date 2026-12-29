// src/server/deps.ts
// Server-only: holds the service-role Supabase key and the bot token. Never import from client components.
import Anthropic from "@anthropic-ai/sdk";
import { readBuilderMenu } from "../builder/menu-read";
import { makeMenuReader, type MenuReader } from "../menu-import/reader";
import { makeOpenLink } from "../menu-import/safe-open";
import type { Bot } from "grammy";
import { runTurn } from "../agent/run";
import { ConsoleMessenger } from "../channels/console";
import { downloadUrl, downloadWhatsAppMedia, type MediaFetch } from "../channels/meta/graph";
import { MetaMessenger } from "../channels/meta/send";
import { makeRef, type Channel } from "../channels/ref";
import { ChannelRouter } from "../channels/router";
import { WhatsAppMessenger } from "../channels/whatsapp/send";
import { createBot, type BotDeps, type RunRequest } from "../bot/bot";
import { makeLangClassifier } from "../bot/lang-classify";
import { downloadTelegramFile } from "../bot/media";
import { TelegramMessenger, type Messenger } from "../bot/messenger";
import { makeTranslator, withTranslation } from "../bot/translate";
import { makeTranscriber, type Transcriber } from "../bot/voice";
import { loadConfig, type Config } from "../config";
import { FakeDeployer } from "../deploy/fake";
import { buildFiles } from "../deploy/manifest";
import { startDeploy as runStartDeploy, watchDeploy as runWatchDeploy } from "../deploy/run";
import type { Deployer } from "../deploy/types";
import { VercelDeployer } from "../deploy/vercel";
import { seedDemo } from "../seed/demo";
import { InMemoryStore } from "../store/memory";
import { SupabaseStore } from "../store/supabase";
import type { Store } from "../store/types";
import { runTick, type TickDeps } from "../tick";
import { writeCampaign } from "../campaigns/writer";
import { resolveSecretKey } from "../destinations/secrets";
import { withDestinationSync } from "../destinations/store-hook";
import type { SyncDeps } from "../destinations/sync";
import { draftReply, type DraftFn } from "../social/comments-draft";
import { writeIdeas, type IdeasFn } from "../social/post-ideas/ideas";
import type { CardProps } from "../visual/card";
import { makeLiveComments } from "../social/comments-poll";
import { connectWordPress, wordPressClientFor } from "../destinations/connect";
import { shopifyClientFor } from "../destinations/shopify-connect";
import { inspectWebsite } from "../destinations/site-inspect";
import { signWpApproveState, wpApproveLink, WP_APPROVE_TTL_MS } from "../destinations/wp-approve";
import type { WebsiteConnector } from "../agent/site-connect-tools";
import { instagramAccess } from "../agent/boost-tools";
import { socialConnections } from "../agent/social-tools";
import { httpVisualClient } from "../visual/client";
import { billingConfigOf } from "../billing/entitlements";
import type { TrialBilling } from "../billing/reminders";
import { MemoryBlobStore, S3BlobStore } from "../backup/blob";
import type { BackupDeps } from "../backup/run";
import { buildSite } from "../builder/build";
import { BUILD_TEMPLATE } from "../builder/flow";
import { makeSorter } from "../builder/sort";
import { afterVenueCreated } from "./after-venue-created";
import { makeConnectLink, WELCOME_LINK_MS } from "../connect-link";
import { shopifyAvailability } from "./shopify-connect";
import { socialAvailability } from "./social-connect";
import { sendEmail } from "./email";
import { makeModerator, type Moderator } from "./moderation";
import { makeNotifyOps, type NotifyOps } from "../ops/notify";
import { memoryOwnerEmails, supabaseOwnerEmails } from "./owner-emails";
import { createDraft } from "./wizard";

export interface ServerDeps {
  config: Config;
  store: Store;
  /**
   * Every text to an owner goes through this: withTranslation (src/bot/translate.ts) in front of the ChannelRouter, which dispatches by
   * chat_ref prefix to the per-channel adapters. The webhook turns, the approvals, the dashboard and the tick all send through it.
   */
  messenger: Messenger;
  bot: Bot;
  /** Shared with createBot; the Meta webhook route reuses it for inbound handling. */
  botDeps: BotDeps;
  /** WhatsApp media id → bytes (two-step Graph download with the bearer token). */
  waDownload: MediaFetch;
  /** Plain URL → bytes (Messenger/Instagram attachment URLs). */
  fetchUrl: MediaFetch;
  /** Per-venue tick, then the agent turn. Logs and swallows errors. */
  handleRun: (r: RunRequest) => Promise<void>;
  isMemory: boolean;
  /** Key for destination secrets; null = integrations are off (production without DESTINATION_SECRET_KEY). */
  destinationSecretKey: Buffer | null;
  /** Destination sync deps for the tick; null when integrations are off. */
  sync: SyncDeps | null;
  /** Comment reply drafting for the tick; null when integrations are off. */
  comments: { draft: DraftFn } | null;
  /** Weekly post ideas for the tick; null without an API key or integrations. */
  campaigns: TickDeps["campaigns"];
  postIdeas: { ideas: IdeasFn; render: (p: CardProps) => Promise<Uint8Array>; venues: "all" | string[] } | null;
  /** The free trial's end and reminders for the tick; null while BILLING_ENABLED is off. */
  billing: TrialBilling | null;
  /** Daily backups (src/backup/run.ts): the separate bucket (BACKUP_S3_*; in memory offline); null = backups are off. */
  backups: BackupDeps | null;
  /**
   * FakeDeployer in memory mode; VercelDeployer when VERCEL_TOKEN is set; null otherwise (production without a token):
   * no venue projects are created and every site is served from the hosted /<slug>.
   */
  deployer: Deployer | null;
  /** Deferred: creates the venue's site (no-op when it is not live or already has one, or without a deployer), then watches it. */
  startDeploy: (venueId: string) => void;
  /** Deferred: polls the venue's in-flight deployment every 10 s for up to 240 s (after a template switch); no-op without a deployer. */
  watchDeploy: (venueId: string) => void;
  /** The check every new site passes before it is published (src/server/moderation.ts). Never throws. */
  moderate: Moderator;
  /** A note to the operator's Telegram chats and mail (src/ops/notify.ts): new sites, refused sites, reports. Never throws. */
  notifyOps: NotifyOps;
  /** Shared Anthropic client for the wizard AI routes; null without ANTHROPIC_API_KEY (offline mode). Tests inject `client`. */
  anthropic: Anthropic | null;
  /** Reads a menu the owner already has (src/menu-import/reader.ts); null without an API key. */
  menuReader: MenuReader | null;
  /** Outbound HTTP for the wizard's Instagram import (Instagram API and CDN); tests inject a fake. */
  fetch: typeof fetch;
}

export interface DepsOptions {
  /** Runs a background job after the response (after() on Vercel; a floating promise elsewhere). */
  defer: (fn: () => Promise<void>) => void;
  env?: Record<string, string | undefined>;
  store?: Store;
  transcribe?: Transcriber | null;
  client?: Anthropic;
  log?: (line: string) => void;
  deployer?: Deployer;
  /** watchDeploy's wait between polls; tests pass a no-op. */
  sleep?: (ms: number) => Promise<void>;
  fetch?: typeof fetch;
}

export async function makeServerDeps(o: DepsOptions): Promise<ServerDeps> {
  const env = o.env ?? process.env;
  const isMemory = env.SITE_MANAGER_STORE === "memory";
  const config = loadConfig(env, { lenient: isMemory });
  const log = o.log ?? ((s: string) => console.log(s));
  const anthropic = o.client ?? (config.anthropicApiKey ? new Anthropic({ apiKey: config.anthropicApiKey }) : null);
  // Every new site passes this before it is published (chat builder and wizard): blocked words, then the small model.
  const moderate = makeModerator(anthropic, config.moderationModel, log);

  let store = o.store;
  if (!store) {
    if (isMemory) {
      const mem = new InMemoryStore();
      const { venue } = await seedDemo(mem, config.demoVenueSlug);
      const chat = Number(env.DEMO_OWNER_CHAT_ID);
      const ref = env.DEMO_OWNER_CHAT_REF?.trim() || (Number.isInteger(chat) && chat > 0 ? makeRef("tg", chat) : null);
      if (ref) await mem.upsertMember({ venue_id: venue.id, chat_ref: ref, role: "owner", lang: "bg" });
      log(`[memory store] demo venue "${venue.slug}" seeded; admin link: ${config.publicBaseUrl}/admin/${venue.slug}?key=${await mem.getAdminToken(venue.id)}`);
      store = mem;
    } else {
      store = new SupabaseStore(config.supabaseUrl, config.supabaseServiceKey);
    }
  }
  const s = store;
  // Billing (BILLING_ENABLED on): the store reads these settings for the trial/plan change limit, and the tick ends trials and sends reminders.
  // Off, the store has no billing settings and the tick no billing deps: everything behaves as before billing existed.
  const billing: TrialBilling | null = config.billingEnabled
    ? {
        config: billingConfigOf(config),
        ownerEmails: isMemory ? memoryOwnerEmails : supabaseOwnerEmails(config.supabaseUrl, config.supabaseServiceKey),
        sendEmail: (msg) => sendEmail(msg, { apiKey: config.resendApiKey, from: config.emailFrom }, o.fetch),
        emailEnabled: Boolean(config.resendApiKey),
      }
    : null;
  if (billing) s.billingConfig = billing.config;
  const destinationSecretKey = resolveSecretKey(config.destinationSecretKey, isMemory, log);
  const google = config.googleClientId && config.googleClientSecret ? { clientId: config.googleClientId, clientSecret: config.googleClientSecret } : null;
  const shopify = config.shopifyClientId && config.shopifyClientSecret ? { clientId: config.shopifyClientId, clientSecret: config.shopifyClientSecret } : null;
  const connectLink = destinationSecretKey ? makeConnectLink(config.publicBaseUrl, destinationSecretKey, () => new Date()) : null;
  const sync: SyncDeps | null = destinationSecretKey ? { store: s, secretKey: destinationSecretKey, log, google, shopify } : null;
  // Every apply (bot button, dashboard, tick, agent) goes through store2 so wp_* rows reach the site right after the apply.
  const store2: Store = sync ? withDestinationSync(s, sync) : s;
  // One classifier names the language of the owner's longer Latin-script words (botDeps) and of a customer's comment (the reply
  // draft). Without an API key there is none: the owner's words go by the English word list, a Latin comment is answered in English.
  const classifyLang = anthropic ? makeLangClassifier(anthropic, config.langClassifyModel) : null;
  // Without an API key draftReply answers with the neutral fallback line, so the owner still gets a proposal to edit.
  const comments = sync ? { draft: (ctx: Parameters<DraftFn>[0]) => draftReply(anthropic, { model: config.commentDraftModel, classify: classifyLang }, ctx) } : null;
  // Weekly post ideas need the model (no fallback text: a week without a usable answer is skipped) and the social integrations.
  // The renderer (next/og, fonts) is loaded only when the tick draws a card.
  const renderCard = async (p: CardProps) => (await import("../visual/render")).renderCardJpeg(p);
  const menuReader = anthropic ? makeMenuReader({ client: anthropic, model: config.agentModel, open: makeOpenLink() }) : null;
  const postIdeas = sync && anthropic ? { ideas: ((ctx) => writeIdeas(anthropic, { model: config.postIdeasModel }, ctx)) as IdeasFn, render: renderCard, venues: config.proactiveVenues } : null;
  // Campaigns also run for a venue without Facebook or Instagram (the site part alone).
  const campaigns: TickDeps["campaigns"] = anthropic
    ? { write: (ctx) => writeCampaign(anthropic, { model: config.campaignModel }, ctx), render: renderCard, insights: sync ? (venueId) => instagramAccess(sync, venueId) : null, venues: config.proactiveVenues }
    : null;
  const transcribe =
    o.transcribe !== undefined ? o.transcribe : config.sttApiKey ? makeTranscriber({ apiKey: config.sttApiKey, baseUrl: config.sttBaseUrl, model: config.sttModel }) : null;
  // The fake deployer is for offline mode only: in production it would hand owners https://<slug>.example.test.
  const deployer: Deployer | null =
    o.deployer ??
    (isMemory ? new FakeDeployer() : config.vercelToken ? new VercelDeployer({ token: config.vercelToken, teamId: config.vercelTeamId, files: (id) => buildFiles(id), log }) : null);
  if (deployer?.provider === "fake") log("[deploy] fake deployer (memory store): sites get https://<slug>.example.test");
  if (!deployer) log("[deploy] no VERCEL_TOKEN: no venue deployments; sites are served from the hosted /<slug>");
  const feedUrlFor = (slug: string) => `${config.publicBaseUrl}/api/site/${encodeURIComponent(slug)}`;
  // The messenger is created below (it needs bot.api); these closures read it when they run, after this function returned.
  const watch = (dep: Deployer, venueId: string) => runWatchDeploy({ store: s, deployer: dep, messenger, now: () => new Date(), sleep: o.sleep, log }, venueId);
  const startDeploy = (venueId: string) => {
    if (deployer)
      o.defer(async () => {
        await runStartDeploy({ store: s, deployer, feedUrlFor, now: () => new Date(), log }, venueId);
        await watch(deployer, venueId);
      });
  };
  const watchDeploy = (venueId: string) => {
    if (deployer) o.defer(() => watch(deployer, venueId));
  };

  // createBot's handlers read `d.messenger` at call time, so the messenger (which needs bot.api) is set on this same object below.
  const botDeps: BotDeps = {
    token: config.telegramToken || "memory-mode-no-token",
    store: store2,
    messenger: undefined as unknown as Messenger,
    baseUrl: config.publicBaseUrl,
    now: () => new Date(),
    startRun: (r) => o.defer(() => handleRun(r)),
    transcribe,
    classifyLang,
    download: (filePath, maxBytes) => downloadTelegramFile(config.telegramToken, filePath, fetch, maxBytes),
    connect: sync ? (venueId, siteUrl, code) => connectWordPress({ store: s, secretKey: destinationSecretKey, allowLocal: isMemory }, venueId, siteUrl, code) : undefined,
    // Without a deployer the hosted /<slug> is the site: nothing to publish, so no hook (and no "publishing" line).
    onOwnerJoined: deployer ? startDeploy : undefined,
    // /live on a preview site while billing is off: the operator gets a short mail (OPS_EMAILS; nothing without RESEND_API_KEY) with
    // the command that puts the site live. Only the venue's name and address go into it, never who asked.
    // /live on a preview site while billing is off: the operator gets a short note (src/ops/notify.ts) with the command that puts the
    // site live. Only the venue's name and address go into it, never who asked.
    onLiveAsked: (venue) =>
      o.defer(() =>
        notifyOps({
          subject: `${venue.slug} asks to go live`,
          lines: [`The owner of the preview site "${venue.name}" wrote /live.`, `${config.publicBaseUrl}/${venue.slug}`, "", "To put it live:", `npm run venue:set -- --slug ${venue.slug} --preview off`],
        }),
      ),
    // A site built in the chat (src/builder). The build runs after the webhook answered and reads the messenger when it runs.
    builder: config.chatBuilderEnabled
      ? {
          createDraft: async (now) => (await createDraft(store2, BUILD_TEMPLATE, now)).venue,
          startBuild: (venueId, chatRef) =>
            o.defer(() =>
              buildSite(
                {
                  store: store2,
                  messenger,
                  client: anthropic,
                  model: config.agentModel,
                  moderate,
                  notifyOps: (note) => notifyOps(note),
                  baseUrl: config.publicBaseUrl,
                  now: () => new Date(),
                  preview: config.chatBuilderPreview,
                  startDeploy,
                  instagramConnect: connectLink && socialAvailability(config, destinationSecretKey).instagram ? (venueId) => connectLink({ venueId, kind: "instagram", ttlMs: WELCOME_LINK_MS }) : undefined,
                  // While social media is free (CHAT_SOCIAL_FREE) no trial is started for it; otherwise it follows billing from the start.
                  afterCreated: config.chatSocialFree ? undefined : (venue) => afterVenueCreated(venue, { store: store2, config }),
                },
                venueId,
                chatRef,
              ),
            ),
          maxPerDay: config.maxSitesPerDay,
          notifyOps: (note) => notifyOps(note),
          askPart: config.chatBuilderAskPart,
          readMenu: menuReader ? (venueId, chatRef, input) => o.defer(() => readBuilderMenu({ store: store2, messenger, reader: menuReader, now: () => new Date() }, venueId, chatRef, input)) : undefined,
          menuLink: menuReader ? (file) => menuReader.findLink([file]) : undefined,
          sort: anthropic ? makeSorter(anthropic, config.chatBuilderSortModel) : undefined,
        }
      : undefined,
  };
  const bot = createBot(botDeps);
  const adapters: Partial<Record<Channel, Messenger>> = { tg: new TelegramMessenger(bot.api) };
  if (config.metaPageToken) adapters.fb = adapters.ig = new MetaMessenger({ pageToken: config.metaPageToken });
  if (config.whatsappToken && config.whatsappPhoneNumberId) adapters.wa = new WhatsAppMessenger({ token: config.whatsappToken, phoneNumberId: config.whatsappPhoneNumberId });
  if (isMemory) for (const ch of ["fb", "ig", "wa"] as const) adapters[ch] ??= new ConsoleMessenger(log);
  // Members chatting in a language other than Bulgarian or English get Claudia's fixed texts translated (TRANSLATE_MODEL, cached);
  // every member gets them without keep markers. Without an API key those languages get the English texts.
  const router = new ChannelRouter({ store: store2, now: () => new Date(), adapters });
  const messenger = withTranslation(router, { store: store2, translate: anthropic ? makeTranslator(anthropic, config.translateModel, store2) : null });
  botDeps.messenger = messenger;
  const notifyOps = makeNotifyOps({ messenger, telegramChats: config.opsTelegramChats, emails: config.opsEmails, email: { apiKey: config.resendApiKey, from: config.emailFrom }, fetch: o.fetch, log });
  const waDownload: MediaFetch = (mediaId, maxBytes) => downloadWhatsAppMedia(config.whatsappToken ?? "", mediaId, fetch, maxBytes);
  const fetchUrl: MediaFetch = (url, maxBytes) => downloadUrl(url, fetch, {}, maxBytes);

  // The picture service runs as its own function (/api/visual) on this same deployment, reached with the tick secret.
  const visual = config.tickSecret ? httpVisualClient({ baseUrl: config.publicBaseUrl, secret: config.tickSecret, fetch: o.fetch, restyle: config.geminiApiKey !== null }) : null;

  // "Send me your link" (connect_website): inspects the owner's existing site; the WordPress approve link needs the secret key.
  const websites: WebsiteConnector = {
    inspect: (url) => inspectWebsite({ store: s, secretKey: destinationSecretKey, allowLocal: isMemory, fetch: o.fetch }, url),
    approveLink: (state, authorizeUrl) =>
      destinationSecretKey ? wpApproveLink({ authorizeUrl, baseUrl: config.publicBaseUrl, state: signWpApproveState({ ...state, e: Date.now() + WP_APPROVE_TTL_MS }, destinationSecretKey) }) : null,
  };

  async function handleRun(r: RunRequest): Promise<void> {
    try {
      await runTick({ store: store2, messenger, now: new Date(), venueId: r.venueId, deployer, sync, comments, billing, baseUrl: config.publicBaseUrl });
    } catch (e) {
      console.error("[tick] per-webhook tick failed:", e instanceof Error ? e.message : e);
    }
    // Campaigns in the chat follow the same list as the ones Claudia proposes: no renderer, no campaign tools.
    const trial = config.proactiveVenues;
    const campaignsHere = trial === "all" || (trial.length > 0 && trial.includes((await s.getVenue(r.venueId).catch(() => null))?.slug ?? ""));
    const wp = sync ? await wordPressClientFor({ store: s, secretKey: destinationSecretKey }, r.venueId).catch(() => null) : null;
    const shop = sync ? await shopifyClientFor({ store: s, secretKey: destinationSecretKey, creds: shopify, fetch: o.fetch }, r.venueId).catch(() => null) : null;
    const social = sync ? await socialConnections(s, r.venueId).catch(() => null) : null;
    try {
      await runTurn(
        { store: store2, venueId: r.venueId, chatRef: r.chatRef, member: r.member, messenger, now: () => new Date(), baseUrl: config.publicBaseUrl, wordpress: wp?.client ?? null, websites, shopify: shop, shopifyClientId: shopify?.clientId ?? null, shopifyConnect: shopifyAvailability(config, destinationSecretKey), connectLink, moderate, social, socialConnect: socialAvailability(config, destinationSecretKey), menuReader, visual, renderCard: campaignsHere ? renderCard : null, liveComments: sync ? makeLiveComments(sync, () => new Date()) : null, instagramInsights: sync ? (venueId) => instagramAccess(sync, venueId) : null },
        { text: r.text, source: r.source, image: r.image, mediaId: r.mediaId, file: r.file, replyTo: r.replyTo },
        { model: config.agentModel, effort: config.agentEffort, apiKey: config.anthropicApiKey || undefined },
        o.client,
      );
    } catch (e) {
      console.error("[agent] run failed:", e instanceof Error ? e.message : e);
    }
  }

  const outbound: typeof fetch = o.fetch ?? ((input, init) => fetch(input, init));
  const blobs = config.backupS3 ? new S3BlobStore(config.backupS3) : isMemory ? new MemoryBlobStore() : null;
  const backups: BackupDeps | null = blobs ? { store: store2, blobs, keep: config.backupKeep, hour: config.backupHour } : null;
  return { config, store: store2, messenger, bot, botDeps, waDownload, fetchUrl, handleRun, isMemory, deployer, startDeploy, watchDeploy, anthropic, menuReader, destinationSecretKey, sync, comments, postIdeas, campaigns, billing, backups, fetch: outbound, moderate, notifyOps };
}

// On globalThis, not a module variable: `next dev` (HMR, separate route bundles) then shares one in-memory store between pages and API routes.
const g = globalThis as { __siteManagerDeps?: Promise<ServerDeps> | null };
/** One set of deps per server process (Vercel function instance or dev server). */
export function getServerDeps(defer: DepsOptions["defer"]): Promise<ServerDeps> {
  g.__siteManagerDeps ??= makeServerDeps({ defer }).catch((e) => {
    g.__siteManagerDeps = null; // let the next request retry (e.g. after env vars are fixed)
    throw e;
  });
  return g.__siteManagerDeps;
}
