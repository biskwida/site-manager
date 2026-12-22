// src/builder/dish-photos.ts
// The photos an owner sends while the menu is asked for are not all photos of a written menu: many send a picture of the dish
// itself ("here is our salmon"). The menu reader (src/wizard/extract.ts) finds nothing to read in such a photo, and the photo was
// shown nowhere. This asks Claude once what each photo shows, and which dish on the finished menu a dish photo belongs to, so the
// build (src/builder/build.ts) can put it on that dish. A photo of food that matches no dish, and a photo of the place sent at the
// menu question, go to the gallery; a photo of a written menu is never shown.
// Pure helper: one strict tool call, like the menu reader. Never throws for model-side problems; nothing is logged of the photos.
import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { type ExtractFile } from "../wizard/extract";
import { errorSummary, wireSchema } from "../wizard/tool-schema";

export const PHOTO_KINDS = ["menu", "dish", "place", "other"] as const;
export type PhotoKind = (typeof PHOTO_KINDS)[number];

/** What one photo shows. `photo` and `dish` count from 1, in the order given; `dish` is 0 when the photo shows no dish on the list. */
export interface PhotoPlacement {
  photo: number;
  shows: PhotoKind;
  dish: number;
}

// Plain types, enums and descriptions only: the Messages API rejects minimum/maximum… in a tool's input_schema, so the ranges are
// stated in the descriptions and enforced afterwards (cleanPlacements).
export const PlacePhotosSchema = z.object({
  photos: z.array(
    z.object({
      photo: z.number().describe("The number of the photo, as labelled before it: 1 for the first"),
      shows: z.enum(PHOTO_KINDS).describe('"menu" = a written or printed menu, price list or board; "dish" = food or a drink; "place" = the room, the building, the terrace, people, the atmosphere; "other" = anything else'),
      dish: z.number().describe("For a dish photo: the number of the dish on the list that the photo shows. 0 when no dish on the list is clearly the one in the photo, and 0 for every photo that is not a dish"),
    }),
  ),
});

const TOOL_NAME = "place_photos";
const TOOL_DEF: Anthropic.Beta.BetaTool = {
  name: TOOL_NAME,
  description: "Says what each attached photo shows, and which dish on the list a photo of food or a drink belongs to.",
  input_schema: wireSchema(PlacePhotosSchema),
  strict: true,
};

const SYSTEM = `The owner of a café, bar or restaurant sent these photos in a chat while listing their menu for a new website. Say what each photo shows by calling the place_photos tool exactly once, with one entry per photo, in order. Do not answer in prose; the only valid reply is that single tool call.
Rules:
- shows: "menu" when the photo is a written or printed menu, a price list or a menu board, meant to be read. "dish" when it is a picture of food or a drink. "place" when it shows the room, the building, the terrace, people or the atmosphere. "other" for anything else (a screenshot, a document, a logo).
- For a "dish" photo, set dish to the number of the dish on the list that the photo shows. Match by what is on the plate or in the glass against the dish's name and description, in either language. When the owner wrote words with the photo, they are given under it: use them.
- Set dish to 0 when no dish on the list is clearly the one in the photo, or when the list is empty. Never guess: a wrong picture on a dish is worse than none.
- Use each dish number at most once. When two photos show the same dish, give the number to the better picture and 0 to the other.
- For "menu", "place" and "other" photos dish is always 0.`;

/** The dishes as the model reads them: "1. Сьомга / Salmon (Риба / Fish)". */
export function dishList(dishes: readonly { name_bg: string; name_en: string; section?: string }[]): string {
  if (dishes.length === 0) return "(the menu has no dishes yet)";
  return dishes.map((d, i) => `${i + 1}. ${[d.name_bg.trim(), d.name_en.trim()].filter((n, at, all) => n && all.indexOf(n) === at).join(" / ")}${d.section ? ` (${d.section})` : ""}`).join("\n");
}

/** Drops what the schema cannot bound: photos out of range or named twice, dish numbers out of range, a dish given to two photos (the first keeps it). */
export function cleanPlacements(raw: readonly PhotoPlacement[], photoCount: number, dishCount: number): PhotoPlacement[] {
  const out: PhotoPlacement[] = [];
  const seenPhotos = new Set<number>();
  const usedDishes = new Set<number>();
  for (const p of raw) {
    if (!Number.isInteger(p.photo) || p.photo < 1 || p.photo > photoCount || seenPhotos.has(p.photo)) continue;
    seenPhotos.add(p.photo);
    let dish = p.shows === "dish" && Number.isInteger(p.dish) && p.dish >= 1 && p.dish <= dishCount ? p.dish : 0;
    if (dish !== 0 && usedDishes.has(dish)) dish = 0;
    if (dish !== 0) usedDishes.add(dish);
    out.push({ photo: p.photo, shows: p.shows, dish });
  }
  return out.sort((a, b) => a.photo - b.photo);
}

/**
 * What each photo shows; null when the model could not be asked or gave no usable reply (the caller then places nothing, as before).
 * `captions[i]` are the owner's own words sent with photo i+1 ("" when none).
 */
export async function placeMenuPhotos(
  client: Anthropic,
  cfg: { model: string },
  files: readonly ExtractFile[],
  dishes: readonly { name_bg: string; name_en: string; section?: string }[],
  captions: readonly string[] = [],
): Promise<PhotoPlacement[] | null> {
  const images = files.filter((f) => f.media_type !== "application/pdf");
  if (images.length === 0 || images.length !== files.length) return null;
  const content: Anthropic.Beta.BetaContentBlockParam[] = [];
  images.forEach((f, i) => {
    const words = (captions[i] ?? "").trim().slice(0, 300);
    content.push({ type: "text", text: `Photo ${i + 1}${words ? `. The owner wrote with it: "${words}"` : ""}:` });
    content.push({ type: "image", source: { type: "base64", media_type: f.media_type as Exclude<ExtractFile["media_type"], "application/pdf">, data: f.data } });
  });
  content.push({ type: "text", text: `The dishes on the menu:\n${dishList(dishes)}\n\nSay what ${images.length === 1 ? "the photo shows" : `each of the ${images.length} photos shows`} by calling place_photos once.` });
  let res: Anthropic.Beta.BetaMessage;
  try {
    res = await client.beta.messages.create({
      model: cfg.model,
      max_tokens: 4000,
      output_config: { effort: "low" },
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      // Forced tool_choice is rejected by the newer models; the prompt asks for exactly one call and strict keeps the schema.
      tool_choice: { type: "auto", disable_parallel_tool_use: true },
      tools: [TOOL_DEF],
      system: SYSTEM,
      messages: [{ role: "user", content }],
    });
  } catch (e) {
    console.error("[builder] dish photos call failed:", errorSummary(e));
    return null;
  }
  if (res.stop_reason === "refusal" || res.stop_reason === "max_tokens") {
    console.error(`[builder] dish photos: no usable reply (${res.stop_reason})`);
    return null;
  }
  const call = res.content.find((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use" && b.name === TOOL_NAME);
  const parsed = call ? PlacePhotosSchema.safeParse(call.input) : null;
  if (!parsed?.success) {
    console.error("[builder] dish photos: no valid tool call");
    return null;
  }
  return cleanPlacements(parsed.data.photos, images.length, dishes.length);
}
