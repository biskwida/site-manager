import { describe, expect, it, vi } from "vitest";
import { townIn } from "../src/builder/town";
import { findPlace } from "../src/geo/city";
import { mapsLinkIn, nextMapsHop, readMapsUrl } from "../src/geo/maps-link";
import { handleFindCity } from "../src/server/find-city";
import { InMemoryStore } from "../src/store/memory";

const json = (b: unknown) => Response.json(b);
const SHORT = "https://maps.app.goo.gl/AbC123";
const LONG = "https://www.google.com/maps/place/Coffique/@42.69,23.33,17z/data=!3m1!4b1!4m6!3m5!1s0x0!8m2!3d42.6931!4d23.3391";

describe("townIn", () => {
  it.each([["ул. Шипка 12, София", "София"], ["12 Shipka St, Varna, Bulgaria", "Varna"], ["ул. София 5, Пловдив", "Пловдив"], ["ул. София 5", null], ["ул. Шипка 12", null]])("%s", (a, t) => expect(townIn(a)).toBe(t));
});

describe("Google Maps links", () => {
  it("finds the link in what a phone shares, and no other link", () => {
    expect(mapsLinkIn(`Coffique ${SHORT}`)).toBe(SHORT);
    for (const t of ["https://maps.app.goo.gl.evil.com/x", "https://www.google.com/search?q=x", "https://goo.gl/x", "https://evil.com/maps", "https://u@www.google.com/maps/x", "ул. Шипка 12"]) expect(mapsLinkIn(t)).toBeNull();
  });
  it("follows redirects only inside Google Maps, through the cookie page too", () => {
    expect(nextMapsHop(LONG, SHORT)).toContain("/maps/place/Coffique");
    expect(nextMapsHop(`https://consent.google.com/ml?continue=${encodeURIComponent(LONG)}`, SHORT)).toContain("/maps/place/Coffique");
    expect(nextMapsHop("http://169.254.169.254/", SHORT)).toBeNull();
    expect(nextMapsHop(`https://consent.google.com/ml?continue=${encodeURIComponent("http://10.0.0.1/")}`, SHORT)).toBeNull();
  });
  it("prefers the place's pin to the middle of the map", () => expect(readMapsUrl(LONG).pin).toEqual({ lat: 42.6931, lng: 23.3391 }));
});

describe("findPlace", () => {
  it("reads street and city at the pin of a short link", async () => {
    const f = vi.fn(async (u: string) => (u === SHORT ? new Response(null, { status: 302, headers: { location: LONG } }) : json({ address: { road: "ул. Кракра", house_number: "24", city: "София" } })));
    expect(await findPlace({ fetch: f as unknown as typeof fetch }, SHORT, "bg")).toEqual({ address: "ул. Кракра 24", city: "София" });
    expect(f.mock.calls[1][0]).toContain("lat=42.6931");
  });
  it("needs no lookup when the link spells the address out", async () => {
    const f = vi.fn();
    expect(await findPlace({ fetch: f as unknown as typeof fetch }, `https://www.google.com/maps/place/${encodeURIComponent("Coffique, ул. Кракра 24, 1504 София")}/`, "bg")).toEqual({ address: "ул. Кракра 24", city: "София" });
    expect(f).not.toHaveBeenCalled();
  });
  it("never guesses the city of a bare street", async () => {
    const f = vi.fn();
    expect((await findPlace({ fetch: f as unknown as typeof fetch }, "ул. Раковски 5", "bg")).city).toBeNull();
    expect(f).not.toHaveBeenCalled();
  });
  it("the middle of a map gives the city, not a street", async () => {
    const f = (async () => json({ address: { road: "Гладстон", city: "Пловдив" } })) as unknown as typeof fetch;
    expect(await findPlace({ fetch: f }, "https://www.google.com/maps/@42.1430,24.7496,17z", "bg")).toEqual({ address: null, city: "Пловдив" });
  });
  it("tries the map once more when it refuses, and waits its turn", async () => {
    let n = 0;
    const f = (async () => (++n === 1 ? new Response("", { status: 503 }) : json({ address: { road: "Шипка", city: "София" } }))) as unknown as typeof fetch;
    expect(await findPlace({ fetch: f, retryMs: 1 }, LONG, "bg")).toEqual({ address: "Шипка", city: "София" });
    const turns = [false, true];
    expect((await findPlace({ fetch: f, retryMs: 1, mayAsk: async () => turns.shift() ?? false }, LONG, "bg")).city).toBe("София");
  });
  it("a failure is nothing found", async () => {
    const down = (async () => { throw new Error("x"); }) as unknown as typeof fetch;
    expect(await findPlace({ fetch: down }, SHORT, "en")).toEqual({ address: null, city: null });
    expect(await findPlace({ fetch: down, retryMs: 1 }, LONG, "en")).toEqual({ address: null, city: null });
  });
});

describe("POST /api/start/city", () => {
  const req = (body: unknown, origin = "https://getclaudia.app") => new Request("https://getclaudia.app/api/start/city", { method: "POST", headers: { origin, host: "getclaudia.app", "content-type": "application/json" }, body: JSON.stringify(body) });
  const d = () => ({ store: new InMemoryStore(), config: { rateSalt: "s" }, now: () => new Date("2027-01-01T10:00:00Z") });
  it("answers, refuses other sites and bad bodies, and stops a flood", async () => {
    const deps = d();
    expect(await (await handleFindCity(req({ text: "ул. Шипка 12, София", lang: "bg" }), deps)).json()).toEqual({ address: null, city: "София" });
    expect((await handleFindCity(req({ text: "x" }, "https://evil.com"), deps)).status).toBe(403);
    expect((await handleFindCity(req({ text: 5 }), deps)).status).toBe(400);
    let last = 200;
    for (let i = 0; i < 45; i++) last = (await handleFindCity(req({ text: "София" }), deps)).status;
    expect(last).toBe(429);
  });
});
