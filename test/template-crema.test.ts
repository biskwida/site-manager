// test/template-crema.test.ts
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { DraftInfo, Lang, SiteState } from "@/src/domain/types";
import { LangProvider } from "@/src/i18n";
import { EXTREME_ACCENTS, LOOK_ACCENT_PRESETS, makeDemo, sweepAccents } from "./helpers";

// next/font/google only works through the Next.js compiler; at test time its module is empty, so stub every family the templates use.
// (The global mock in test/setup.ts returns generic names; this file asserts the fv-* values below, so it keeps its own.)
vi.mock("next/font/google", () => {
  const font = (name: string) => () => ({ className: `f-${name}`, variable: `fv-${name}`, style: { fontFamily: name } });
  return { Prata: font("prata"), Golos_Text: font("golos") };
});

import { contrastRatio } from "@/src/templates/shared/color";
import { def } from "@/src/templates/crema";
import { columns } from "@/src/templates/crema/Gallery";
import { accentVars, groundVars } from "@/src/templates/crema/Template";
import { groundFor } from "@/src/templates/shared/ground";

// createElement passes children positionally, which LangProvider's required `children` prop type does not model.
const Provider = LangProvider as (props: { defaultLang: Lang; children?: ReactNode }) => ReactNode;

const NOW = Date.parse("2026-10-09T09:00:00.000Z"); // Fri 12:00 Sofia; demo hours 08:00–18:00
const CSS = readFileSync(new URL("../src/templates/crema/styles.css", import.meta.url), "utf8");

async function render(lang: Lang, opts: { page?: "home" | "menu"; now?: number; mutate?: (s: SiteState) => void; draft?: DraftInfo | null } = {}) {
  const { store, venue } = await makeDemo();
  const state = await store.getSite(venue.id);
  opts.mutate?.(state);
  return renderToStaticMarkup(
    createElement(Provider, { defaultLang: lang },
      createElement(def.Component, { state, now: opts.now ?? NOW, slug: "agala", page: opts.page ?? "menu", draft: opts.draft ?? null, live: false, feedUrl: "/api/site/agala" })),
  );
}

/** Six gallery photos on the demo venue (it ships with none). */
const withGallery = (s: SiteState) => {
  for (let n = 0; n < 6; n++) {
    s.media.push({ id: `g-${n}`, venue_id: s.venue.id, storage_path: `x/g-${n}.jpg`, public_url: `https://abc.supabase.co/storage/v1/object/public/media/x/g-${n}.jpg`, is_gallery: true, position: n, created_at: "2026-10-01T00:00:00.000Z" });
  }
};

describe("crema template", () => {
  it("is registered with Cyrillic-capable fonts and the matcha accent default", () => {
    expect(def.id).toBe("crema");
    expect(def.fontVars).toContain("fv-prata");
    expect(def.fontVars).toContain("fv-golos");
    expect(def.accentDefault).toBe("#1e6e4b");
    expect(def.business_types).toContain("cafe");
  });
  it("renders the menu page in Bulgarian: name, category, item, bg price, open status", async () => {
    const html = await render("bg");
    expect(html).toContain("Кафене „Ъгъла“");
    expect(html).toContain("Закуски");
    expect(html).toContain("Капучино");
    expect(html).toContain("2,90 €");
    expect(html).toContain("Отворено до 18:00");
    expect(html).toContain('class="tpl-crema');
  });
  it("renders the menu page in English with en prices", async () => {
    const html = await render("en");
    expect(html).toContain("Pastries");
    expect(html).toContain("Cappuccino");
    expect(html).toContain("€2.90");
    expect(html).toContain("Open until 18:00");
  });
  it("shows the holiday note when today is a holiday", async () => {
    const mutate = (s: SiteState) => { s.holidays.push({ id: "h1", venue_id: s.venue.id, date: "2026-10-09", note_bg: "Инвентаризация", note_en: "Stock count" }); };
    expect(await render("en", { mutate })).toContain("Stock count");
    expect(await render("bg", { mutate })).toContain("Инвентаризация");
  });
  it("says closed when today's hours are null", async () => {
    const mutate = (s: SiteState) => { s.venue.hours = { ...s.venue.hours, fri: null }; };
    expect(await render("en", { mutate })).toContain("Closed");
    expect(await render("bg", { mutate })).toContain("Затворено");
  });
  it("says closed today when nothing opens later this week", async () => {
    const mutate = (s: SiteState) => { s.venue.hours = { mon: null, tue: null, wed: null, thu: null, fri: null, sat: null, sun: null }; };
    expect(await render("en", { mutate })).toContain("Closed today");
    expect(await render("bg", { mutate })).toContain("Днес е почивен ден");
  });
  it("says opens later before opening time", async () => {
    const now = Date.parse("2026-10-09T04:00:00.000Z"); // Fri 07:00 Sofia, opens 08:00
    expect(await render("en", { now })).toContain("Opens today at 08:00");
    expect(await render("bg", { now })).toContain("Отваря днес в 08:00");
  });
  it("keeps sold-out items (with a tag) and hides expired specials", async () => {
    const mutate = (s: SiteState) => {
      s.items[1].sold_out_until = "2026-10-10T06:00:00.000Z";
      s.items.push({ ...s.items[0], id: "sp-old", name_bg: "Стара оферта", name_en: "Old special", is_special: true, special_expires_at: "2026-10-09T08:00:00.000Z" });
    };
    const html = await render("en", { mutate });
    expect(html).toContain("Sold out until");
    expect(html).toContain("Cappuccino");
    expect(html).not.toContain("Old special");
  });
  it("renders the home page with picks from the menu, the visit card and no gallery when there are no photos", async () => {
    const html = await render("en", { page: "home" });
    expect(html).toContain("From the menu");
    expect(html).toContain("Visit us");
    expect(html).toContain("Opening hours");
    expect(html).toContain('id="visit"');
    expect(html).not.toContain('aria-labelledby="gallery"');
    expect(html).not.toContain("cr-parallax");
  });
  it("uses the first photo for the wide picture, the second on the visit card and the rest in the strip", async () => {
    const html = await render("en", { page: "home", mutate: withGallery });
    expect(html).toContain('aria-labelledby="gallery"');
    const at = (n: number) => html.indexOf(`g-${n}.jpg`);
    for (let n = 0; n < 6; n++) expect(at(n), `photo ${n}`).toBeGreaterThan(-1);
    expect(html.match(/cr-strip-photo/g)?.length).toBe(4);
    expect(html.match(/class="cr-parallax /g)?.length).toBe(1);
  });
  it("lays the strip out in full rows where it can: up to four in a row, then fours or threes", () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map(columns)).toEqual([1, 2, 3, 4, 3, 3, 4, 4, 3, 3, 4, 4]);
    expect(columns(0)).toBe(1);
  });
  it("blends product photos into the paper on a light ground only (multiply would black them out on a dark one)", () => {
    expect(groundVars(groundFor("#1f2a24"), "#d9a05b")["--cr-photo-blend"]).toBe("normal");
    expect(groundVars(groundFor("#f3eadb"), "#1e6e4b")["--cr-photo-blend"]).toBe("multiply");
    expect(groundVars(null, "#1e6e4b")).toEqual({});
    expect(CSS).toMatch(/mix-blend-mode:\s*var\(--cr-photo-blend, multiply\)/);
  });
  it("keeps single-class margins on lists and paragraphs: the reset stays at one class of specificity", () => {
    expect(CSS).toMatch(/\.tpl-crema :where\(ul, dl, dd, p\)\s*\{\s*margin: 0; padding: 0;/);
    expect(CSS).not.toMatch(/\.tpl-crema (ul|p|dl)[ ,{]/);
  });
  it("links every tile on the home page to its category on the menu page", async () => {
    const html = await render("en", { page: "home" });
    expect(html).toMatch(/href="[^"]*\/menu#cat-[^"]+"/);
  });
  it("gives a menu with several categories the sticky tab bar, one tab per category, the first one current", async () => {
    const html = await render("en");
    const tabs = html.match(/class="cr-tab"/g)?.length ?? 0;
    expect(tabs).toBeGreaterThan(1);
    expect(html.match(/<section[^>]*id="cat-/g)?.length).toBe(tabs);
    expect(html.match(/aria-current="true"/g)?.length).toBe(1);
  });
  it("drops the tab bar for a single category", async () => {
    const mutate = (s: SiteState) => {
      const only = s.categories[0].id;
      s.categories = s.categories.filter((c) => c.id === only);
      s.items = s.items.filter((i) => i.category_id === only);
    };
    expect(await render("en", { mutate })).not.toContain('class="cr-tab"');
  });
  it("never ships Coffique's own name, logo or copy", async () => {
    const all = (await render("bg", { page: "home" })) + (await render("en", { page: "home" })) + (await render("en")) + CSS;
    expect(all).not.toMatch(/coffique|кофик/i);
  });
  it("computes the accent text and soft tint in TypeScript (no CSS relative colour) and keeps both readable for every accent", async () => {
    expect(CSS).not.toMatch(/oklch\(from/);
    expect(CSS).not.toMatch(/--cr-accent-soft:\s*color-mix/);
    for (const accent of [def.accentDefault, ...LOOK_ACCENT_PRESETS, ...EXTREME_ACCENTS]) {
      const html = await render("en", { page: "home", mutate: (s) => { s.venue.theme.accent = accent; } });
      const text = /--cr-accent-text:(#[0-9a-f]{6})/.exec(html)?.[1];
      const soft = /--cr-accent-soft:(#[0-9a-f]{6})/.exec(html)?.[1];
      expect(text, accent).toBeDefined();
      expect(soft, accent).toBeDefined();
      // The open dot, the band's dots and the focus ring on both papers; the "today" tag on its own soft tint.
      expect(contrastRatio(text!, "#faf5ed"), `${text} on --cr-bg`).toBeGreaterThanOrEqual(5.2);
      expect(contrastRatio(text!, "#f4ece0"), `${text} on --cr-bg-2`).toBeGreaterThanOrEqual(4.9);
      expect(contrastRatio(text!, soft!), `${text} on ${soft}`).toBeGreaterThanOrEqual(4.5);
    }
    const html = await render("en", { mutate: (s) => { s.venue.theme.accent = "#1e6e4b"; } });
    expect(html).toContain("--cr-accent-text:#1e6e4b"); // the default is inside the caps: unchanged
    expect(html).toContain("--cr-accent-soft:#e0e4d8");
    // The stylesheet's fallbacks are the same two values.
    expect(CSS).toMatch(/--cr-accent-text:\s*#1e6e4b/);
    expect(CSS).toMatch(/--cr-accent-soft:\s*#e0e4d8/);
  });
  it("keeps the default and every Look-step preset at known colours", () => {
    const expected: [string, Record<string, string>][] = [
      ["#1e6e4b", { "--cr-accent-text": "#1e6e4b", "--cr-accent-soft": "#e0e4d8" }],
      ["#2f6b4f", { "--cr-accent-text": "#2f6b4f", "--cr-accent-soft": "#e1e4d9" }],
      ["#8f5c10", { "--cr-accent-text": "#895705", "--cr-accent-soft": "#ede2d3" }],
      ["#a4442c", { "--cr-accent-text": "#a04129", "--cr-accent-soft": "#f1dfd5" }],
      ["#1d4ed8", { "--cr-accent-text": "#375aae", "--cr-accent-soft": "#dee2ed" }],
      ["#6b21a8", { "--cr-accent-text": "#633990", "--cr-accent-soft": "#e7dde7" }],
      ["#1d2a24", { "--cr-accent-text": "#1d2a24", "--cr-accent-soft": "#dcdad2" }],
    ];
    expect(expected.map(([a]) => a.toLowerCase())).toEqual(expect.arrayContaining([def.accentDefault.toLowerCase(), ...LOOK_ACCENT_PRESETS]));
    for (const [accent, vars] of expected) expect(accentVars(accent), accent).toEqual(vars);
  });
  it("keeps every promised contrast floor across the colour space (64 hues × 3 lightnesses × 3 chromas)", () => {
    const misses: string[] = [];
    for (const accent of [...sweepAccents(), ...EXTREME_ACCENTS]) {
      const v = accentVars(accent);
      const pairs: [string, number, number][] = [
        [`${v["--cr-accent-text"]} on --cr-bg`, contrastRatio(v["--cr-accent-text"], "#faf5ed"), 5.2],
        [`${v["--cr-accent-text"]} on --cr-bg-2`, contrastRatio(v["--cr-accent-text"], "#f4ece0"), 4.9],
        [`${v["--cr-accent-text"]} on ${v["--cr-accent-soft"]}`, contrastRatio(v["--cr-accent-text"], v["--cr-accent-soft"]), 4.5],
        [`ink on ${v["--cr-accent-soft"]}`, contrastRatio("#26160f", v["--cr-accent-soft"]), 12],
      ];
      for (const [what, ratio, floor] of pairs) if (!(ratio >= floor)) misses.push(`${accent}: ${what} ${ratio.toFixed(2)} < ${floor}`);
    }
    expect(misses).toEqual([]);
  });
  it("keeps the change flash reaching its final frame under reduced motion", () => {
    // `animation: none` would freeze .cr-flash at its base opacity (1) forever, because useLiveSite never clears `changed`.
    const reduced = CSS.slice(CSS.indexOf("@media (prefers-reduced-motion: reduce)"));
    expect(reduced).toMatch(/\.cr-flash\s*\{[^}]*animation:\s*cr-flash\s+1ms[^}]*both\s*!important/);
    expect(reduced.indexOf(".cr-flash")).toBeGreaterThan(reduced.indexOf("animation: none !important"));
  });
  it("hides nothing while waiting for a script: scroll reveals exist only where the browser has scroll-driven animations", () => {
    const supports = CSS.indexOf("@supports (animation-timeline: view())");
    expect(supports).toBeGreaterThan(-1);
    // Outside that block .cr-reveal has no rule that could leave content transparent.
    expect(CSS.slice(0, supports)).not.toMatch(/\.cr-reveal\s*\{[^}]*opacity:\s*0/);
  });
  it("keeps the status date-time on one line", async () => {
    const mutate = (s: SiteState) => { s.venue.hours = { ...s.venue.hours, fri: null }; };
    expect(await render("en", { mutate })).toMatch(/<span class="cr-nowrap">[^<]*2026[^<]*<\/span>/);
  });
  it("renders the draft note with the summary when a draft is given", async () => {
    const draft: DraftInfo = { id: "d1", status: "proposed", summary_bg: "Капучино 3,20 €", summary_en: "Cappuccino €3.20", preview_bg: "", preview_en: "", key: "k" };
    expect(await render("en", { draft })).toContain("Cappuccino €3.20");
    expect(await render("bg", { draft })).toContain("Капучино 3,20 €");
  });
});
