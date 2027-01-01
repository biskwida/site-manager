// src/geo/city.ts
// The city of an address or a Google Maps link, so the sign-up forms fill it in by themselves. No Google API: the link is read for its pin
// and OpenStreetMap (Nominatim) names the street and the city there. Nothing found is null and the owner types it; never a throw.
import { namesTown, townIn } from "../builder/town";
import type { Lang } from "../domain/types";
import { mapsLinkIn, nextMapsHop, readMapsUrl } from "./maps-link";
import { OSM_USER_AGENT } from "./osm";

export interface FoundPlace { address: string | null; city: string | null }
export interface CityDeps {
  fetch?: typeof fetch;
  /** Asked before each Nominatim request: its policy allows one a second from all of us together. False skips the request. */
  mayAsk?: () => Promise<boolean>;
  /** The pause before the second try; tests shorten it. */
  retryMs?: number;
}

const NOTHING: FoundPlace = { address: null, city: null };
const NOMINATIM = "https://nominatim.openstreetmap.org";
const TIMEOUT_MS = 5_000;
const MAX_HOPS = 4;

type OsmAddress = Partial<Record<"city" | "town" | "village" | "hamlet" | "road" | "pedestrian" | "house_number", string>>;
const cityOf = (a: OsmAddress | undefined): string | null => (a?.city ?? a?.town ?? a?.village ?? a?.hamlet)?.trim() || null;

/** Asks once more after a moment: the free service now and then refuses one request and answers the next. */
async function nominatim(...a: Parameters<typeof askNominatim>): Promise<unknown> {
  const first = await askNominatim(...a);
  if (first !== null) return first;
  await new Promise((r) => setTimeout(r, a[0].retryMs ?? 1_100));
  return askNominatim(...a);
}

async function askNominatim(d: CityDeps, path: "search" | "reverse", params: Record<string, string>, lang: Lang): Promise<unknown> {
  try {
    if (d.mayAsk && !(await d.mayAsk())) return null;
    const url = `${NOMINATIM}/${path}?${new URLSearchParams({ ...params, format: "jsonv2", addressdetails: "1", "accept-language": lang })}`;
    const res = await (d.fetch ?? fetch)(url, { headers: { "User-Agent": OSM_USER_AGENT, Accept: "application/json" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) throw new Error(String(res.status));
    return await res.json();
  } catch (e) {
    console.warn(`[geo] city ${path} failed: ${e instanceof Error ? (/^\d+$/.test(e.message) ? e.message : e.name) : "error"}`);
    return null;
  }
}

/** Follows a short link by hand, only across Google's own map addresses, until one says where the place is. */
async function openLink(d: CityDeps, link: string): Promise<ReturnType<typeof readMapsUrl>> {
  let url = link;
  for (let hop = 0; ; hop++) {
    const place = readMapsUrl(url);
    if (place.pin || place.text || hop === MAX_HOPS) return place;
    try {
      const res = await (d.fetch ?? fetch)(url, { redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) });
      await res.body?.cancel();
      const next = nextMapsHop(res.headers.get("location") ?? "", url);
      if (!res.headers.get("location") || !next) return place;
      url = next;
    } catch {
      return place;
    }
  }
}

/** The street and number in "Coffique, ул. Кракра 24, 1504 София": the part with a number that is not the postal code. */
const streetIn = (text: string): string | null => text.split(",").map((p) => p.trim()).find((p) => /\p{L}.*\d/u.test(p) && !/^\d{4}\s/.test(p)) ?? null;

async function cityOfAddress(d: CityDeps, address: string, lang: Lang): Promise<string | null> {
  const listed = townIn(address);
  if (listed) return listed;
  if (namesTown(address)) {
    const hits = await nominatim(d, "search", { q: address, countrycodes: "bg", limit: "1" }, lang);
    return Array.isArray(hits) ? cityOf((hits[0] as { address?: OsmAddress } | undefined)?.address) : null;
  }
  // "ул. Шипка 12" alone is a street of many towns, and the map's first answer is the biggest one ("ул. Раковски 5" → Sofia). A wrong city
  // on a business's site is worse than an empty field, so the owner types it.
  return null;
}

/** What is typed or pasted in an address field → its city, and for a Google Maps link also the street and number. */
export async function findPlace(d: CityDeps, input: string, lang: Lang): Promise<FoundPlace> {
  const text = input.trim();
  const link = mapsLinkIn(text);
  if (!link) return text ? { address: null, city: await cityOfAddress(d, text, lang) } : NOTHING;
  const place = await openLink(d, link);
  const written = place.text ? { address: streetIn(place.text), city: townIn(place.text) } : NOTHING;
  if ((written.address && written.city) || !place.pin) return written;
  const at = (await nominatim(d, "reverse", { lat: String(place.pin.lat), lon: String(place.pin.lng), zoom: "18" }, lang)) as { address?: OsmAddress } | null;
  const road = !place.exact ? undefined : at?.address?.road ?? at?.address?.pedestrian;
  return { address: written.address ?? (road ? [road, at?.address?.house_number].filter(Boolean).join(" ") : null), city: cityOf(at?.address) ?? written.city };
}
