// src/agent/connect-tools.ts
// The connect_social tool: the owner asks in the chat to connect Instagram or Facebook, and gets the link that opens that network's
// own login for this venue (the same start routes as the dashboard's buttons: app/api/admin/[slug]/social/<network>/start). The tool
// sends the link itself, so the address reaches the chat exactly as it is. Nothing is posted and nothing changes until the owner
// signs in there. Owners only: the link carries the dashboard key, like the dashboard link the chat already hands to owners.
import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { copy } from "../bot/copy";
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
