// src/server/site.ts
import { applyChanges } from "../domain/changes";
import { unkeepTexts } from "../domain/format";
import type { DraftInfo, SiteState, Venue, VenueBilling } from "../domain/types";
import type { Store } from "../store/types";
import { sha256Hex } from "./hash";

export type { DraftInfo } from "../domain/types";

export interface LoadSiteOptions {
  /** A pending change set to preview on top of the live state; needs `key`. */
  draftId?: string | null;
  /** The admin key from the URL. */
  key?: string | null;
  /** The signed-in account (id) of this request: previews a draft when it owns the venue and no key was given. */
  userId?: string | null;
  /** The wizard's draft token (from the sm_draft cookie); required to see a venue with status "draft". */
  draftToken?: string | null;
}

/** Live state for a slug; with a valid admin key (or the owner's session) and a pending draft id, the state with that draft applied on top. Draft venues are null without a matching draft token. */
export async function loadSite(store: Store, slug: string, opts: LoadSiteOptions = {}): Promise<{ state: SiteState; draft: DraftInfo | null } | null> {
  const venue = await store.getVenueBySlug(slug);
  if (!venue) return null;
  if (venue.status === "draft") {
    if (!opts.draftToken) return null;
    const owner = await store.findVenueByDraftToken(sha256Hex(opts.draftToken));
    if (!owner || owner.id !== venue.id) return null;
  }
  let state = await store.getSite(venue.id);
  let draft: DraftInfo | null = null;
  if (opts.draftId && (opts.key || opts.userId)) {
    // A key must match this venue (a wrong key is never rescued by a session); without a key the signed-in account must own it.
    const allowed = opts.key ? (await store.findVenueByAdminToken(opts.key))?.id === venue.id : await store.isVenueOwner(venue.id, opts.userId as string);
    if (allowed) {
      try {
        const cs = await store.getChangeSet(opts.draftId);
        if (cs.venue_id === venue.id) {
          // The banner shows what the chat said, without its keep markers (src/domain/format.ts keep).
          draft = unkeepTexts({ id: cs.id, status: cs.status, summary_bg: cs.summary_bg, summary_en: cs.summary_en, preview_bg: cs.preview_bg, preview_en: cs.preview_en, key: opts.key ?? "" });
          if (cs.status === "proposed" || cs.status === "scheduled") {
            try {
              state = applyChanges(state, cs.changes);
            } catch (e) {
              console.error("[site] draft apply failed:", e instanceof Error ? e.message : e);
            }
          }
        }
      } catch {
        draft = null;
      }
    }
  }
  return { state, draft };
}

/** The venue as the public feed sends it: no deploy record (provider ids, build errors), no wizard draft, no Instagram import list, no own-site URL or site mode, no change limit, no comment settings, no AI-label flag. */
export type PublicVenue = Omit<Venue, "deploy" | "wizard_draft" | "instagram_import" | "site_url" | "site_mode" | "site_platform" | "created_via" | "preview_since" | "preview_reminder_sent" | "preview_delete_warned_at" | "change_limit" | "comment_mode" | "comment_auto" | "comment_digest_hour" | "comment_limit" | "last_comment_digest_at" | "ai_label" | "post_ideas" | "last_post_ideas_at" | "campaigns" | keyof VenueBilling>;
export type PublicSiteState = Omit<SiteState, "venue"> & { venue: PublicVenue };

/** For GET /api/site/[slug]: everything templates and outside readers (Coffique) use, minus the owner-only venue fields. */
export function publicSiteState(state: SiteState): PublicSiteState {
  const { deploy, wizard_draft, instagram_import, site_url, site_mode, site_platform, created_via, preview_since, preview_reminder_sent, preview_delete_warned_at, change_limit, comment_mode, comment_auto, comment_digest_hour, comment_limit, last_comment_digest_at, ai_label, post_ideas, last_post_ideas_at, campaigns, plan, billing_status, trial_started_at, trial_ends_at, past_due_since, stripe_customer_id, stripe_subscription_id, trial_reminder_sent, website_fee_paid, ...venue } = state.venue;
  void deploy;
  void wizard_draft;
  void instagram_import;
  void site_url;
  void site_mode; // how the venue's website is run is the owner's business
  void site_platform;
  void created_via;
  void preview_reminder_sent;
  void preview_delete_warned_at;
  void preview_since; // whether a site is still an unpaid preview is the owner's business; the hosted page reads it on the server
  void change_limit; // the plan's limit is the owner's business, not the public's
  void comment_mode; // how the owner hears about comments is the owner's business
  void comment_auto;
  void comment_digest_hour;
  void comment_limit;
  void last_comment_digest_at;
  void ai_label; // the picture-labelling choice is the owner's business
  void post_ideas; // the weekly post ideas are the owner's business too
  void last_post_ideas_at;
  void campaigns; // and so is whether they want campaign proposals
  void [plan, billing_status, trial_started_at, trial_ends_at, past_due_since, stripe_customer_id, stripe_subscription_id, trial_reminder_sent, website_fee_paid]; // billing is server-only
  // background is always present for outside readers: null = the design's own page colour.
  return { ...state, venue: { ...venue, theme: { ...venue.theme, background: venue.theme.background ?? null } } };
}

/**
 * Where the hosted /<slug> page sends visitors of an own-site venue: the venue's own site, so one address serves the café.
 * A draft preview (the dashboard's "Preview on the site" link, or a wizard draft) stays on the hosted page, which is the only place a draft can render.
 * null = render the hosted page as usual.
 */
export function ownSiteRedirect(site: { state: SiteState; draft: DraftInfo | null }): string | null {
  const { site_mode, site_url, created_via } = site.state.venue;
  // Only venues we made ourselves redirect. A self-serve venue (created on /start or in the wizard) typed its address in without our
  // review, so /<slug> on our domain must not send visitors to it: that would be an open redirect. ownSiteLink offers a link instead.
  if (site_mode !== "own" || !site_url || site.draft || created_via !== "operator") return null;
  return site_url;
}

/** The own site of a self-serve venue (see ownSiteRedirect), for a visible "Visit our website" link on the hosted page; null otherwise. */
export function ownSiteLink(site: { state: SiteState; draft: DraftInfo | null }): string | null {
  const { site_mode, site_url, created_via } = site.state.venue;
  if (site_mode !== "own" || !site_url || site.draft || created_via === "operator") return null;
  return site_url;
}
