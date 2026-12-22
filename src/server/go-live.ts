// src/server/go-live.ts
// Server-only. A PREVIEW site (src/billing/preview.ts) becomes a normal site: the preview mark is cleared, the owner is told in the
// chat, and the site gets its own project like any other Claudia site (when this server deploys sites at all). Two ways in:
//   - the owner pays: the Stripe webhook clears the mark itself (src/billing/stripe.ts) and calls announceLive;
//   - the operator: `npm run venue:set -- --slug <slug> --preview off` calls goLive.
import { copy } from "../bot/copy";
import { publicUrl } from "../bot/links";
import type { Messenger } from "../bot/messenger";
import { baseLang } from "../domain/format";
import type { Store } from "../store/types";

export interface GoLiveDeps {
  store: Store;
  /** null = nobody is told (a script without a messenger). */
  messenger: Messenger | null;
  baseUrl: string;
  /** Deferred; a no-op without a deployer (src/server/deps.ts startDeploy). */
  startDeploy?: (venueId: string) => void;
}

/**
 * Tells the owners that their site is live now and starts its deploy. Call it only after the preview mark was cleared by THIS caller
 * (Store.endPreview returned true), so it runs once. Never throws: the site is already live whatever happens here.
 */
export async function announceLive(d: GoLiveDeps, venueId: string): Promise<void> {
  try {
    const venue = await d.store.getVenue(venueId);
    const url = publicUrl(d.baseUrl, venue.slug);
    if (d.messenger) {
      for (const m of (await d.store.listMembers(venueId)).filter((x) => x.role === "owner")) {
        await d.messenger.send(m.chat_ref, copy(baseLang(m.lang)).wentLive(url), { proactive: true }).catch(() => {});
      }
    }
    console.log(`[preview] ${venue.slug} is live`);
  } catch (e) {
    console.error(`[preview] could not announce ${venueId}: ${e instanceof Error ? e.message : "error"}`);
  }
  try {
    d.startDeploy?.(venueId);
  } catch (e) {
    console.error(`[preview] could not start the deploy of ${venueId}: ${e instanceof Error ? e.message : "error"}`);
  }
}

/** Ends the preview of a venue and announces it. False when the venue was not a preview (nothing happens). Throws on an unknown venue. */
export async function goLive(d: GoLiveDeps, venueId: string): Promise<boolean> {
  if (!(await d.store.endPreview(venueId))) return false;
  await announceLive(d, venueId);
  return true;
}
