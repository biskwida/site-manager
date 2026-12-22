// test/preview-page.test.tsx — what a preview site looks like (static render, both languages): the bar on the hosted page, the notice
// once the preview is over, and the dashboard's "Your site" card and change counter.
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { LogList } from "@/app/admin/[slug]/components/LogList";
import { SiteCard } from "@/app/admin/[slug]/components/SiteCard";
import { PREVIEW_BAR_SPACE, PreviewBar, PreviewOver } from "@/app/[slug]/components/PreviewBar";
import type { Lang } from "@/src/domain/types";
import { LangProvider } from "@/src/i18n";
import type { AdminOverview } from "@/src/server/admin";

const Provider = LangProvider as (props: { defaultLang: Lang; children?: ReactNode }) => ReactNode;
const wrap = (lang: Lang, el: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(Provider, { defaultLang: lang }, el));

describe("PreviewBar", () => {
  it("says in the venue's language that the site is not live yet and how long the preview stays", () => {
    const bg = wrap("bg", createElement(PreviewBar, { daysLeft: 25 }));
    expect(bg).toContain(">Преглед</span>");
    expect(bg).toContain("Този сайт още не е пуснат. Остават 25 дни.");
    expect(bg).toContain('role="note"');
    expect(bg).toContain("position:fixed");
    expect(bg).toContain(`height:${PREVIEW_BAR_SPACE}px`); // the spacer that keeps the page's end clear of the bar
    expect(bg).not.toContain("<a ");
    const en = wrap("en", createElement(PreviewBar, { daysLeft: 1 }));
    expect(en).toContain(">Preview</span>");
    expect(en).toContain("This site is not live yet. 1 day left.");
  });

  it("links the plan page only when there is one (billing on)", () => {
    const html = wrap("en", createElement(PreviewBar, { daysLeft: 12, goLiveHref: "/billing/my-cafe" }));
    expect(html).toContain("12 days left.");
    expect(html).toContain('<a href="/billing/my-cafe"');
    expect(html).toContain(">Put it live</a>");
    expect(wrap("bg", createElement(PreviewBar, { daysLeft: 12, goLiveHref: null }))).not.toContain("<a ");
  });
});

describe("PreviewOver", () => {
  it("replaces the site with a short notice that the site is saved, without promising that nothing is ever deleted", () => {
    const bg = wrap("bg", createElement(PreviewOver, { name: "Кафене Ъгъла" }));
    expect(bg).toContain("<h1");
    expect(bg).toContain("Този преглед приключи");
    expect(bg).toContain("Сайтът на Кафене Ъгъла е запазен. Собственикът може да го пусне от чата с Claudia.");
    const en = wrap("en", createElement(PreviewOver, { name: "Corner Café" }));
    expect(en).toContain("This preview has ended");
    expect(en).toContain("The site of Corner Café is saved. Its owner can put it live from the chat with Claudia.");
  });
});

describe("the dashboard of a preview site", () => {
  const base: AdminOverview = {
    venue: { id: "v1", slug: "my-cafe", name: "My Café", tz: "Europe/Sofia", default_lang: "bg" },
    now: "2026-12-21T09:00:00.000Z", public_url: "https://site.example/my-cafe", template: "crema", status: "live", hosted: false, deploy: null, site_url: "https://site.example/my-cafe",
    custom_domain: null, domain_verified: null, pending: [], scheduled: [], log: [], sold_out: [], connected_apps: [],
  };
  const post = async () => ({ ok: true, data: null });
  const card = (lang: Lang, over: Partial<AdminOverview>) => wrap(lang, createElement(SiteCard, { overview: { ...base, ...over }, post }));
  const preview = { days_left: 25, ends_at: "2027-01-15T09:00:00.000Z", over: false };

  it("Your site: a Preview chip with the days left, what a preview is, and to write /live while billing is off", () => {
    const en = card("en", { preview });
    expect(en).toContain("Preview · 25 days left");
    expect(en).toContain("This site is a preview: it carries a “Preview” bar and Google does not show it yet. To put it live, write /live to Claudia in the chat.");
    expect(en).not.toContain("/billing/");
    const bg = card("bg", { preview: { ...preview, days_left: 1 } });
    expect(bg).toContain("Преглед · остава 1 ден");
    expect(bg).toContain("За да стане истински, напишете /live на Claudia в чата.");
  });

  it("Your site: with billing on the line links the plan page; once over it says the page is hidden", () => {
    const billing = { plan: null, status: null, trial_days_left: null, trial_ends_at: null, subscribed: false, has_customer: false, can_build_website: false, can_buy_website: false, website_note: null, trial_changes: null, locked: [] } as unknown as AdminOverview["billing"];
    const en = card("en", { preview: { ...preview, days_left: 0, over: true }, billing });
    expect(en).toContain("Preview ended");
    expect(en).toContain("The preview has ended, so the page is hidden for now. Everything is kept for 90 days.");
    expect(en).toContain('<a href="/billing/my-cafe"');
    expect(en).toContain("Choose a plan to put it live");
  });

  it("Your site: a normal site shows none of it", () => {
    for (const html of [card("en", {}), card("en", { preview: null })]) {
      expect(html).not.toContain("Preview");
      expect(html).not.toContain("/live");
    }
  });

  it("the change log counts the preview's changes and says what happens at the limit", () => {
    const list = (lang: Lang, usage: { used: number; limit: number | null; preview?: boolean }) => wrap(lang, createElement(LogList, { sets: [], tz: "Europe/Sofia", decide: async () => true, usage }));
    expect(list("en", { used: 6, limit: 20, preview: true })).toContain("Changes in your preview: 6 / 20");
    const full = list("bg", { used: 20, limit: 20, preview: true });
    expect(full).toContain("Промени в прегледа: 20 / 20");
    expect(full).toContain("Новите промени чакат сайтът да стане истински. Отмяната работи.");
    expect(list("en", { used: 6, limit: 60 })).toContain("Changes this month: 6 / 60");
  });
});
