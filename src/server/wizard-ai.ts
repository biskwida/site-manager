// src/server/wizard-ai.ts
// Claude-backed wizard steps: menu extraction from photos/PDF or a link and "Write for me" texts. The app/api/new/[id]/{extract,texts}
// routes run requireDraft (src/server/wizard.ts) and call these; the client is injected (ServerDeps.anthropic) so tests use a fake.
// Nothing is stored here: PDFs and photos are read in memory and sent to Claude only. Never log file contents, facts or model
// output; the helpers log only errorSummary / issue counts, and this module logs nothing.
import type Anthropic from "@anthropic-ai/sdk";
import type { Venue } from "../domain/types";
import { base64Bytes, checkExtractFiles, EXTRACT_MAX_FILES, ExtractFilesSchema, extractMenu, type ExtractFile } from "../wizard/extract";
import { EXTRACT_MAX_TOTAL_BYTES } from "../wizard/schema";
import { problemText, type MenuRead, type MenuReader } from "../menu-import/reader";
import { draftTexts, TEXTS_MAX_FACTS } from "../wizard/texts";
import { ALREADY_PUBLISHED, isOpenDraft, WizardError, wizardErrorResponse, type WizardDeps } from "./wizard";

export interface WizardAiDeps extends Pick<WizardDeps, "store" | "now"> {
  /** null when ANTHROPIC_API_KEY is not set (offline mode): the routes answer 503 and the UI hides the buttons. */
  anthropic: Anthropic | null;
  model: string;
  /** Opens a menu's link and reads the page (src/menu-import). Absent or null = only the files themselves are read. */
  reader?: MenuReader | null;
}

/**
 * Largest extract body worth reading: EXTRACT_MAX_TOTAL_BYTES (3 MB, src/wizard/schema.ts, R25 amended) as base64 is 4 MB,
 * plus JSON framing. A larger declared content-length is refused unread. The 3 MB total itself is checked after parsing.
 */
export const EXTRACT_MAX_BODY = 4 * 1024 * 1024 + 64 * 1024;

/** Paid model calls: per draft per hour, and for the whole server per day. Counted only for valid requests, just before the call. */
export const AI_PER_DRAFT_PER_HOUR = 20;
export const AI_GLOBAL_PER_DAY = 500;
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
export function aiRateLimitKeys(venueId: string): { draft: string; global: string } {
  return { draft: `ai:${venueId}`, global: "ai:global" };
}

const NO_STORE = { "cache-control": "no-store" };

const UNAVAILABLE = () => new WizardError("ai_unavailable", 503, "Помощта с изкуствен интелект не е включена на този сървър.", "AI help is not enabled on this server.");
const TOTAL_TOO_LARGE = () =>
  new WizardError("too_large", 400, "Файловете могат да са общо до 3 MB. Изберете по-малки снимки или по-малко наведнъж.", "Files can be up to 3 MB in total. Choose smaller photos or fewer at a time.");
const RATE_LIMITED = () => new WizardError("ai_rate_limited", 429, "Твърде много заявки към асистента, опитайте след малко.", "Too many assistant requests, try again in a little while.");

/** The draft's hourly quota alone: the menu reader asks for the global one before each of its model calls. */
async function takeDraftQuota(d: WizardAiDeps, venueId: string): Promise<void> {
  if (!(await d.store.bumpRateLimit(aiRateLimitKeys(venueId).draft, HOUR_MS, AI_PER_DRAFT_PER_HOUR, d.now().toISOString()))) throw RATE_LIMITED();
}
/** The draft's hourly quota first; the global daily one is bumped only when the draft is within its own, so one noisy draft cannot use it up. */
async function takeAiQuota(d: WizardAiDeps, venueId: string): Promise<void> {
  await takeDraftQuota(d, venueId);
  if (!(await globalQuota(d, venueId))) throw RATE_LIMITED();
}
const globalQuota = (d: WizardAiDeps, venueId: string) => d.store.bumpRateLimit(aiRateLimitKeys(venueId).global, DAY_MS, AI_GLOBAL_PER_DAY, d.now().toISOString());

/** A menu the reader took from a link, for the owner to check. The dishes without a price are left out, and named in the notes. */
function reviewOf(r: Extract<MenuRead, { ok: true }>) {
  const names = r.unpriced.slice(0, 20).join(", ");
  const bg = [names && `Без цена, затова не са тук: ${names}.`, r.partial && "Част от менюто не успяхме да прочетем. Проверете какво липсва."];
  const en = [names && `Left out because they have no price: ${names}.`, r.partial && "Part of the menu could not be read. Check what is missing."];
  const join = (own: string, more: (string | false)[]) => [own, ...more].filter(Boolean).join(" ");
  return { ...r.menu, notes_bg: join(r.menu.notes_bg, bg), notes_en: join(r.menu.notes_en, en) };
}
const BAD_FILES = () => new WizardError("bad_request", 400, "Качете снимки (JPEG, PNG, WebP, GIF) или PDF.", "Upload images (JPEG, PNG, WebP, GIF) or a PDF.");

/** POST /api/new/[id]/extract `{ files: [{ media_type, data }] }` or `{ url }` (the link of a digital menu) → `ExtractResult` for the owner to review (never inserted here). */
export async function handleExtract(req: Request, d: WizardAiDeps, venue: Venue): Promise<Response> {
  try {
    if (!isOpenDraft(venue)) throw ALREADY_PUBLISHED(venue.slug);
    if (!d.anthropic) throw UNAVAILABLE();
    const declared = Number(req.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > EXTRACT_MAX_BODY) throw TOTAL_TOO_LARGE();
    const body = (await req.json().catch(() => null)) as { files?: unknown; url?: unknown } | null;
    if (typeof body?.url === "string") {
      if (!d.reader) throw UNAVAILABLE();
      await takeDraftQuota(d, venue.id);
      const read = await d.reader.read({ link: body.url.trim().slice(0, 2048) }, () => globalQuota(d, venue.id));
      if (!read.ok) throw read.code === "busy" ? RATE_LIMITED() : new WizardError("menu_unreadable", 422, problemText(read.code, "bg"), problemText(read.code, "en"));
      return Response.json(reviewOf(read), { headers: NO_STORE });
    }
    // A wrong file count gets its own message; checkExtractFiles answers on the count before it looks at any file.
    if (Array.isArray(body?.files) && (body.files.length === 0 || body.files.length > EXTRACT_MAX_FILES)) {
      const why = checkExtractFiles(body.files as ExtractFile[]);
      if (why) throw new WizardError(why.code, 400, why.bg, why.en);
    }
    const parsed = ExtractFilesSchema.safeParse(body);
    if (!parsed.success) throw BAD_FILES();
    const files = parsed.data.files;
    const limit = checkExtractFiles(files);
    if (limit) throw new WizardError(limit.code, 400, limit.bg, limit.en);
    if (files.reduce((sum, f) => sum + base64Bytes(f.data), 0) > EXTRACT_MAX_TOTAL_BYTES) throw TOTAL_TOO_LARGE();
    // A photo of the QR code on the tables: the menu behind it is read. When that fails, the photos are read as they are.
    const link = d.reader ? await d.reader.findLink(files.map((f) => ({ type: f.media_type, bytes: new Uint8Array(Buffer.from(f.data, "base64")) }))) : null;
    if (d.reader && link) {
      await takeDraftQuota(d, venue.id);
      const read = await d.reader.read({ link }, () => globalQuota(d, venue.id));
      if (read.ok) return Response.json(reviewOf(read), { headers: NO_STORE });
    }
    await takeAiQuota(d, venue.id);
    const r = await extractMenu(d.anthropic, { model: d.model }, files);
    if (r === "refused") throw new WizardError("refused", 422, "Не мога да обработя тези файлове. Опитайте с други снимки.", "I can't work with these files. Try different photos.");
    if (r === "error") throw new WizardError("ai_error", 502, "Не успях да прочета менюто. Опитайте отново след малко.", "I couldn't read the menu. Please try again in a moment.");
    return Response.json(r, { headers: NO_STORE });
  } catch (e) {
    return wizardErrorResponse(e);
  }
}

/** POST /api/new/[id]/texts `{ facts }` → `DraftTexts`, written for the draft's default language first. */
export async function handleTexts(req: Request, d: WizardAiDeps, venue: Venue): Promise<Response> {
  try {
    if (!isOpenDraft(venue)) throw ALREADY_PUBLISHED(venue.slug);
    if (!d.anthropic) throw UNAVAILABLE();
    const body = (await req.json().catch(() => null)) as { facts?: unknown } | null;
    const facts = typeof body?.facts === "string" ? body.facts.trim() : "";
    if (!facts) throw new WizardError("bad_request", 400, "Напишете няколко факта за заведението.", "Write a few facts about the venue.");
    if (facts.length > TEXTS_MAX_FACTS) throw new WizardError("bad_request", 400, `Фактите са до ${TEXTS_MAX_FACTS} знака.`, `Facts are limited to ${TEXTS_MAX_FACTS} characters.`);
    const lang = venue.wizard_draft?.default_lang ?? venue.default_lang;
    await takeAiQuota(d, venue.id);
    const r = await draftTexts(d.anthropic, { model: d.model }, facts, lang);
    if (r === "refused") throw new WizardError("refused", 422, "Не мога да напиша текст по тези факти. Опитайте с други.", "I can't write from these facts. Try different ones.");
    if (r === "error") throw new WizardError("ai_error", 502, "Не успях да напиша текстовете. Опитайте отново след малко.", "I couldn't write the texts. Please try again in a moment.");
    return Response.json(r, { headers: NO_STORE });
  } catch (e) {
    return wizardErrorResponse(e);
  }
}
