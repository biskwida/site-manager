// src/agent/shopify-kit.ts
// What the Shopify tools share: owner check, error texts for the model, id parsing and the proposal itself.
import { z } from "zod";
import { ShopifyApiError, toGid, type GidType } from "../destinations/shopify-client";
import type { Change } from "../domain/types";
import { deliverProposal, proposalText, type ToolDeps, type ToolKit } from "./tools";

export const Summary = {
  summary_bg: z.string().min(1).describe("One line in Bulgarian, e.g. „Нова цена на ленената риза“"),
  summary_en: z.string().min(1).describe("The same line in English"),
};
export const Id = z.union([z.string().min(1), z.number().int().positive()]);

/** Turns a Shopify error into an instruction the model can act on. */
export function shopifyErrorMessage(e: ShopifyApiError): string {
  switch (e.code) {
    case "sm_shopify_revoked":
      return "The Shopify connection is no longer valid. Tell the owner to press Reconnect in the Shopify card of their Claudia dashboard; do not retry.";
    case "sm_shopify_scope":
      return "Claudia lacks the Shopify permission for this. Tell the owner to press Reconnect in the Shopify card of their Claudia dashboard and approve the permissions; do not retry.";
    case "sm_shopify_rate":
    case "sm_shopify_unreachable":
      return "Shopify did not answer right now. Tell the owner to try again in a minute.";
    default:
      return e.message;
  }
}

export function shopifyKit(d: ToolDeps, k: ToolKit) {
  const requireOwner = () => {
    if (d.member.role !== "owner") throw new Error("Shopify changes are only the owner's decision; tell the owner to send this.");
  };
  const api = async <T>(fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (e) {
      throw e instanceof ShopifyApiError ? new Error(shopifyErrorMessage(e)) : e;
    }
  };
  const gid = (type: GidType, id: string | number): string => {
    const g = toGid(type, id);
    if (!g) throw new Error(`"${String(id)}" is not a ${type} id; use an id from ${type === "Order" ? "shopify_list_orders" : type === "Collection" ? "shopify_list_collections" : "shopify_list_store or shopify_read_product"}.`);
    return g;
  };
  /** One change set with these rows, sent with ✅ / ✏️ / ❌. Nothing reaches Shopify before ✅. */
  const propose = async (summary_bg: string, summary_en: string, changes: Change[]) => {
    await k.ensureEntitled("site");
    await k.ensureWithinLimit();
    await k.ensureNoPending();
    const s = await k.site();
    const p = k.previews(s, changes);
    const cs = await d.store.createChangeSet({ venue_id: d.venueId, chat_ref: d.chatRef, summary_bg, summary_en, ...p, source: d.source ?? "text", status: "proposed", changes });
    await deliverProposal(d, cs.id, proposalText(k.mine(p), k.lang, null, s.venue.tz), k.lang);
    return { change_set_id: cs.id, status: "proposed", preview: k.mine(p), next: "The owner decides with the buttons. Reply with at most one short sentence, or nothing." };
  };
  return { requireOwner, api, gid, propose };
}
