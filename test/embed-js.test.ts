// public/embed.js: the one-line embed for sites we did not build. Rendered here without a browser through
// window.Claudia.render against the same feed fixture the WordPress plugin's tests use.
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";

type Render = (block: string, state: unknown, nowMs: number, lang: string) => string;

function loadEmbed(): Render {
  const code = readFileSync("public/embed.js", "utf8");
  const window: Record<string, unknown> = {};
  const document = { currentScript: { src: "https://getclaudia.app/embed.js", getAttribute: () => null }, readyState: "complete", querySelectorAll: () => [], addEventListener: () => {} };
  runInNewContext(code, { window, document, Intl, Date, URL, Number, String, Object, Math, isNaN, encodeURIComponent, setInterval: () => 0 });
  return (window.Claudia as { render: Render }).render;
}

const feed = JSON.parse(readFileSync("integrations/wordpress/tests/fixtures/feed.json", "utf8")) as { state: Record<string, unknown> & { venue: Record<string, unknown>; items: Record<string, unknown>[] } };
const render = loadEmbed();
// Thursday 2026-10-08 12:00 in Sofia (UTC+3).
const NOON = Date.parse("2026-10-08T09:00:00Z");

describe("embed.js", () => {
  it("renders the menu with prices, allergens and sold-out marks, in both languages", () => {
    const bg = render("menu", feed.state, Date.parse("2026-10-09T12:00:00Z"), "bg");
    expect(bg).toContain("Еспресо");
    expect(bg).toContain("1,80 €");
    expect(bg).toContain("Изчерпано до 09.10.2026, 18:00");
    expect(bg).toContain("Кодове на алергените");
    expect(bg).not.toContain("Стара категория");
    const en = render("menu", feed.state, NOON, "en");
    expect(en).toContain("Espresso");
    expect(en).toContain("€1.80");
  });

  it("shows open now and the week's hours in the venue's time zone", () => {
    const html = render("hours", feed.state, NOON, "en");
    expect(html).toContain("Open until 18:00");
    expect(html).toContain('class="sm-today"><th scope="row">Thu');
    expect(html).toContain("Upcoming closures");
    expect(render("hours", feed.state, Date.parse("2026-10-08T03:00:00Z"), "en")).toContain("Opens today at 08:00");
    // Saturday evening: closed, next opening Monday 08:00 (Sunday has no hours).
    expect(render("hours", feed.state, Date.parse("2026-10-10T18:00:00Z"), "en")).toContain("Closed · opens 12 Oct 2026, 08:00");
  });

  it("escapes text from the feed and drops non-http links", () => {
    const state = structuredClone(feed.state);
    state.venue.name = '<img src=x onerror="alert(1)">';
    state.venue.maps_url = "javascript:alert(1)";
    const html = render("hours", state, NOON, "en") + render("text:name", state, NOON, "en");
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
    expect(html).not.toContain("javascript:");
  });

  it("renders nothing for empty specials or an unknown block", () => {
    const state = structuredClone(feed.state);
    state.items = state.items.map((i) => ({ ...i, is_special: false }));
    expect(render("specials", state, NOON, "bg")).toBe("");
    expect(render("nope", feed.state, NOON, "bg")).toBe("");
  });
});

describe("embed.js file", () => {
  it("is pure ASCII, so a host page in any encoding (windows-1251 too) reads its Bulgarian labels right", () => {
    expect(/[^\x00-\x7f]/.test(readFileSync("public/embed.js", "utf8"))).toBe(false);
  });
});
