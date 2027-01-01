// src/destinations/wp-approve.ts
// Connect a WordPress site with one tap, no plugin: WordPress core's "Authorize Application" page (Application
// Passwords, WordPress 5.6+). Claudia sends the owner a link to that page on their own site; they log in if needed
// and press "Yes, I approve of this connection"; WordPress sends them to /api/wp/approved with a password made only for
// Claudia, which they can revoke any time under Users → Profile → Application Passwords.
// The state in the return link is signed (HMAC, key derived from DESTINATION_SECRET_KEY) and names the venue, the
// owner's chat, the site and the REST root, and expires after an hour. The password is stored encrypted and never logged.
import { createHmac, timingSafeEqual } from "node:crypto";
import type { Store } from "../store/types";
import type { Destination } from "../store/types";
import { encryptSecrets } from "./secrets";
import { hostOf } from "./site-inspect";
import { WordPressApiError } from "./wordpress-client";
import { WpCoreClient } from "./wp-core-client";

/** Fixed id for the "Claudia" application on every WordPress site (WordPress shows it under Application Passwords). */
export const CLAUDIA_WP_APP_ID = "bec07cf1-94bc-47b5-8f00-5fc287f06b4c";
export const WP_APPROVED_PATH = "/api/wp/approved";
export const WP_APPROVE_TTL_MS = 60 * 60_000;

export interface WpApproveState {
  /** venue id */
  v: string;
  /** the owner's chat ref, to tell them it worked */
  c: string;
  /** the site URL Claudia inspected */
  s: string;
  /** the REST root of that site */
  r: string;
  /** expiry, ms since epoch */
  e: number;
}

function stateKey(secretKey: Buffer): Buffer {
  return createHmac("sha256", secretKey).update("claudia-wp-approve-state-v1").digest();
}

export function signWpApproveState(p: WpApproveState, secretKey: Buffer): string {
  const body = Buffer.from(JSON.stringify(p)).toString("base64url");
  const sig = createHmac("sha256", stateKey(secretKey)).update(body).digest("base64url");
  return `${body}.${sig}`;
}

export function verifyWpApproveState(raw: string | null, secretKey: Buffer, now: Date): WpApproveState | null {
  if (!raw) return null;
  const [body, sig] = raw.split(".");
  if (!body || !sig) return null;
  const want = createHmac("sha256", stateKey(secretKey)).update(body).digest();
  let got: Buffer;
  try {
    got = Buffer.from(sig, "base64url");
  } catch {
    return null;
  }
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as WpApproveState;
    if (typeof p.v !== "string" || typeof p.c !== "string" || typeof p.s !== "string" || typeof p.r !== "string" || typeof p.e !== "number") return null;
    if (p.e < now.getTime()) return null;
    return p;
  } catch {
    return null;
  }
}

/** The link Claudia sends the owner: WordPress's own approve page, returning to us with the signed state. */
export function wpApproveLink(o: { authorizeUrl: string; baseUrl: string; state: string }): string {
  const back = `${o.baseUrl.replace(/\/+$/, "")}${WP_APPROVED_PATH}?state=${encodeURIComponent(o.state)}`;
  const u = new URL(o.authorizeUrl);
  u.searchParams.set("app_name", "Claudia");
  u.searchParams.set("app_id", CLAUDIA_WP_APP_ID);
  u.searchParams.set("success_url", back);
  u.searchParams.set("reject_url", `${back}&rejected=1`);
  return u.toString();
}

/** The address in the chat: short, on our own domain; it sends the owner on to wpApproveLink (src/server/wp-approved.ts). */
export const WP_CONNECT_PATH = "/api/wp/connect";
/** What nearly every WordPress has; a site that differs carries its own addresses in the ticket. */
const usualRoot = (site: string) => `${site}/wp-json/`;
const usualAuthorize = (site: string) => `${site}/wp-admin/authorize-application.php`;
const signTicket = (body: string, secretKey: Buffer) =>
  createHmac("sha256", createHmac("sha256", secretKey).update("claudia-wp-connect-ticket-v1").digest()).update(body).digest().subarray(0, 16);

/**
 * The full approve link is close to a thousand characters, most of a phone screen in the chat. This one holds the same facts in a
 * signed note of a fraction of that. Nothing is stored; it expires with the state it turns into.
 */
export function wpConnectLink(o: { state: WpApproveState; authorizeUrl: string; baseUrl: string; secretKey: Buffer }): string {
  const { v, c, s, r, e } = o.state;
  const facts: (string | number)[] = [v, c, s, Math.floor(e / 1000)];
  if (r !== usualRoot(s) || o.authorizeUrl !== usualAuthorize(s)) facts.push(r, o.authorizeUrl);
  const body = Buffer.from(JSON.stringify(facts)).toString("base64url");
  return `${o.baseUrl.replace(/\/+$/, "")}${WP_CONNECT_PATH}?t=${body}.${signTicket(body, o.secretKey).toString("base64url")}`;
}

/** Where a wpConnectLink leads: WordPress's own approve page; null when the note is not ours or has expired. */
export function openWpConnectTicket(raw: string | null, o: { baseUrl: string; secretKey: Buffer; now: Date }): string | null {
  const [body, sig, ...rest] = (raw ?? "").split(".");
  if (!body || !sig || rest.length > 0) return null;
  const given = Buffer.from(sig, "base64url");
  const want = signTicket(body, o.secretKey);
  if (given.length !== want.length || !timingSafeEqual(given, want)) return null;
  // Signed by us, so the shape is ours.
  const [v, c, s, seconds, r = usualRoot(s), authorizeUrl = usualAuthorize(s)] = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as [string, string, string, number, string?, string?];
  const e = seconds * 1000;
  if (e <= o.now.getTime()) return null;
  return wpApproveLink({ authorizeUrl, baseUrl: o.baseUrl, state: signWpApproveState({ v, c, s, r, e }, o.secretKey) });
}

export interface WpApproveDeps {
  store: Store;
  secretKey: Buffer | null;
  fetch?: typeof fetch;
  now?: () => Date;
}

export type WpApproveOutcome =
  | { ok: true; state: WpApproveState; siteName: string; siteUrl: string; destination: Destination }
  | { ok: false; why: "expired" | "rejected" | "mismatch" | "no_rights" | "failed" | "unavailable"; state: WpApproveState | null };

/**
 * Finishes the approval: checks the state and that WordPress answered for the same site, checks the password works and
 * belongs to someone who may edit pages, then stores the connection (replacing a plugin connection, if any).
 */
export async function completeWpApprove(d: WpApproveDeps, q: { state: string | null; siteUrl: string | null; userLogin: string | null; password: string | null; rejected: boolean }): Promise<WpApproveOutcome> {
  if (!d.secretKey) return { ok: false, why: "unavailable", state: null };
  const now = (d.now ?? (() => new Date()))();
  const state = verifyWpApproveState(q.state, d.secretKey, now);
  if (!state) return { ok: false, why: "expired", state: null };
  // The chat in the link must still be this venue's owner (a removed member's old link connects nothing).
  const member = await d.store.findMember(state.c);
  if (!member || member.venue_id !== state.v || member.role !== "owner") return { ok: false, why: "expired", state: null };
  if (q.rejected || !q.password || !q.userLogin) return { ok: false, why: "rejected", state };
  if (!q.siteUrl || hostOf(q.siteUrl) !== hostOf(state.s)) return { ok: false, why: "mismatch", state };
  const client = new WpCoreClient({ apiRoot: state.r, user: q.userLogin, appPassword: q.password, fetch: d.fetch });
  let me: Awaited<ReturnType<WpCoreClient["me"]>>;
  let siteName = "";
  try {
    me = await client.me();
    siteName = (await client.options().catch(() => null))?.blogname ?? "";
  } catch (e) {
    return { ok: false, why: e instanceof WordPressApiError && e.status === 401 ? "rejected" : "failed", state };
  }
  if (!me.canEditPages) return { ok: false, why: "no_rights", state };
  const destination = await d.store.upsertDestination({
    venue_id: state.v,
    kind: "wordpress",
    config: { site_url: state.s, site_name: siteName || hostOf(state.s), mode: "app_password", api_root: state.r, wp_version: "", plugin_version: null, connected_at: now.toISOString(), connected_user: me.login },
    secrets: encryptSecrets({ user: q.userLogin, app_password: q.password }, d.secretKey),
    status: "connected",
  });
  return { ok: true, state, siteName: siteName || hostOf(state.s), siteUrl: state.s, destination };
}
