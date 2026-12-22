// src/destinations/site-inspect.ts
// "Send me your link": looks at the owner's existing website once and says what it is built with, so Claudia can offer
// the one easiest way in: WordPress → one Approve tap (core Application Passwords, no plugin); Wix, Squarespace,
// Webflow, Shopify and any other site → the one-line embed (public/embed.js).
// Server-only. Every hop (redirects included) is checked: https only, public addresses only (no private networks).
import { checkResolvedHost, type ConnectDeps } from "./connect";
import { validateSiteUrl } from "./wordpress-client";

export type SitePlatform = "wordpress" | "wix" | "squarespace" | "shopify" | "webflow" | "tilda" | "framer" | "godaddy" | "jimdo" | "weebly" | "lovable" | "claudia" | "other";

export interface WordPressInfo {
  /** REST root as the site announces it ("https://site/wp-json/" or "https://site/?rest_route=/"); null when the REST API is off. */
  apiRoot: string | null;
  /** WordPress's own "Allow this app?" page (Application Passwords); null when the site or a security plugin turned it off. */
  authorizeUrl: string | null;
  name: string | null;
}

export type InspectResult =
  | { ok: true; url: string; platform: SitePlatform; wordpress: WordPressInfo | null }
  | { ok: false; reason: { bg: string; en: string } };

const MAX_HTML = 1_500_000;
const MAX_REDIRECTS = 4;

/** Platform markers in the home page's HTML and headers, most specific first. */
export function platformOf(html: string, headers: Headers): SitePlatform {
  const h = html.slice(0, MAX_HTML);
  const gen = (h.match(/<meta[^>]+name=["']generator["'][^>]+content=["']([^"']+)/i)?.[1] ?? "").toLowerCase();
  const link = headers.get("link") ?? "";
  if (/getclaudia\.app\/(embed\.js|api\/site)/.test(h) && /data-claudia|useLiveSite/.test(h)) return "claudia";
  if (link.includes("api.w.org") || /\/wp-(content|includes)\//.test(h) || gen.startsWith("wordpress")) return "wordpress";
  if (headers.has("x-wix-request-id") || /static\.wixstatic\.com|wix-bolt|_wixCIDX/.test(h) || gen.includes("wix.com")) return "wix";
  if (/static1\.squarespace\.com|Static\.SQUARESPACE_CONTEXT/.test(h) || gen.includes("squarespace")) return "squarespace";
  if (headers.has("x-shopid") || /cdn\.shopify\.com|Shopify\.theme/.test(h)) return "shopify";
  if (/data-wf-site=|assets\.website-files\.com|webflow\.com\/css/.test(h) || gen.includes("webflow")) return "webflow";
  if (/tildacdn\.com|tilda\.ws/.test(h) || gen.includes("tilda")) return "tilda";
  if (/framerusercontent\.com|framer\.com\/m\//.test(h) || gen.includes("framer")) return "framer";
  if (/img1\.wsimg\.com|godaddy/i.test(h) && /wsimg/.test(h)) return "godaddy";
  if (/jimdo(cdn)?\.com/.test(h) || gen.includes("jimdo")) return "jimdo";
  if (/weebly\.com|editmysite\.com/.test(h)) return "weebly";
  if (/lovable\.(app|dev)|gptengineer/.test(h) || gen.includes("lovable")) return "lovable";
  return "other";
}

/** Fetches a public https URL, following redirects by hand so that every hop is checked. */
async function safeGet(d: ConnectDeps, start: string, accept: string): Promise<{ res: Response; url: string } | { reason: { bg: string; en: string } }> {
  const f = d.fetch ?? fetch;
  let url = start;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const v = validateSiteUrl(url, { allowLocal: d.allowLocal });
    if (!v.ok) return { reason: v.reason };
    const refused = await checkResolvedHost(d, url);
    if (refused) return { reason: refused };
    let res: Response;
    try {
      res = await f(url, { redirect: "manual", headers: { accept, "user-agent": "ClaudiaSiteCheck/1.0 (+https://getclaudia.app)" }, signal: AbortSignal.timeout(12_000) });
    } catch {
      return { reason: { bg: "Сайтът не отговаря. Проверете адреса.", en: "The site does not answer. Check the address." } };
    }
    const loc = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && loc) {
      url = new URL(loc, url).toString();
      continue;
    }
    return { res, url };
  }
  return { reason: { bg: "Сайтът пренасочва твърде много пъти.", en: "The site redirects too many times." } };
}

async function readText(res: Response): Promise<string> {
  const text = await res.text();
  return text.length > MAX_HTML ? text.slice(0, MAX_HTML) : text;
}

/** The REST root from the `Link: <…>; rel="https://api.w.org/"` header, if any. */
function apiRootFromLink(link: string | null): string | null {
  const m = (link ?? "").match(/<([^>]+)>\s*;\s*rel="https:\/\/api\.w\.org\/"/);
  return m ? m[1] : null;
}

/** Reads the WordPress REST index: where the API lives and where "Allow this app?" is. */
export async function wordPressInfo(d: ConnectDeps, siteUrl: string, linkHeader: string | null): Promise<WordPressInfo> {
  const base = siteUrl.replace(/\/+$/, "");
  const candidates = [apiRootFromLink(linkHeader), `${base}/wp-json/`, `${base}/?rest_route=/`].filter((x, i, a): x is string => !!x && a.indexOf(x) === i);
  for (const root of candidates) {
    const got = await safeGet(d, root, "application/json");
    if ("reason" in got || !got.res.ok) continue;
    let index: Record<string, unknown>;
    try {
      index = JSON.parse(await readText(got.res)) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (!Array.isArray(index.namespaces) || !(index.namespaces as unknown[]).includes("wp/v2")) continue;
    const auth = (index.authentication ?? {}) as Record<string, { endpoints?: { authorization?: string } }>;
    const authorize = auth["application-passwords"]?.endpoints?.authorization ?? null;
    // The approve page must be on the same site, over https.
    const sameSite = authorize ? hostOf(authorize) === hostOf(siteUrl) && authorize.startsWith("https://") : false;
    const apiRoot = got.url.includes("rest_route=") ? got.url : got.url.endsWith("/") ? got.url : `${got.url}/`;
    return { apiRoot, authorizeUrl: sameSite || (d.allowLocal && authorize) ? authorize : null, name: typeof index.name === "string" ? index.name : null };
  }
  return { apiRoot: null, authorizeUrl: null, name: null };
}

/** Host without "www.", lower case; "" for an unreadable URL. */
export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
}

export async function inspectWebsite(d: ConnectDeps, rawUrl: string): Promise<InspectResult> {
  const v = validateSiteUrl(rawUrl, { allowLocal: d.allowLocal });
  if (!v.ok) return v;
  const got = await safeGet(d, v.url, "text/html");
  if ("reason" in got) return { ok: false, reason: got.reason };
  const html = got.res.ok ? await readText(got.res) : "";
  if (!got.res.ok && got.res.status !== 401 && got.res.status !== 403) return { ok: false, reason: { bg: `Сайтът отговори с грешка (${got.res.status}).`, en: `The site answered with an error (${got.res.status}).` } };
  const finalUrl = new URL(got.url);
  const siteUrl = `${finalUrl.protocol}//${finalUrl.host}`;
  let platform = platformOf(html, got.res.headers);
  let wordpress: WordPressInfo | null = null;
  // A WordPress site can hide its markers (caching, headless themes): the REST index still gives it away.
  if (platform === "wordpress" || platform === "other") {
    const info = await wordPressInfo(d, siteUrl, got.res.headers.get("link"));
    if (info.apiRoot) {
      platform = "wordpress";
      wordpress = info;
    } else if (platform === "wordpress") wordpress = info;
  }
  return { ok: true, url: siteUrl, platform, wordpress };
}
