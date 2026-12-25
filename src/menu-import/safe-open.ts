// src/menu-import/safe-open.ts
// Server-only. Opens a link a stranger may have written (a QR code on a table, a link in a chat) without letting it reach anything
// but a public web server:
//   - http or https on the usual port, a real domain name, no user name or password in the address;
//   - every hop is checked, redirects included, and followed by hand;
//   - the name is resolved once, every address must be public, and the connection goes to exactly that address (a name that answers
//     differently the second time cannot move it to a private network);
//   - no cookies, a time limit for the whole chain and a size limit on what is read, also after unpacking.
import dns from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { BlockList, isIP } from "node:net";
import { brotliDecompressSync, gunzipSync, inflateSync } from "node:zlib";

export type LinkProblem = "bad_link" | "blocked" | "unreachable" | "too_big";
export class LinkError extends Error {
  constructor(readonly code: LinkProblem) {
    super(code);
  }
}

export interface Opened {
  /** The address that answered, after redirects. */
  url: string;
  bytes: Uint8Array;
  contentType: string;
}
export interface RawResponse {
  status: number;
  headers: Record<string, string | undefined>;
  body: Uint8Array;
}
export interface OpenDeps {
  /** DNS lookup, replaceable in tests. */
  resolve?: (host: string) => Promise<string[]>;
  /** One request to one address, without following redirects; replaceable in tests. */
  request?: (url: URL, address: string, o: { maxBytes: number; signal: AbortSignal }) => Promise<RawResponse>;
}
export type OpenLink = (url: string, o?: { maxBytes?: number; timeoutMs?: number }) => Promise<Opened>;

const MAX_REDIRECTS = 5;
export const OPEN_MAX_BYTES = 10 * 1024 * 1024;
const OPEN_TIMEOUT_MS = 15_000;
const URL_MAX = 2048;

const NOT_PUBLIC = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) NOT_PUBLIC.addSubnet(net, bits, "ipv4");
// Of IPv6 only 2000::/3 is public; inside it, the ranges that carry an IPv4 address (Teredo, 6to4) and the documentation range are not.
const GLOBAL_V6 = new BlockList();
GLOBAL_V6.addSubnet("2000::", 3, "ipv6");
for (const [net, bits] of [["2001::", 32], ["2001:db8::", 32], ["2002::", 16]] as const) NOT_PUBLIC.addSubnet(net, bits, "ipv6");

/** Whether an IP address is on the public internet. */
export function isPublicAddress(address: string): boolean {
  const kind = isIP(address);
  if (kind === 4) return !NOT_PUBLIC.check(address, "ipv4");
  if (kind === 6) return GLOBAL_V6.check(address, "ipv6") && !NOT_PUBLIC.check(address, "ipv6");
  return false;
}

/** The address as it may be opened, or a LinkError. "menu.example.bg/a" is read as https. */
export function checkLink(raw: string): URL {
  const typed = raw.trim();
  if (!typed || typed.length > URL_MAX || /\s/.test(typed)) throw new LinkError("bad_link");
  let u: URL;
  try {
    u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(typed) && !/^[^/:]+\.[^/:]+:\d+/.test(typed) ? typed : `https://${typed}`);
  } catch {
    throw new LinkError("bad_link");
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new LinkError("bad_link");
  if (u.username || u.password || u.port) throw new LinkError("blocked");
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  if (host.startsWith("[") || isIP(host)) throw new LinkError("blocked");
  if (!host.includes(".")) throw new LinkError(host === "localhost" ? "blocked" : "bad_link");
  if (/\.(local|localhost|internal|lan|home|arpa)$/.test(host)) throw new LinkError("blocked");
  u.hash = "";
  return u;
}

function unpack(body: Uint8Array, encoding: string, maxBytes: number): Uint8Array {
  const o = { maxOutputLength: maxBytes };
  try {
    if (encoding === "gzip" || encoding === "x-gzip") return gunzipSync(body, o);
    if (encoding === "br") return brotliDecompressSync(body, o);
    if (encoding === "deflate") return inflateSync(body, o);
  } catch (e) {
    throw new LinkError((e as NodeJS.ErrnoException).code === "ERR_BUFFER_TOO_LARGE" ? "too_big" : "unreachable");
  }
  return body;
}

/** One request, connected to `address` whatever the name resolves to now. */
export function requestPinned(url: URL, address: string, o: { maxBytes: number; signal: AbortSignal }): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const family = isIP(address);
    const req = (url.protocol === "https:" ? https : http).request(
      url,
      {
        method: "GET",
        agent: false,
        signal: o.signal,
        lookup: (_host, opts, cb) => (opts.all ? (cb as unknown as (e: null, a: { address: string; family: number }[]) => void)(null, [{ address, family }]) : cb(null, address, family)),
        headers: { "user-agent": "ClaudiaMenuReader/1.0 (+https://getclaudia.app)", accept: "text/html,application/xhtml+xml,application/pdf,image/*;q=0.9,*/*;q=0.5", "accept-language": "bg,en;q=0.8", "accept-encoding": "gzip, br, deflate" },
      },
      (res) => {
        const headers = Object.fromEntries(Object.entries(res.headers).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v]));
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400) {
          res.destroy();
          resolve({ status, headers, body: new Uint8Array() });
          return;
        }
        if (Number(headers["content-length"]) > o.maxBytes) {
          res.destroy();
          reject(new LinkError("too_big"));
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (c: Buffer) => {
          size += c.length;
          if (size > o.maxBytes) {
            res.destroy();
            reject(new LinkError("too_big"));
          } else chunks.push(c);
        });
        res.on("end", () => resolve({ status, headers, body: Buffer.concat(chunks) }));
        res.on("error", reject);
      },
    );
    req.on("error", reject);
    req.end();
  });
}

const systemResolve = async (host: string) => (await dns.lookup(host, { all: true })).map((a) => a.address);

/** Opens links under the rules above; every failure is a LinkError. The addresses are never logged. */
export function makeOpenLink(d: OpenDeps = {}): OpenLink {
  const resolve = d.resolve ?? systemResolve;
  const request = d.request ?? requestPinned;
  return async (raw, o = {}) => {
    const maxBytes = o.maxBytes ?? OPEN_MAX_BYTES;
    const signal = AbortSignal.timeout(o.timeoutMs ?? OPEN_TIMEOUT_MS);
    let url = checkLink(raw);
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const addresses = await resolve(url.hostname).catch(() => [] as string[]);
      if (addresses.length === 0) throw new LinkError("unreachable");
      if (!addresses.every(isPublicAddress)) throw new LinkError("blocked");
      // IPv4 first: not every server this runs on has an IPv6 route.
      const address = addresses.find((a) => isIP(a) === 4) ?? addresses[0];
      let res: RawResponse;
      try {
        res = await request(url, address, { maxBytes, signal });
      } catch (e) {
        throw e instanceof LinkError ? e : new LinkError("unreachable");
      }
      const location = res.headers.location;
      if (res.status >= 300 && res.status < 400 && location) {
        let next: string;
        try {
          next = new URL(location, url).toString();
        } catch {
          throw new LinkError("unreachable");
        }
        url = checkLink(next);
        continue;
      }
      if (res.status < 200 || res.status >= 300) throw new LinkError("unreachable");
      const bytes = unpack(res.body, (res.headers["content-encoding"] ?? "").trim().toLowerCase(), maxBytes);
      return { url: url.toString(), bytes, contentType: (res.headers["content-type"] ?? "").toLowerCase() };
    }
    throw new LinkError("unreachable");
  };
}
