// src/server/host.ts
// Pure host logic, shared by config.ts and proxy.ts. No secrets, no store: proxy.ts must stay light.
export const DEFAULT_APP_HOST = "getclaudia.app";

/** Browser pages that live on the app host. Whole path segments: `/start` and `/start/x`, never `/startup`. */
const APP_PREFIXES = ["/start", "/login", "/dashboard", "/onboarding", "/billing", "/admin"];

/** APP_HOST cleaned up: a pasted scheme or trailing slash is dropped, lowercase; empty means the default. */
export function resolveAppHost(env: Record<string, string | undefined>): string {
  const raw = env.APP_HOST?.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  return raw || DEFAULT_APP_HOST;
}

/** APP_HOST only when it is set explicitly in env (the default is for building links, never for redirecting); null otherwise. */
export function explicitAppHost(env: Record<string, string | undefined>): string | null {
  return env.APP_HOST?.trim() ? resolveAppHost(env) : null;
}

/** LEGACY_HOSTS: comma-separated hostnames whose owner pages move to the app host. No default: empty means no redirect at all. */
export function parseLegacyHosts(env: Record<string, string | undefined>): string[] {
  return (env.LEGACY_HOSTS ?? "")
    .split(",")
    .map((h) => h.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/[/:].*$/, ""))
    .filter(Boolean);
}

/**
 * Where an owner's browser page on a legacy host (LEGACY_HOSTS, e.g. the old site-manager-lovat.vercel.app) should go, or null
 * when it stays: no legacy host listed, APP_HOST not set explicitly (`appHost` null), any other host (previews, LAN, localhost,
 * the app host itself), or a path that is not an owner page (every /api path, venue sites, the wizard). The hostname is compared
 * lowercased with the port ignored. The path and the query are kept, so an old `/admin/<slug>?key=` link still opens.
 */
export function hostRedirect(url: URL, appHost: string | null, legacyHosts: readonly string[]): URL | null {
  if (!appHost || !legacyHosts.length) return null;
  const host = appHost.toLowerCase();
  const hostname = url.hostname.toLowerCase();
  if (!legacyHosts.includes(hostname) || hostname === host.replace(/:.*$/, "")) return null;
  const path = url.pathname;
  if (!APP_PREFIXES.some((p) => path === p || path.startsWith(`${p}/`))) return null;
  return new URL(`${path}${url.search}`, `https://${host}`);
}

/** A venue address on its own subdomain: one DNS label shaped like a slug (src/wizard/schema.ts SLUG_RE). */
const SITE_LABEL_RE = /^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){1,38}$/;
/** Labels that are never a venue, even when a wildcard routes them here (www redirects to the apex; mail names have their own DNS). */
const NON_SITE_LABELS = new Set(["www", "app", "api", "admin", "mail", "send", "rsend", "new", "start", "login", "dashboard"]);

/**
 * SITES_DOMAIN: the domain whose subdomains are venue sites (`coffique.getclaudia.app`), cleaned like APP_HOST. No default: empty
 * means venue sites stay at `<base>/<slug>` and no subdomain is routed. Needs a wildcard domain (`*.getclaudia.app`) on the project.
 */
export function parseSitesDomain(env: Record<string, string | undefined>): string | null {
  const raw = env.SITES_DOMAIN?.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/[/:].*$/, "").replace(/^\*\./, "");
  return raw || null;
}

/** The venue slug a hostname names under the sites domain (`coffique.getclaudia.app` → `coffique`), or null for any other host. */
export function siteSlugForHost(hostname: string, sitesDomain: string | null): string | null {
  if (!sitesDomain) return null;
  const host = hostname.toLowerCase().replace(/\.$/, "");
  const suffix = `.${sitesDomain}`;
  if (!host.endsWith(suffix)) return null;
  const label = host.slice(0, -suffix.length);
  if (!SITE_LABEL_RE.test(label) || NON_SITE_LABELS.has(label)) return null;
  return label;
}

/**
 * The internal path a request on a venue subdomain is served from: `/` → `/<slug>`, `/menu` → `/<slug>/menu`. A path that already
 * starts with the venue's own slug (the templates' `/<slug>/menu` links) is served as it is. null when the host is not a venue
 * subdomain. Owner pages never live on a venue subdomain: `/dashboard` there becomes `/<slug>/dashboard`, which is a 404.
 */
export function siteRewritePath(url: URL, sitesDomain: string | null): string | null {
  const slug = siteSlugForHost(url.hostname, sitesDomain);
  if (!slug) return null;
  const path = url.pathname;
  if (path === `/${slug}` || path.startsWith(`/${slug}/`)) return null;
  return path === "/" ? `/${slug}` : `/${slug}${path}`;
}

/** A venue's public address: `https://<slug>.<SITES_DOMAIN>` when the sites domain is set, else `<base>/<slug>` on the app host. */
export function venuePublicUrl(baseUrl: string, slug: string, sitesDomain: string | null = parseSitesDomain(process.env)): string {
  return sitesDomain ? `https://${slug}.${sitesDomain}` : `${baseUrl}/${slug}`;
}
