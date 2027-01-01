// src/builder/own-site.ts
// The last step for an owner who already has a website (src/builder/build.ts): what Claudia sends so it can be connected. The same ways
// in as the agent's connect_website (src/agent/site-connect-tools.ts), as fixed texts, because the agent has not met this chat yet.
import type { WebsiteConnector } from "../agent/site-connect-tools";
import { copy } from "../bot/copy";
import type { InspectResult, SitePlatform } from "../destinations/site-inspect";
import { SITE_PLATFORMS, type Lang, type SitePlatform as StoredPlatform } from "../domain/types";
import { builderCopy } from "./copy";

/** The platform as a venue stores it (fewer kinds than the inspection tells apart). */
export function platformFor(p: SitePlatform): StoredPlatform {
  return (SITE_PLATFORMS as readonly string[]).includes(p) ? (p as StoredPlatform) : "other";
}

/** WordPress: its approve link (or the plugin, where that page is turned off). Any other site: what is possible there and the first step. */
export function ownSiteMessages(
  w: WebsiteConnector,
  site: Extract<InspectResult, { ok: true }>,
  o: { venueId: string; chatRef: string; baseUrl: string; lang: Lang },
): string[] {
  const c = builderCopy(o.lang);
  switch (site.platform) {
    case "wordpress": {
      const { authorizeUrl, apiRoot } = site.wordpress ?? { authorizeUrl: null, apiRoot: null };
      const link = authorizeUrl && apiRoot ? w.approveLink({ v: o.venueId, c: o.chatRef, s: site.url, r: apiRoot }, authorizeUrl) : null;
      return [link ? copy(o.lang).connectWordPress(site.url, link) : c.ownPlugin(site.url, `${o.baseUrl.replace(/\/+$/, "")}/wp/site-manager.zip`)];
    }
    case "shopify":
      return [c.ownShopify(site.url)];
    case "claudia":
      return [c.ownClaudia(site.url)];
    default:
      return [c.ownOther(site.url)];
  }
}
