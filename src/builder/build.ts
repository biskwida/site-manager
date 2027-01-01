// src/builder/build.ts
// Server-only. The last step of a site built in the chat (src/builder/flow.ts): the owner's answers become a published venue.
//   - a website: details and texts (src/builder/compose.ts), the menu (typed dishes and the menu photos, read like the wizard reads
//     them), a photo of a dish sent with the menu put on its dish (src/builder/dish-photos.ts), the photos of the place (first =
//     cover, the rest = gallery), an address from the name, then the wizard's own updateDraft and publishDraft, so a chat-built
//     site is exactly what the web wizard would have published;
//   - a website the owner already has: a live venue with that address (site_mode "own"), and the way to connect it
//     (src/builder/own-site.ts);
//   - social media only: a live venue without a website, like path C of /start (src/server/onboarding.ts).
// Runs after the webhook answered (ServerDeps wires it to after()). Never throws: when anything fails the owner is told and their
// last question is opened again, so "done" tries once more with the same answers.
import type Anthropic from "@anthropic-ai/sdk";
import { isPreview, PREVIEW_CHANGE_LIMIT, PREVIEW_DAYS } from "../billing/preview";
import { copy } from "../bot/copy";
import { goLiveLine } from "../bot/limit";
import { adminUrl, publicUrl } from "../bot/links";
import type { Messenger } from "../bot/messenger";
import { channelOf, maskRef } from "../channels/ref";
import { baseLang, keep } from "../domain/format";
import type { Lang, Media, Venue } from "../domain/types";
import { uncheckedLine, type Moderator, type Verdict } from "../server/moderation";
import { deleteCommand, type NotifyOps } from "../ops/notify";
import type { InspectResult } from "../destinations/site-inspect";
import { pickSlug } from "../server/onboarding";
import { draftContent, publishDraft, updateDraft, WizardError } from "../server/wizard";
import { AI_GLOBAL_PER_DAY, aiRateLimitKeys } from "../server/wizard-ai";
import { SlugTakenError, type Store } from "../store/types";
import { mergeExtracted } from "../wizard/edit";
import { EXTRACT_MAX_FILES, EXTRACT_MAX_IMAGE_BYTES, extractMenu, IMAGE_MEDIA_TYPES, type ExtractFile } from "../wizard/extract";
import { slugError, type ChatBuild, type WizardCategory, type WizardDraft } from "../wizard/schema";
import { builderCopy, type Todo } from "./copy";
import { composeSite, dropUnpriced } from "./compose";
import type { WebsiteConnector } from "../agent/site-connect-tools";
import { ownSiteMessages, platformFor } from "./own-site";
import { placeMenuPhotos, type PhotoPlacement } from "./dish-photos";
import { chatBuildOf, MAX_PLACE_PHOTOS, MENU_PREFIX, PLACE_PREFIX } from "./flow";

export interface BuildDeps {
  store: Store;
  messenger: Messenger;
  /** null = no API key: the site is put together from the owner's own words by rules alone. */
  client: Anthropic | null;
  model: string;
  baseUrl: string;
  now: () => Date;
  /**
   * Billing's hook for the SOCIAL MEDIA part (it starts the free trial): called for a venue without a website, and for a preview website
   * that also does social media. Absent while social media is free (CHAT_SOCIAL_FREE). A website that is not a preview starts its trial
   * in publishDraft, like a wizard site. Must not throw.
   */
  afterCreated?: (venue: Venue) => Promise<void>;
  /**
   * The new website starts as a PREVIEW (src/billing/preview.ts): a bar on the page, hidden from search engines, a few changes, taken
   * down after 14 days unless the owner pays. Default true; false publishes a normal site (CHAT_BUILDER_PREVIEW=false).
   */
  preview?: boolean;
  /**
   * Gives a site that is NOT a preview its own project, as the first owner joining does for a wizard site (the owner of a chat-built
   * site is in the chat already, so that moment never comes). A preview gets its project when it goes live (src/server/go-live.ts).
   * Deferred; must not throw.
   */
  startDeploy?: (venueId: string) => void;
  /**
   * Instagram's login is set up on this server (socialAvailability): the owner who wants social media gets a link that opens it
   * straight from the chat, instead of having to find the button in the dashboard.
   */
  instagramConnect?: (venueId: string) => string;
  /**
   * The check a new site passes before anything is built (src/server/moderation.ts): blocked words, then the small model. A refused
   * build is not published; the owner is told and asked for another name. Absent = no check (tests).
   */
  moderate?: Moderator;
  /** Looks at the website an owner already has and makes the WordPress approve link (the same as the agent's connect_website). Absent = such a build fails and can be tried again. */
  websites?: WebsiteConnector;
  /** A note to the operator (src/ops/notify.ts): every new site, and the first refused build of a chat each day. Must not throw. */
  notifyOps?: NotifyOps;
}

const DAY_MS = 24 * 3_600_000;

/** Told to an owner whose site the check refused (src/server/moderation.ts); the name question is open again. */
const REFUSED: Record<Lang, (channel: string) => string> = {
  bg: (ch) =>
    `Не можем да публикуваме този сайт. Името или текстовете нарушават правилата ни: без измами, без чужди марки, банки или институции, без съдържание за възрастни и без обиди.\n\nАко е грешка, изпратете друго име за обекта и ще опитаме пак. ${ch === "tg" ? "За да спрете: /cancel" : "За да спрете, напишете „отказ“."}`,
  en: (ch) =>
    `We can't publish this site. Its name or texts break our rules: no scams, no brands, banks or public bodies that aren't yours, no adult content and no insults.\n\nIf this is a mistake, send another name for the place and we'll try again. ${ch === "tg" ? "To stop: /cancel" : "To stop, write \u201ccancel\u201d."}`,
};
/** Menu photos sent to the model in one request, all together (the request itself may hold about 32 MB; chat photos are far smaller). */
const MENU_READ_MAX_BYTES = 12 * 1024 * 1024;
const MAX_CATEGORIES = 40;
const MAX_ITEMS = 200;

/** One paid model call from the server's daily allowance (shared with the web wizard); false = none left, the rules do the work. */
async function takeAiQuota(d: BuildDeps, venueId: string): Promise<boolean> {
  if (!d.client) return false;
  const ok = await d.store.bumpRateLimit(aiRateLimitKeys(venueId).global, DAY_MS, AI_GLOBAL_PER_DAY, d.now().toISOString());
  if (!ok) console.error("[builder] the daily AI allowance is used up: building by rules");
  return ok;
}

/** A photo sent while the menu was asked for, loaded for the model. */
interface MenuPhoto {
  media: Media;
  file: ExtractFile;
}

/** The owner's menu-step photos the model can take (a readable image, within the sizes), oldest first. Both model calls get the same list, so a photo keeps its number. */
async function loadMenuPhotos(d: BuildDeps, photos: Media[]): Promise<MenuPhoto[]> {
  const out: MenuPhoto[] = [];
  let total = 0;
  for (const p of photos.slice(0, EXTRACT_MAX_FILES)) {
    const obj = await d.store.readMediaObject(p.storage_path).catch(() => null);
    if (!obj) continue;
    const type = obj.contentType.split(";")[0].trim().toLowerCase() as (typeof IMAGE_MEDIA_TYPES)[number];
    if (!IMAGE_MEDIA_TYPES.includes(type) || obj.bytes.byteLength > EXTRACT_MAX_IMAGE_BYTES) continue;
    if (total + obj.bytes.byteLength > MENU_READ_MAX_BYTES) break;
    total += obj.bytes.byteLength;
    out.push({ media: p, file: { media_type: type, data: Buffer.from(obj.bytes).toString("base64") } });
  }
  return out;
}

/**
 * Puts the menu-step photos where they belong (src/builder/dish-photos.ts): a photo of a dish on that dish (one that has no picture
 * yet), a photo of food that matches no dish and a photo of the place into `extra` (shown with the photos of the place). A photo of a
 * written menu, anything else, and a photo the model did not mention are shown nowhere, as before.
 */
export function applyPlacements(categories: WizardCategory[], photos: readonly Media[], placed: readonly PhotoPlacement[]): { categories: WizardCategory[]; extra: Media[] } {
  const out = categories.map((c) => ({ ...c, items: c.items.map((it) => ({ ...it })) }));
  const flat = out.flatMap((c) => c.items);
  const extra: Media[] = [];
  for (const p of placed) {
    const media = photos[p.photo - 1];
    if (!media || (p.shows !== "dish" && p.shows !== "place")) continue;
    const item = p.shows === "dish" && p.dish > 0 ? flat[p.dish - 1] : undefined;
    if (item && item.image_media_id === null) item.image_media_id = media.id;
    else extra.push(media);
  }
  return { categories: out, extra };
}

/** The menu as the wizard draft accepts it: named sections, names and descriptions within their lengths, nothing empty, within the counts. */
export function tidyMenu(categories: WizardCategory[]): WizardCategory[] {
  return categories
    .map((c) => ({
      ...c,
      name_bg: c.name_bg.trim().slice(0, 80) || (c.name_en.trim() ? "" : "Меню"),
      name_en: c.name_en.trim().slice(0, 80) || (c.name_bg.trim() ? "" : "Menu"),
      items: c.items
        .map((it) => ({ ...it, name_bg: it.name_bg.trim().slice(0, 120), name_en: it.name_en.trim().slice(0, 120), desc_bg: it.desc_bg.trim().slice(0, 400), desc_en: it.desc_en.trim().slice(0, 400) }))
        .filter((it) => it.name_bg || it.name_en)
        .slice(0, MAX_ITEMS),
    }))
    .filter((c) => c.items.length > 0)
    .slice(0, MAX_CATEGORIES);
}

interface Built {
  venue: Venue;
  todos: Todo[];
  /** The dishes that got the owner's own photo, by name in the owner's language (told in the "ready" message). */
  pictured: string[];
  /** Set when the check of the texts read from photos could not run (src/server/moderation.ts). */
  unchecked?: string;
}

type Refusal = Extract<Verdict, { ok: false }>;
/** The texts read from the menu photos were refused: nothing is published. */
class RefusedBuild extends Error {
  constructor(readonly verdict: Refusal) {
    super("refused");
  }
}

async function createSite(d: BuildDeps, venue: Venue, chat: ChatBuild, lang: Lang): Promise<Built> {
  const draft = venue.wizard_draft as WizardDraft;
  const name = draft.name.trim();

  // 1. Details and texts from the answers.
  const composed = await composeSite((await takeAiQuota(d, venue.id)) ? d.client : null, { model: d.model }, { name, lang, answers: chat.answers });

  // 2. The menu: what the owner typed, then what their menu photos show.
  let categories = composed.categories;
  let unpriced = composed.unpriced;
  let unread = false;
  const menuPhotos = await d.store.listMediaByPathPrefix(venue.id, MENU_PREFIX);
  const loaded = menuPhotos.length > 0 && d.client ? await loadMenuPhotos(d, menuPhotos) : [];
  const files = loaded.map((p) => p.file);
  if (menuPhotos.length > 0) {
    const r = d.client && loaded.length > 0 && (await takeAiQuota(d, venue.id)) ? await extractMenu(d.client, { model: d.model }, files) : null;
    if (r && typeof r !== "string") {
      const priced = dropUnpriced(r);
      unpriced += priced.unpriced;
      categories = mergeExtracted(categories, priced.result);
    } else unread = true;
  }
  categories = tidyMenu(categories);

  // 2b. Not every photo sent with the menu is a written menu: many owners send a picture of the dish itself. Such a photo goes on its
  //     dish; food that matches no dish, and a photo of the place sent early, join the photos of the place. One more paid call; when
  //     it cannot be made or fails, nothing is placed (the photos stay stored, and the owner can put them on a dish by chat).
  let extra: Media[] = [];
  const pictured: string[] = [];
  if (d.client && loaded.length > 0 && (await takeAiQuota(d, venue.id))) {
    const dishes = categories.flatMap((c) => c.items.map((it) => ({ name_bg: it.name_bg, name_en: it.name_en, section: c.name_en || c.name_bg })));
    const notes = chat.photo_notes ?? {};
    const placed = await placeMenuPhotos(d.client, { model: d.model }, files, dishes, loaded.map((p) => notes[p.media.id] ?? ""));
    if (placed) {
      const applied = applyPlacements(categories, loaded.map((p) => p.media), placed);
      const had = new Set(categories.flatMap((c) => c.items.filter((it) => it.image_media_id !== null).map((it) => it.key)));
      categories = applied.categories;
      extra = applied.extra;
      for (const it of categories.flatMap((c) => c.items)) if (it.image_media_id !== null && !had.has(it.key)) pictured.push((lang === "bg" ? it.name_bg || it.name_en : it.name_en || it.name_bg).trim());
      // "I could not read your menu photos" is said only when one of them was a written menu.
      if (unread && loaded.length === menuPhotos.length && placed.length === loaded.length && !placed.some((p) => p.shows === "menu")) unread = false;
    }
  }

  // 3. The photos of the place, listed last: the end of an album may still have been arriving when the owner wrote "done".
  const place = [...(await d.store.listMediaByPathPrefix(venue.id, PLACE_PREFIX)), ...extra].slice(0, MAX_PLACE_PHOTOS);

  // 4. The wizard's own draft and publish. The address comes from the name; one taken between the check and the write gets the next.
  const patch: Partial<WizardDraft> = {
    business_type: composed.business_type,
    default_lang: lang,
    address: composed.address,
    phone: composed.phone,
    instagram: composed.instagram,
    hours: composed.hours,
    tagline_bg: composed.tagline_bg,
    tagline_en: composed.tagline_en,
    about_bg: composed.about_bg,
    about_en: composed.about_en,
    texts: { welcome: { bg: composed.welcome_bg, en: composed.welcome_en }, footer_note: { bg: composed.footer_note_bg, en: composed.footer_note_en } },
    cover_media_id: place[0]?.id ?? null,
    gallery_media_ids: place.slice(1).map((m) => m.id),
    categories,
    step: "review",
  };
  // The answers were checked before anything was built (buildSite); what the menu photos say is only known now.
  let unchecked: string | undefined;
  if (d.moderate && loaded.length > 0) {
    const verdict = await d.moderate(draftContent({ ...draft, ...patch, slug: "" }));
    if (!verdict.ok) throw new RefusedBuild(verdict);
    unchecked = verdict.unchecked;
  }

  const lost = new Set<string>();
  let live: Venue | null = null;
  for (let attempt = 0; !live; attempt++) {
    // A publish that failed half-way left its address on our own draft row: it is ours, so it is used again rather than counted as taken.
    const fresh = await d.store.getVenue(venue.id);
    const slug = !slugError(fresh.slug) && !lost.has(fresh.slug) ? fresh.slug : await pickSlug(d.store, name, lost);
    try {
      await updateDraft(d.store, fresh, { ...patch, slug });
      live = (await publishDraft(d.store, await d.store.getVenue(venue.id), d.now(), { chat: true, preview: d.preview !== false })).venue;
    } catch (e) {
      if (!(e instanceof WizardError && e.code === "slug_taken") || attempt >= 3) throw e;
      lost.add(slug);
    }
  }

  const todos: Todo[] = [];
  if (!composed.hoursGiven) todos.push("hours");
  if (unread) todos.push("menu_photos_unread");
  else if (categories.length === 0) todos.push("menu");
  if (unpriced > 0) todos.push("unpriced");
  if (place.length === 0) todos.push("photos");
  if (!composed.address) todos.push("address");
  if (!composed.phone) todos.push("phone");
  if (!composed.about_bg && !composed.about_en) todos.push("texts");
  // A preview site starts no trial of its own (publishDraft). Its social media part follows billing when that is not free.
  if (isPreview(live) && chat.part === "both" && d.afterCreated) await d.afterCreated(live).catch((e) => console.error(`[builder] afterCreated failed: ${e instanceof Error ? e.message : "error"}`));
  return { venue: live, todos, pictured, unchecked };
}

/**
 * Social media only: the draft becomes a live venue without a website (site_mode "none"), at an address from its name. With `own`, the
 * website the owner already has, it becomes a venue with that site (site_mode "own"), like path B of /start.
 */
async function createUnbuilt(d: BuildDeps, venue: Venue, lang: Lang, own?: Pick<Venue, "site_url" | "site_platform">): Promise<Built> {
  const name = (venue.wizard_draft as WizardDraft).name.trim();
  const lost = new Set<string>();
  let live: Venue | null = null;
  for (let attempt = 0; !live; attempt++) {
    const slug = await pickSlug(d.store, name, lost);
    try {
      live = await d.store.updateVenue(venue.id, { slug, name, default_lang: lang, tz: "Europe/Sofia", ...(own ? { site_mode: "own" as const, ...own } : { site_mode: "none" as const }), created_via: "chat", status: "live", wizard_draft: null });
    } catch (e) {
      if (!(e instanceof SlugTakenError) || attempt >= 3) throw e;
      lost.add(slug);
    }
  }
  if (d.afterCreated) await d.afterCreated(live).catch((e) => console.error(`[builder] afterCreated failed: ${e instanceof Error ? e.message : "error"}`));
  return { venue: live, todos: [], pictured: [] };
}

/** Builds what the chat's answers ask for and tells the owner. Does nothing when the build is not waiting (cancelled, already built). */
export async function buildSite(d: BuildDeps, venueId: string, chatRef: string): Promise<void> {
  let venue: Venue;
  try {
    venue = await d.store.getVenue(venueId);
  } catch {
    return; // cancelled between "done" and now
  }
  const chat = chatBuildOf(venue);
  if (!chat || chat.step !== "building") return;
  const member = await d.store.findMember(chatRef).catch(() => null);
  const lang = baseLang(member?.lang ?? venue.wizard_draft?.default_lang ?? "bg");
  const c = builderCopy(lang);
  const channel = channelOf(chatRef);
  const social = chat.part === "social";
  const own = chat.part === "own" ? (chat.site_url ?? "") : null;
  const name = (venue.wizard_draft as WizardDraft).name.trim();
  /** Nothing was published: the name question is open again (another name starts another try and another check). */
  const refuse = async (verdict: Refusal) => {
    console.log(`[builder] refused for ${maskRef(chatRef)} (${verdict.by}): ${verdict.reason}`);
    try {
      await d.store.updateVenue(venueId, { wizard_draft: { ...(venue.wizard_draft as WizardDraft), chat: { ...chat, step: "name", building_at: null } } });
    } catch (r) {
      console.error(`[builder] could not reopen the refused build of ${venueId}: ${r instanceof Error ? r.message : String(r)}`);
    }
    await d.messenger.send(chatRef, REFUSED[lang](channel));
    // One note per chat per day: a stranger who keeps trying does not flood the operator's chat.
    const first = await d.store.bumpRateLimit(`ops:refused:${chatRef}`, DAY_MS, 1, d.now().toISOString()).catch(() => true);
    if (first && d.notifyOps)
      await d.notifyOps({ subject: `Refused a chat-built site: ${name || "(no name)"}`, lines: [`Why: ${verdict.reason} (${verdict.by})`, `Chat: ${maskRef(chatRef)}`, "Nothing was published. The owner was asked for another name."] }).catch(() => {});
  };
  // The website is looked at before anything is created: a mistyped address is asked for again.
  let site: Extract<InspectResult, { ok: true }> | null = null;
  if (own !== null && d.websites) {
    const r = await d.websites.inspect(own).catch((e) => {
      console.error(`[builder] could not look at the owner's website: ${e instanceof Error ? e.message : String(e)}`);
      return null;
    });
    if (r && !r.ok) {
      const again: ChatBuild = { ...chat, step: "link", building_at: null };
      delete again.site_url;
      await d.store.updateVenue(venueId, { wizard_draft: { ...(venue.wizard_draft as WizardDraft), chat: again } });
      await d.messenger.send(chatRef, c.linkFailed(r.reason[lang]));
      return;
    }
    site = r;
  }
  let unchecked: string | undefined;
  if (d.moderate) {
    const verdict = await d.moderate({ name, texts: social ? [] : own !== null ? [own] : Object.values(chat.answers) });
    if (!verdict.ok) return refuse(verdict);
    unchecked = verdict.unchecked;
  }
  try {
    if (own !== null && (!site || !d.websites)) throw new Error("the owner's website was not looked at");
    const { venue: live, todos, pictured, unchecked: photosUnchecked } = social ? await createUnbuilt(d, venue, lang) : site ? await createUnbuilt(d, venue, lang, { site_url: site.url, site_platform: platformFor(site.platform) }) : await createSite(d, venue, chat, lang);
    const token = await d.store.getAdminToken(live.id);
    const admin = adminUrl(d.baseUrl, live.slug, token);
    const connect = d.instagramConnect?.(live.id) ?? null;
    console.log(`[builder] ${social || site ? "venue" : "site"} created for ${maskRef(chatRef)}: ${live.slug}`);
    if (d.notifyOps)
      await d
        .notifyOps({
          subject: `New ${social ? "social media venue" : site ? "venue with its own site" : isPreview(live) ? "preview site" : "site"}: ${live.name}`,
          lines: [social ? `Address: ${live.slug} (no website)` : site ? `Address: ${live.slug} (own site: ${site.url})` : publicUrl(d.baseUrl, live.slug), `Built in the chat (${channel}).`, ...((unchecked ?? photosUnchecked) ? [uncheckedLine((unchecked ?? photosUnchecked) as string)] : []), "", "To delete it:", deleteCommand(live.slug)],
        })
        .catch(() => {});
    if (social) {
      await d.messenger.send(chatRef, copy(lang).welcomeSocial(keep(live.name), admin, channel));
      await d.messenger.send(chatRef, connect ? c.socialNextLink(connect) : c.socialNext);
      return;
    }
    if (site && d.websites) {
      for (const text of [c.ownReady(keep(live.name), admin), ...ownSiteMessages(d.websites, site, { venueId: live.id, chatRef, baseUrl: d.baseUrl, lang })]) await d.messenger.send(chatRef, text);
      return;
    }
    if (!isPreview(live)) d.startDeploy?.(live.id);
    const parts = [c.ready(keep(live.name), publicUrl(d.baseUrl, live.slug))];
    if (pictured.length > 0) parts.push(c.dishPhotos(pictured.map((n) => keep(n))));
    if (isPreview(live)) parts.push(c.previewNote(PREVIEW_DAYS, PREVIEW_CHANGE_LIMIT, goLiveLine(d.store.billingConfig, live.slug, lang)));
    if (todos.length > 0) parts.push([c.todoHead, ...todos.map((t) => `• ${c.todo[t]}`)].join("\n"));
    parts.push(c.next(channel));
    parts.push(c.dashboard(admin));
    if (chat.part === "both") parts.push(connect ? c.socialTooLink(connect) : c.socialToo);
    await d.messenger.send(chatRef, parts.join("\n\n"));
  } catch (e) {
    if (e instanceof RefusedBuild) return refuse(e.verdict);
    console.error(`[builder] build failed for ${venueId}: ${e instanceof WizardError ? `${e.code} ${e.errors.map((x) => x.path).join(",")}` : e instanceof Error ? e.message : String(e)}`);
    // The last question is opened again: "done" (or the name, for social media only) starts another attempt with the same answers.
    try {
      const fresh = await d.store.getVenue(venueId);
      const open = chatBuildOf(fresh);
      if (open) await d.store.updateVenue(venueId, { wizard_draft: { ...(fresh.wizard_draft as WizardDraft), chat: { ...open, step: social || own !== null ? "name" : "photos", building_at: null } } });
    } catch (r) {
      console.error(`[builder] could not reopen the build of ${venueId}: ${r instanceof Error ? r.message : String(r)}`);
    }
    await d.messenger.send(chatRef, social || own !== null ? c.failedSocial : c.failed);
  }
}
