// src/agent/connect-tools.ts
// The connect_social and connect_shopify tools: the owner asks in the chat to connect Instagram, Facebook or a Shopify store, and gets the link that opens that network's
// own login for this venue (the same start routes as the dashboard's buttons: app/api/admin/[slug]/social/<network>/start). The tool
// sends the link itself, so the address reaches the chat exactly as it is. Nothing is posted and nothing changes until the owner
// signs in there. Owners only: the link carries the dashboard key, like the dashboard link the chat already hands to owners.
import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { copy } from "../bot/copy";
import { shopFromInput } from "../destinations/shopify-client";
import { baseLang } from "../domain/format";
import type { ToolDeps, ToolKit } from "./tools";

export type ConnectNetwork = "instagram" | "facebook";
const NETWORKS: readonly ConnectNetwork[] = ["instagram", "facebook"];

export const ConnectSocialSchema = z.object({
  network: z.enum(["instagram", "facebook", "both"]).describe('The account the owner wants to connect; "both" when they name both or neither ("connect my social media").'),
});

/** Opens the network's login for this venue in one tap; the dashboard key is in it (src/server/admin-auth.ts takes it like the dashboard does). */
export function socialConnectUrl(baseUrl: string, slug: string, token: string, network: ConnectNetwork): string {
  return `${baseUrl}/api/admin/${slug}/social/${network}/start?key=${token}`;
}

export function connectTools(d: ToolDeps, k: ToolKit) {
  const can = d.socialConnect;
  if (!can || (!can.facebook && !can.instagram)) return [];

  const connect = betaZodTool({
    name: "connect_social",
    description:
      "Send the owner the link that connects the venue's own Instagram account or Facebook Page to Claudia: one tap, then they sign in on Instagram or Facebook. Nothing is posted by connecting. Call it whenever the owner asks to connect, link or add their Instagram or Facebook, asks how to do it, or asks to post to a network that is not connected yet. The tool sends the link to the chat itself: afterwards say in one short line that the link is above and what happens after they sign in; never write a link yourself and never send the owner to settings instead.",
    inputSchema: ConnectSocialSchema,
    run: (input) =>
      k.attempt(async () => {
        if (d.member.role !== "owner") throw new Error("Connecting Instagram or Facebook is only the owner's decision; tell the staff member to ask the owner.");
        const wanted = NETWORKS.filter((n) => input.network === "both" || input.network === n);
        const links = wanted.filter((n) => can[n]);
        const unavailable = wanted.filter((n) => !can[n]);
        const already_connected = wanted.filter((n) => d.social?.[n] === true);
        if (links.length === 0) return { sent: [], already_connected, unavailable, note: "This network cannot be connected from here yet. Say so plainly; do not invent a link." };
        const venue = (await k.site()).venue;
        const c = copy(baseLang(d.member.lang));
        // A venue with an owner account signs in with its e-mail; the key link is for venues that have none (a site built in the chat).
        if (await d.store.hasOwnerAccount(venue.id).catch(() => false)) {
          await d.messenger.send(d.chatRef, c.connectInDashboard(`${d.baseUrl}/dashboard/${venue.slug}`));
          return { sent: ["dashboard"], already_connected, unavailable, note: "The dashboard link is in the chat now: the owner logs in with their e-mail and connects the account on the \"Facebook and Instagram\" card. Say that in one short line; write no link yourself." };
        }
        const token = await d.store.getAdminToken(venue.id);
        await d.messenger.send(d.chatRef, c.connectLinks(links.map((n) => ({ network: n, url: socialConnectUrl(d.baseUrl, venue.slug, token, n) }))));
        return { sent: links, already_connected, unavailable, note: "The link is in the owner's chat now (the message above yours). Say in one short line: tap it and sign in, then send a photo to post. Write no link yourself. A network in already_connected is connected already: signing in again only renews it." };
      }),
  });
  return [connect];
}

export const ConnectShopifySchema = z.object({
  store: z.string().max(300).optional().describe('The store\'s Shopify address as the owner gave it: "my-store.myshopify.com", "my-store" or the address of the Shopify admin ("admin.shopify.com/store/my-store"). Never guess it from the business name. Leave it out to renew the connection of the store that is already connected.'),
});

/** Opens the store's own permission screen for this venue in one tap (app/api/admin/[slug]/social/shopify/start). */
export function shopifyConnectUrl(baseUrl: string, slug: string, token: string, shop: string): string {
  return `${baseUrl}/api/admin/${slug}/social/shopify/start?shop=${shop}&key=${token}`;
}

export function shopifyConnectTools(d: ToolDeps, k: ToolKit) {
  if (!d.shopifyConnect) return [];

  const connect = betaZodTool({
    name: "connect_shopify",
    description:
      "Send the owner the link that connects their Shopify store to Claudia: one tap, then they approve on Shopify's own screen. Nothing in the store changes by connecting. Call it when the owner asks to connect, link or add their Shopify store or online shop, asks how to do it, or asks for something in their Shopify store while it is not connected. It needs the store's Shopify address: when the owner has not given it, ask for it first. The tool sends the link to the chat itself; never write a link yourself.",
    inputSchema: ConnectShopifySchema,
    run: (input) =>
      k.attempt(async () => {
        if (d.member.role !== "owner") throw new Error("Connecting a Shopify store is only the owner's decision; tell the staff member to ask the owner.");
        const row = await d.store.getDestination(d.venueId, "shopify");
        const connected = row && row.status !== "disconnected" ? String(row.config.shop ?? "") : "";
        const shop = shopFromInput(input.store?.trim() || connected);
        if (!shop) throw new Error('This needs the store\'s Shopify address, which ends in .myshopify.com (the shop\'s own domain does not work here). Ask the owner for it in one short message and say where it is: in the Shopify admin under Settings → Domains, or in the browser\'s address bar after "admin.shopify.com/store/".');
        const venue = (await k.site()).venue;
        const c = copy(baseLang(d.member.lang));
        const state = { store: shop, connected_store: connected || null, ...(connected && connected !== shop ? { warning: `Connecting replaces the store connected now (${connected}); say so.` } : {}) };
        // As in connect_social: a venue with an owner account signs in with its e-mail; the key link is for venues that have none.
        if (await d.store.hasOwnerAccount(venue.id).catch(() => false)) {
          await d.messenger.send(d.chatRef, c.connectShopifyInDashboard(`${d.baseUrl}/dashboard/${venue.slug}#shopify`, shop));
          return { sent: "dashboard", ...state, note: "The dashboard link is in the chat now: the owner logs in with their e-mail and connects the store on the Shopify card. Say that in one short line; write no link yourself." };
        }
        const token = await d.store.getAdminToken(venue.id);
        await d.messenger.send(d.chatRef, c.connectShopify(shop, shopifyConnectUrl(d.baseUrl, venue.slug, token, shop)));
        return { sent: "link", ...state, note: "The link is in the owner's chat now (the message above yours). Say in one short line: tap it and approve on Shopify; you will write here when the store is connected. Write no link yourself." };
      }),
  });
  return [connect];
}
