// src/agent/menu-import-tools.ts
// import_menu: "we already have a menu". The owner sends the link of their digital menu, a photo of the QR code on their tables, a PDF
// or photos of the printed menu; the tool reads all of it (src/menu-import/reader.ts), compares it with the site (src/menu-import/plan.ts)
// and proposes everything as ONE change set with ✅ / ✏️ / ❌. The model never copies dishes by hand, so none is lost or made up on the way.
// Only names, descriptions, prices and allergens are taken: the pictures and the design of the old menu may belong to its provider.
import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { tr } from "../domain/format";
import { planMenuImport } from "../menu-import/plan";
import { problemText, sniffFile, type RawFile } from "../menu-import/reader";
import { AI_GLOBAL_PER_DAY, aiRateLimitKeys } from "../server/wizard-ai";
import { EXTRACT_MAX_FILES, EXTRACT_MAX_IMAGE_BYTES } from "../wizard/extract";
import type { AgentDeps, ToolKit } from "./tools";

const DAY_MS = 24 * 3_600_000;
/** Menus one venue may have read per day: each is several paid model calls and may open a page. */
export const IMPORTS_PER_VENUE_PER_DAY = 10;

export const ImportMenuSchema = z.object({
  link: z.string().max(2048).optional().describe("The address of the menu, exactly as the owner wrote it"),
  media_ids: z.array(z.string()).max(EXTRACT_MAX_FILES).optional().describe("Photos the owner sent: of the menu's pages, or of its QR code (the tool reads the code itself)"),
  pdf: z.boolean().optional().describe("true when the owner attached a PDF to this message"),
  replace_all: z.boolean().optional().describe("true ONLY when the owner says the imported menu replaces the whole menu on the site: dishes it does not have are then removed"),
});

export function menuImportTools(d: AgentDeps, k: ToolKit) {
  const reader = d.menuReader;
  if (!reader) return [];

  /** Where the owner can see the whole menu before ✅: the message shows long sections shortened. */
  const previewLine = async (setId: string): Promise<string> => {
    const venue = await d.store.getVenue(d.venueId);
    if (venue.site_mode !== "claudia") return "";
    // The same rule as the dashboard link: an owner with an account signs in, everyone else has the key in the link.
    const account = await d.store.hasOwnerAccount(venue.id).catch(() => false);
    const key = account ? "" : `&key=${encodeURIComponent(await d.store.getAdminToken(venue.id))}`;
    const url = `${d.baseUrl}/${venue.slug}/menu?draft=${encodeURIComponent(setId)}${key}`;
    return `${tr(k.lang, "Вижте цялото меню преди да го пуснете:", "See the whole menu before you put it live:")}\n${url}`;
  };

  const importMenu = betaZodTool({
    name: "import_menu",
    description: "Copies a whole menu the owner already has onto the site: from the link of their digital menu, a photo of its QR code, a PDF attached to this message, or photos of the menu's pages. Reads every dish, adds missing sections and dishes, updates prices that differ, and sends the owner ONE proposal with the buttons. Give exactly one source. Do not type the dishes yourself. Takes up to a minute or two. Owner only.",
    inputSchema: ImportMenuSchema,
    run: (input) =>
      k.attempt(async () => {
        if (d.member.role !== "owner") throw new Error("Only the owner can import a menu; tell them to send it.");
        const sources = [input.link?.trim(), input.media_ids?.length, input.pdf].filter(Boolean).length;
        if (sources !== 1) throw new Error("Give exactly one source: link, media_ids or pdf.");
        // The cheap refusals first: nothing is read for a proposal that could not be made.
        await k.ensureEntitled("site");
        await k.ensureWithinLimit();
        await k.ensureNoPending();
        const files: RawFile[] = [];
        if (input.pdf) {
          if (!d.menuFile) throw new Error("No PDF came with this message. A PDF is kept only for the message it arrives with: ask the owner to send it again.");
          files.push(d.menuFile);
        }
        for (const id of input.media_ids ?? []) {
          const media = await d.store.getMedia(id).catch(() => null);
          if (!media || media.venue_id !== d.venueId) throw new Error(`media_id "${id}" not found for this venue; use an id from a photo you received.`);
          const obj = await d.store.readMediaObject(media.storage_path).catch(() => null);
          const type = obj ? sniffFile(obj.bytes) : null;
          if (obj && type && type !== "application/pdf" && obj.bytes.byteLength <= EXTRACT_MAX_IMAGE_BYTES) files.push({ type, bytes: obj.bytes });
        }
        if (!input.link && files.length === 0) throw new Error("The photos could not be read; ask the owner to send them again.");

        const nowIso = d.now().toISOString();
        if (!(await d.store.bumpRateLimit(`menuimport:${d.venueId}`, DAY_MS, IMPORTS_PER_VENUE_PER_DAY, nowIso))) return { ok: false, tell_owner: problemText("busy", k.lang) };
        const quota = () => d.store.bumpRateLimit(aiRateLimitKeys(d.venueId).global, DAY_MS, AI_GLOBAL_PER_DAY, nowIso);
        const read = await reader.read(input.link ? { link: input.link } : { files }, quota);
        if (!read.ok) {
          console.log(`[menu-import] ${d.venueId}: ${read.from} failed (${read.code})`);
          return { ok: false, tell_owner: problemText(read.code, k.lang), next: "Nothing was proposed. Say this to the owner in one or two short sentences. Do not try the same source again." };
        }
        // Half a menu must never remove the other half from the site.
        if (input.replace_all && read.partial) return { ok: false, tell_owner: problemText("too_long", k.lang), next: "Only part of the menu could be read, so nothing was replaced. Offer to import it without removing the dishes on the site (replace_all: false)." };
        const plan = planMenuImport(await k.site(), read.menu, { replaceAll: input.replace_all });
        const facts = {
          unpriced_left_out: read.unpriced.slice(0, 15),
          ...(read.partial ? { partial: "Part of the menu could not be read: tell the owner to check what is missing and send photos of it." } : {}),
          ...(plan.kept.length ? { on_site_but_not_in_this_menu: { count: plan.kept.length, names: plan.kept.slice(0, 10) } } : {}),
          ...(k.lang === "bg" ? (read.menu.notes_bg ? { notes: read.menu.notes_bg } : {}) : read.menu.notes_en ? { notes: read.menu.notes_en } : {}),
        };
        if (plan.changes.length === 0) return { ok: true, status: "nothing_new", same_dishes: plan.same, ...facts, next: "The site already has this menu at these prices. Say so in one sentence, with anything left out." };
        const part = (n: number, bg: [string, string], en: [string, string]) => (n > 0 ? { bg: `${n} ${n === 1 ? bg[0] : bg[1]}`, en: `${n} ${n === 1 ? en[0] : en[1]}` } : null);
        const parts = [
          part(plan.added, ["ново ястие", "нови ястия"], ["new dish", "new dishes"]),
          part(plan.repriced, ["нова цена", "нови цени"], ["new price", "new prices"]),
          part(plan.removed, ["премахнато", "премахнати"], ["removed", "removed"]),
        ].filter((x) => x !== null);
        const result = (await k.propose(
          { summary_bg: `Внесено меню: ${parts.map((p) => p.bg).join(", ")}`, summary_en: `Imported menu: ${parts.map((p) => p.en).join(", ")}`, changes: plan.changes },
          null,
          { extra: previewLine },
        )) as Record<string, unknown>;
        return {
          ok: true, change_set_id: result.change_set_id, status: result.status,
          new_sections: plan.sections, new_dishes: plan.added, new_prices: plan.repriced, removed: plan.removed, unchanged: plan.same, ...facts,
          next: "The owner sees the proposal with the buttons. Do not list the dishes. In at most three short sentences: ask them to check the prices and the allergens (some allergens are suggested from the dish names), and name the dishes left out for having no price. When on_site_but_not_in_this_menu is set, say those dishes stay and ask whether to remove them.",
        };
      }),
  });
  return [importMenu];
}
