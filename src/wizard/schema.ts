// src/wizard/schema.ts
// Shared by the wizard UI (client), the API routes and publish. No secrets, no store access, no template imports
// (src/templates loads next/font, which server code and plain node never import).
import { z } from "zod";
import { namesTown } from "../builder/town";
import { blockedTerm } from "../domain/blocked-names";
import { isAllergenCode } from "../domain/allergens";
import { isValidHours } from "../domain/hours";
import { PRICE_MAX, PRICE_MIN, round2 } from "../domain/pricing";
import { BUSINESS_TYPES, LANGS, TEMPLATE_IDS, WEEKDAYS, type BusinessType, type Lang, type TemplateId, type WeekHours, type Weekday } from "../domain/types";
import { DEFAULT_HOURS } from "../store/types";

/** 2–39 chars: lowercase letters and digits, single dashes only between them (no leading, trailing or doubled dash). */
export const SLUG_RE = /^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){1,38}$/;
export const RESERVED_SLUGS = ["new", "admin", "api", "embed", "draft", "demo", "www", "static", "_next", "privacy", "data-deletion", "terms", "start", "login", "dashboard", "onboarding", "auth", "app", "billing", "pricing", "ops", "mail", "send", "rsend"];
/** Placeholder slug of an unpublished draft: `draft-<8 hex>`. Never accepted as the final address. */
export const DRAFT_SLUG_PREFIX = "draft-";
const HEX = /^#[0-9a-fA-F]{6}$/;
/**
 * Largest image the wizard uploads (R25). Below Vercel's ~4.5 MB request body cap so the platform never answers first.
 * The Telegram path keeps MAX_IMAGE_BYTES (5 MB) in src/bot/media.ts.
 */
export const WIZARD_MAX_IMAGE_BYTES = 4 * 1024 * 1024;

/**
 * R25 (amended): menu extraction accepts at most 3 MB of decoded file bytes per request, all files together, which is
 * about 4 MB of base64 JSON and stays under Vercel's 4.5 MB request body limit. The client downscales to fit.
 */
export const EXTRACT_MAX_TOTAL_BYTES = 3 * 1024 * 1024;

/**
 * Copy of `def.accentDefault` from src/templates/<id>/index.ts, kept here so server code never imports next/font.
 * test/wizard-schema.test.ts asserts the two stay equal.
 */
export const TEMPLATE_ACCENT_DEFAULTS: Record<TemplateId, string> = {
  classic: "#2f6b4f",
  nocturne: "#d9a05b",
  lumen: "#2e5e4e",
  furna: "#b8432a",
  mehana: "#6e1f1b",
  kvartal: "#c23a1c",
  crema: "#1e6e4b",
};

/**
 * The accent after switching designs `from` → `to`: one still on the old design's default (compared case-insensitively)
 * follows the new design's default; any other accent is the owner's choice and stays. Shared by the wizard Look step and
 * the dashboard template switch.
 */
export function accentAfterTemplateSwitch(accent: string, from: TemplateId, to: TemplateId): string {
  return accent.toLowerCase() === TEMPLATE_ACCENT_DEFAULTS[from].toLowerCase() ? TEMPLATE_ACCENT_DEFAULTS[to] : accent;
}

/** The accent presets the Look step offers after the design's own default; template tests check every design against them. */
export const LOOK_ACCENT_PRESETS: readonly string[] = ["#2f6b4f", "#8f5c10", "#a4442c", "#1d4ed8", "#6b21a8", "#1d2a24"];

export type WizardStep = "template" | "basics" | "look" | "hours" | "menu" | "texts" | "photos" | "review" | "done";
export const WIZARD_STEPS: readonly WizardStep[] = ["template", "basics", "look", "hours", "menu", "texts", "photos", "review", "done"];

export interface WizardItem {
  key: string;
  name_bg: string;
  name_en: string;
  desc_bg: string;
  desc_en: string;
  price_eur: number;
  allergens: number[];
  image_media_id: string | null;
  /** Only a website add-on's prefill sets it: false = the dish is hidden on the live venue and stays hidden. Absent = shown. */
  active?: boolean;
}
export interface WizardCategory {
  key: string;
  name_bg: string;
  name_en: string;
  items: WizardItem[];
  /** Like WizardItem.active, for a hidden category. */
  active?: boolean;
}
/** The questions of a site built in the chat (src/builder), in the order they are asked. "building" = the answers are in and the site is being made. */
export const CHAT_BUILD_STEPS = ["part", "name", "type", "address", "hours", "contact", "special", "menu", "photos", "building"] as const;
export type ChatBuildStep = (typeof CHAT_BUILD_STEPS)[number];
/** What the owner wants Claudia for: a website, their social media, or both. */
export const CHAT_BUILD_PARTS = ["site", "social", "both"] as const;
export type ChatBuildPart = (typeof CHAT_BUILD_PARTS)[number];
/** Longest answer kept per question (a typed menu may be longer than the rest). */
export const CHAT_ANSWER_MAX = 1200;
export const CHAT_MENU_MAX = 6000;
/** Longest caption kept with a menu-step photo, and how many are kept (a few more than the photos one build takes). */
export const CHAT_PHOTO_NOTE_MAX = 300;
export const CHAT_PHOTO_NOTES_MAX = 12;
/**
 * A site being built in the chat: the open question and the owner's answers as they wrote them (src/builder turns them into the
 * draft's fields when the last one is in). Written by the server only; the wizard's PUT patch cannot write it.
 */
export interface ChatBuild {
  /** The owner's chat. */
  chat_ref: string;
  step: ChatBuildStep;
  part: ChatBuildPart;
  answers: { type: string; address: string; hours: string; contact: string; special: string; menu: string };
  /** Builds started so far: each one claims its own number, so two "done" messages never build twice and a failed build can be tried again. */
  attempt: number;
  /** When the current build started (ISO); a build that died is started again after BUILD_STALE_MS. */
  building_at: string | null;
  /**
   * Messages in a row that did not answer the open question (the owner wrote about another question, or nothing we could file):
   * the question is asked again once, then the builder moves on (src/builder/flow.ts). Absent = 0.
   */
  misses?: number;
  /**
   * The town of an address that came without one ("ул. Шипка 12"): "open" while Claudia waits for it, "done" once it was asked
   * (answered or not), so it is asked once per build. Absent = not asked yet.
   */
  ask_town?: "open" | "done";
  /**
   * The owner's own words sent with a photo while the menu was asked for ("нашата сьомга"), by the photo's media id. They tell the
   * build which dish a photo shows (src/builder/dish-photos.ts). Absent = no photo came with words.
   */
  photo_notes?: Record<string, string>;
}

export interface WizardDraft {
  template: TemplateId;
  business_type: BusinessType;
  name: string;
  slug: string;
  default_lang: Lang;
  address: string;
  /** Asked next to the address and joined to it on the site (addressLine). Absent in drafts from before the field. */
  city?: string;
  phone: string;
  instagram: string;
  maps_url: string;
  hours: WeekHours;
  theme: { accent: string };
  tagline_bg: string;
  tagline_en: string;
  about_bg: string;
  about_en: string;
  texts: { welcome: { bg: string; en: string }; footer_note: { bg: string; en: string } };
  logo_media_id: string | null;
  cover_media_id: string | null;
  gallery_media_ids: string[];
  categories: WizardCategory[];
  /** Last step the owner reached. */
  step: WizardStep;
  /**
   * Website add-on only (startDraftForVenue): how many images the venue already had when the draft began, so the draft's own upload
   * limit (MAX_DRAFT_MEDIA) counts only what is uploaded afterwards. Set by the server; the PUT patch cannot write it.
   */
  media_base?: number;
  /** Only on a draft that is being built in the chat (src/builder). Set by the server; the PUT patch cannot write it. */
  chat?: ChatBuild;
}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const DayHoursSchema = z.object({ open: z.string().regex(HHMM), close: z.string().regex(HHMM) }).nullable();
export const WeekHoursSchema = z
  .object(Object.fromEntries(WEEKDAYS.map((d) => [d, DayHoursSchema])) as Record<Weekday, typeof DayHoursSchema>)
  .refine((h) => isValidHours(h), { message: "open must be before close" });

const Key = z.string().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/);
const Price = z
  .number()
  .finite()
  .min(PRICE_MIN)
  .max(PRICE_MAX)
  .refine((p) => round2(p) === p, { message: "at most two decimals" });
const Allergens = z
  .array(z.number().int().refine(isAllergenCode, { message: "allergen codes are 1–14" }))
  .max(14)
  .refine((a) => new Set(a).size === a.length, { message: "no repeats" });
const Short = (max: number) => z.string().max(max);
const SlugSchema = z.string().regex(SLUG_RE).refine((s) => !RESERVED_SLUGS.includes(s), { message: "reserved" });
const Pair = z.object({ bg: Short(400), en: Short(400) });

export const WizardItemSchema = z.object({
  key: Key,
  name_bg: Short(120),
  name_en: Short(120),
  desc_bg: Short(400),
  desc_en: Short(400),
  price_eur: Price,
  allergens: Allergens,
  image_media_id: z.string().max(64).nullable(),
  active: z.boolean().optional(),
});
export const WizardCategorySchema = z.object({ key: Key, name_bg: Short(80), name_en: Short(80), items: z.array(WizardItemSchema).max(200), active: z.boolean().optional() });

export const ChatBuildSchema = z.object({
  chat_ref: z.string().min(1).max(200),
  step: z.enum(CHAT_BUILD_STEPS),
  part: z.enum(CHAT_BUILD_PARTS),
  answers: z.object({ type: Short(CHAT_ANSWER_MAX), address: Short(CHAT_ANSWER_MAX), hours: Short(CHAT_ANSWER_MAX), contact: Short(CHAT_ANSWER_MAX), special: Short(CHAT_ANSWER_MAX), menu: Short(CHAT_MENU_MAX) }),
  attempt: z.number().int().min(0).max(1000),
  building_at: z.string().max(40).nullable(),
  misses: z.number().int().min(0).max(1000).optional(),
  ask_town: z.enum(["open", "done"]).optional(),
  photo_notes: z
    .record(z.string().min(1).max(64), Short(CHAT_PHOTO_NOTE_MAX))
    .refine((o) => Object.keys(o).length <= CHAT_PHOTO_NOTES_MAX, { message: "too many photo notes" })
    .optional(),
}) satisfies z.ZodType<ChatBuild>;

export const WizardDraftSchema = z.object({
  template: z.enum(TEMPLATE_IDS),
  business_type: z.enum(BUSINESS_TYPES),
  name: Short(80),
  slug: z.union([z.literal(""), SlugSchema]),
  default_lang: z.enum(LANGS),
  address: Short(200),
  city: Short(60).optional(),
  phone: Short(40),
  instagram: Short(60),
  maps_url: z.union([z.literal(""), z.url({ protocol: /^https?$/ }).max(500)]), // rendered as an href: http(s) only
  hours: WeekHoursSchema,
  theme: z.object({ accent: z.string().regex(HEX) }),
  tagline_bg: Short(160),
  tagline_en: Short(160),
  about_bg: Short(2000),
  about_en: Short(2000),
  texts: z.object({ welcome: Pair, footer_note: Pair }),
  logo_media_id: z.string().max(64).nullable(),
  cover_media_id: z.string().max(64).nullable(),
  gallery_media_ids: z.array(z.string().max(64)).max(40),
  categories: z.array(WizardCategorySchema).max(40),
  step: z.enum(WIZARD_STEPS),
  media_base: z.number().int().min(0).max(100000).optional(),
  chat: ChatBuildSchema.optional(),
}) satisfies z.ZodType<WizardDraft>;
/** PUT body: any subset of the draft; unknown keys are dropped. */
export const WizardPatchSchema = WizardDraftSchema.omit({ media_base: true, chat: true }).partial();

export function emptyDraft(template: TemplateId): WizardDraft {
  return {
    template,
    business_type: "cafe",
    name: "",
    slug: "",
    default_lang: "bg",
    address: "",
    city: "",
    phone: "",
    instagram: "",
    maps_url: "",
    hours: structuredClone(DEFAULT_HOURS),
    theme: { accent: TEMPLATE_ACCENT_DEFAULTS[template] },
    tagline_bg: "",
    tagline_en: "",
    about_bg: "",
    about_en: "",
    texts: { welcome: { bg: "", en: "" }, footer_note: { bg: "", en: "" } },
    logo_media_id: null,
    cover_media_id: null,
    gallery_media_ids: [],
    categories: [],
    step: "basics",
  };
}

export interface PublishError {
  path: string;
  bg: string;
  en: string;
}

/** The wizard step that owns a validation path (for "Fix" links and per-step blocking). */
export function stepForPath(path: string): WizardStep {
  const head = path.split(".")[0];
  if (["name", "slug", "default_lang", "address", "city", "phone", "instagram", "maps_url", "business_type"].includes(head)) return "basics";
  if (["theme", "logo_media_id", "cover_media_id", "template"].includes(head)) return "look";
  if (head === "hours") return "hours";
  if (head === "categories") return "menu";
  if (["tagline_bg", "tagline_en", "about_bg", "about_en", "texts"].includes(head)) return "texts";
  if (head === "gallery_media_ids") return "photos";
  return "review";
}

/** When one language is empty the other is used for both, so nothing on the site is ever blank. */
export function bothLangs(bg: string, en: string): { bg: string; en: string } {
  const b = bg.trim();
  const e = en.trim();
  return { bg: b || e, en: e || b };
}

/** Why a slug cannot be the final address (format, reserved word or the draft placeholder); null when it can. */
export function slugError(slug: string): { bg: string; en: string } | null {
  if (!SLUG_RE.test(slug)) return { bg: "Адресът трябва да е от 2 до 39 знака: малки латински букви, цифри и единични тирета между тях.", en: "The address must be 2–39 characters: lowercase letters, digits and single dashes between them." };
  if (RESERVED_SLUGS.includes(slug) || slug.startsWith(DRAFT_SLUG_PREFIX)) return { bg: "Този адрес е запазен. Изберете друг.", en: "This address is reserved. Choose another." };
  // Brands, banks, the state, scam and adult words (src/domain/blocked-names.ts): a stranger's site must not pass for one of them.
  if (blockedTerm(slug)) return { bg: "Този адрес не може да се използва. Изберете друг.", en: "This address cannot be used. Choose another." };
  return null;
}

/** `allowEmptyMenu`: a site built in the chat may go up without dishes (the owner adds them by chat afterwards); the wizard never passes it. */
export function validateForPublish(d: WizardDraft, opts: { allowEmptyMenu?: boolean } = {}): { ok: true } | { ok: false; errors: PublishError[] } {
  const errors: PublishError[] = [];
  const push = (path: string, bg: string, en: string) => {
    if (!errors.some((e) => e.path === path)) errors.push({ path, bg, en });
  };
  if (!d.name.trim()) push("name", "Въведете името на заведението.", "Enter the venue's name.");
  const slugErr = slugError(d.slug);
  if (slugErr) push("slug", slugErr.bg, slugErr.en);
  // The chat asks for a missing town itself, once, and goes on without it (src/builder/flow.ts).
  if (!opts.allowEmptyMenu && d.address.trim() && !d.city?.trim() && !namesTown(d.address)) push("city", "Въведете града.", "Enter the city.");
  if (!isValidHours(d.hours)) push("hours", "Проверете работното време: отварянето трябва да е преди затварянето.", "Check the opening hours: opening must be before closing.");
  if (!HEX.test(d.theme.accent)) push("theme.accent", "Цветът трябва да е във вид #rrggbb.", "The colour must look like #rrggbb.");
  if (!opts.allowEmptyMenu && !d.categories.some((c) => c.items.length > 0)) push("categories", "Добавете поне един продукт в менюто.", "Add at least one menu item.");
  const catKeys = new Set<string>();
  d.categories.forEach((c, i) => {
    if (catKeys.has(c.key)) push(`categories.${i}.key`, "Повтарящ се ключ на категория.", "Duplicate category key.");
    catKeys.add(c.key);
    if (!c.name_bg.trim() && !c.name_en.trim()) push(`categories.${i}.name`, "Дайте име на категорията.", "Give the category a name.");
    const itemKeys = new Set<string>();
    c.items.forEach((it, j) => {
      if (itemKeys.has(it.key)) push(`categories.${i}.items.${j}.key`, "Повтарящ се ключ на продукт.", "Duplicate item key.");
      itemKeys.add(it.key);
      if (!it.name_bg.trim() && !it.name_en.trim()) push(`categories.${i}.items.${j}.name`, "Дайте име на ястието.", "Give the dish a name.");
      if (!Number.isFinite(it.price_eur) || it.price_eur < PRICE_MIN || it.price_eur > PRICE_MAX || round2(it.price_eur) !== it.price_eur)
        push(`categories.${i}.items.${j}.price_eur`, `Цената трябва да е между ${PRICE_MIN.toFixed(2)} и ${PRICE_MAX.toFixed(2)} € с до два знака.`, `The price must be between ${PRICE_MIN.toFixed(2)} and ${PRICE_MAX.toFixed(2)} € with at most two decimals.`);
      if (!it.allergens.every(isAllergenCode) || new Set(it.allergens).size !== it.allergens.length) push(`categories.${i}.items.${j}.allergens`, "Алергените са кодове от 1 до 14, без повторения.", "Allergens are codes 1–14 without repeats.");
    });
  });
  // Anything the field checks above did not cover (lengths, URL shape, enums).
  const parsed = WizardDraftSchema.safeParse(d);
  if (!parsed.success) for (const i of parsed.error.issues) push(i.path.map(String).join("."), "Невалидна стойност.", "Invalid value.");
  return errors.length ? { ok: false, errors } : { ok: true };
}
