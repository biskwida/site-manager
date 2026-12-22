// src/agent/shopify-photo-tools.ts
// Photos for new Shopify products: the clean-up the owner compares with the original, and the public address Shopify copies
// a photo from. The clean-up cuts the product out and sets it on white; it never redraws the product.
import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import type { ToolDeps, ToolKit } from "./tools";

/** The venue's own photos by media_id, as the change row keeps them. */
export async function productPhotos(d: Pick<ToolDeps, "store" | "venueId">, ids: string[]): Promise<{ media_id: string; url: string }[]> {
  const out: { media_id: string; url: string }[] = [];
  for (const id of new Set(ids)) {
    const m = await d.store.getMedia(id).catch(() => null);
    if (!m || m.venue_id !== d.venueId) throw new Error(`photo_media_ids: "${id}" is not a photo of this owner; use the media_id from the conversation or from shopify_clean_photo.`);
    out.push({ media_id: m.id, url: m.public_url });
  }
  return out;
}

export function shopifyPhotoTools(d: ToolDeps, k: ToolKit) {
  const clean = d.visual?.menuPhoto?.bind(d.visual);
  if (!clean) return [];
  const cleanPhoto = betaZodTool({
    name: "shopify_clean_photo",
    description: "Clean a product photo for the Shopify store: the product itself, unchanged, cut out and centred on a white square. Sends the original and the cleaned photo to the chat, one after the other, so the owner can pick. Changes nothing in the store.",
    inputSchema: z.object({ media_id: z.string().min(1).describe("The media_id of the owner's photo (never of an earlier cleaned one)") }),
    run: (input) =>
      k.attempt(async () => {
        if (d.member.role !== "owner") throw new Error("Shopify changes are only the owner's decision; tell the owner to send this.");
        const [original] = await productPhotos(d, [input.media_id]);
        const r = await clean({ venueId: d.venueId, mediaId: input.media_id, style: "white" });
        if ("error" in r) return { cleaned: false, next: "The product could not be cut out cleanly. Say so in one short sentence and go on with the original photo: call shopify_add_product with it." };
        const bg = k.lang === "bg";
        await d.messenger.sendPhoto(d.chatRef, original.url, bg ? "1: оригинал" : "1: original");
        if ((await d.messenger.sendPhoto(d.chatRef, r.url, bg ? "2: изчистена" : "2: cleaned")) !== null) d.sentPhotos.add(r.url);
        d.notes?.push(`product photo from photo ${input.media_id}: original ${input.media_id}, cleaned ${r.media_id}`);
        return { cleaned: true, original_media_id: input.media_id, cleaned_media_id: r.media_id, next: "Both photos are in the chat, numbered 1 (original) and 2 (cleaned). Ask in one short sentence which one to use, and wait for the answer; then call shopify_add_product with that media_id. When the owner already said which, call it now." };
      }),
  });
  return [cleanPhoto];
}
