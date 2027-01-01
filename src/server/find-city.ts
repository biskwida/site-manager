// src/server/find-city.ts
// POST /api/start/city { text, lang } → { address, city }, both null when nothing was found. Open to signed-out visitors (the website
// wizard is), so it is limited per visitor, and Nominatim is asked at most once a second by all of them together.
import type { Config } from "../config";
import { findPlace } from "../geo/city";
import type { Store } from "../store/types";
import { sameOrigin } from "./admin-auth";
import { sha256Hex } from "./hash";
import { clientIp } from "./wizard";

const PER_IP_PER_HOUR = 40;
const HOUR_MS = 3_600_000;
const MAX_TEXT = 2000;

export async function handleFindCity(req: Request, d: { store: Pick<Store, "bumpRateLimit">; config: Pick<Config, "rateSalt">; now: () => Date; fetch?: typeof fetch }): Promise<Response> {
  const nothing = (status = 200) => Response.json({ address: null, city: null }, { status });
  if (!sameOrigin(req)) return nothing(403);
  const b = (await req.json().catch(() => null)) as { text?: unknown; lang?: unknown } | null;
  if (typeof b?.text !== "string" || !b.text.trim() || b.text.length > MAX_TEXT) return nothing(400);
  try {
    if (!(await d.store.bumpRateLimit(`city:${sha256Hex(clientIp(req) + d.config.rateSalt)}`, HOUR_MS, PER_IP_PER_HOUR, d.now().toISOString()))) return nothing(429);
    const mayAsk = () => d.store.bumpRateLimit("city:nominatim", 1000, 1, d.now().toISOString());
    return Response.json(await findPlace({ fetch: d.fetch, mayAsk }, b.text, b.lang === "en" ? "en" : "bg"));
  } catch (e) {
    console.warn(`[geo] city failed: ${e instanceof Error ? e.name : "error"}`);
    return nothing();
  }
}
