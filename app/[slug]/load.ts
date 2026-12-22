import type { Metadata } from "next";
import { cookies } from "next/headers";
import { after } from "next/server";
import { isPreview, previewDaysLeft, previewOver } from "@/src/billing/preview";
import type { Venue } from "@/src/domain/types";
import { getServerDeps } from "@/src/server/deps";
import { getSessionUser } from "@/src/server/session";
import { loadSite } from "@/src/server/site";

type Search = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;

/** Shared by the home and menu pages: the live site, the draft preview when `?draft=&key=` (or `?draft=` with the owner signed in) is valid for this venue, or a wizard draft when the sm_draft cookie matches. */
export async function loadPage(slug: string, sp: Search) {
  const deps = await getServerDeps((fn) => after(fn));
  const cookie = (await cookies()).get("sm_draft")?.value ?? null;
  const draftToken = cookie && cookie.includes(".") ? cookie.slice(cookie.indexOf(".") + 1) : null;
  const draftId = one(sp.draft);
  const key = one(sp.key);
  // A draft preview opened on the account dashboard carries no key: the signed-in owner's session proves it instead.
  const userId = draftId && !key ? ((await getSessionUser())?.id ?? null) : null;
  return loadSite(deps.store, slug, { draftId, key, userId, draftToken });
}

export async function pageMetadata(slug: string, sp: Search): Promise<Metadata> {
  const site = await loadPage(slug, {});
  if (!site) return { title: "Claudia" };
  const v = site.state.venue;
  return {
    title: v.name,
    description: v.default_lang === "bg" ? v.tagline_bg : v.tagline_en,
    // A draft preview link may carry the admin key: keep it out of search engines. So is a preview site: it is not the finished site yet.
    ...(one(sp.draft) || isPreview(v) ? { robots: { index: false, follow: false } } : {}),
  };
}

/** What the page shows for a PREVIEW site (src/billing/preview.ts); null for a normal site. */
export interface PreviewMark {
  /** The preview ran out: the page shows a short notice instead of the site. */
  over: boolean;
  daysLeft: number;
  /** Where the owner chooses a plan; null while billing is off (they ask in the chat instead). */
  goLiveHref: string | null;
  /** The visitor's "Report this site" page (app/[slug]/report): a preview is a stranger's site until it is paid for. */
  reportHref: string;
}
export async function previewMark(venue: Venue, nowMs: number): Promise<PreviewMark | null> {
  if (!isPreview(venue)) return null;
  const deps = await getServerDeps((fn) => after(fn));
  const now = new Date(nowMs);
  return { over: previewOver(venue, now), daysLeft: previewDaysLeft(venue, now) ?? 0, goLiveHref: deps.config.billingEnabled ? `/billing/${encodeURIComponent(venue.slug)}` : null, reportHref: `/${encodeURIComponent(venue.slug)}/report` };
}
