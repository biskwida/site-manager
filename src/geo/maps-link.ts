// src/geo/maps-link.ts
// Reading a Google Maps link without Google's paid API: which links are ours to follow, and the pin or the place's text inside one. Client-safe and pure.

/** Hosts a Google Maps link lives on or passes through. The server follows a short link only across these. */
function googleMapsUrl(raw: string): URL | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || u.port !== "" || u.username !== "") return null;
  const h = u.hostname;
  const google = /^(?:www\.|maps\.|consent\.)?google\.(?:com|bg)$/.test(h);
  if (h === "maps.app.goo.gl" || (h === "goo.gl" && u.pathname.startsWith("/maps/"))) return u;
  if (!google) return null;
  return h.startsWith("maps.") || h.startsWith("consent.") || u.pathname.startsWith("/maps") ? u : null;
}

/** The Google Maps link in a pasted text (a phone shares "Name, address https://maps.app.goo.gl/…"), or null. */
export function mapsLinkIn(text: string): string | null {
  for (const m of text.matchAll(/https?:\/\/\S+/gi)) {
    const u = googleMapsUrl(m[0].replace(/^http:/i, "https:"));
    if (u && !u.hostname.startsWith("consent.")) return u.toString();
  }
  return null;
}

/** The next address to ask for when a link redirects, or null when it leaves Google Maps. The cookie page names the real one in `continue`. */
export function nextMapsHop(location: string, from: string): string | null {
  let target: string;
  try {
    target = new URL(location, from).toString();
  } catch {
    return null;
  }
  const u = googleMapsUrl(target);
  if (!u) return null;
  if (!u.hostname.startsWith("consent.")) return u.toString();
  return mapsLinkIn(u.searchParams.get("continue") ?? "");
}

export interface MapsPlace { pin: { lat: number; lng: number } | null; text: string | null;
  /** False when the point is only the middle of the map: good for the city, not for a street. */
  exact: boolean }

const NUM = "(-?\\d{1,3}\\.\\d+)";
/** The place's own pin (!3d…!4d…), a searched point, or the middle of the map (@…), and the text of the place or search. */
export function readMapsUrl(raw: string): MapsPlace {
  const u = new URL(raw);
  const q = u.searchParams.get("q") ?? u.searchParams.get("query") ?? u.searchParams.get("destination") ?? "";
  const path = u.pathname;
  const own = new RegExp(`!3d${NUM}!4d${NUM}`).exec(path) ?? new RegExp(`^\\s*${NUM},\\s*${NUM}\\s*$`).exec(q);
  const at = own ?? new RegExp(`/@${NUM},${NUM}`).exec(path);
  const lat = Number(at?.[1]);
  const lng = Number(at?.[2]);
  const pin = at && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : null;
  const named = /\/maps\/(?:place|search)\/([^/@]+)/.exec(path)?.[1];
  let text: string | null = null;
  try {
    text = named ? decodeURIComponent(named.replace(/\+/g, " ")).trim() : /\p{L}/u.test(q) ? q.trim() : null;
  } catch {
    // a broken escape: the pin is still good
  }
  return { pin, text: text || null, exact: own !== null };
}
