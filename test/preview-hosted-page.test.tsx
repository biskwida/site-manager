// test/preview-hosted-page.test.tsx — the hosted /<slug> and /<slug>/menu of a preview site: the "Preview" bar on both, noindex, and a
// short notice instead of the site once the preview has run out. A normal site shows none of it.
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/src/server/session", () => ({ getSessionUser: async () => null }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { redirectTo: to });
  },
  notFound: () => {
    throw Object.assign(new Error("NEXT_NOT_FOUND"), { notFound: true });
  },
}));
vi.mock("next/server", () => ({ after: vi.fn() }));
let store: InMemoryStore;
let billingEnabled = false;
vi.mock("@/src/server/deps", () => ({
  getServerDeps: async () => ({ store, config: { publicBaseUrl: "https://x.app", billingEnabled } }),
}));

import MenuPage, { generateMetadata as menuMetadata } from "@/app/[slug]/menu/page";
import HomePage, { generateMetadata } from "@/app/[slug]/page";
import { seedDemo } from "@/src/seed/demo";
import { InMemoryStore } from "@/src/store/memory";

const DAY = 86_400_000;
const props = (slug = "agala") => ({ params: Promise.resolve({ slug }), searchParams: Promise.resolve({}) }) as never;
const html = async (page: (p: never) => Promise<unknown>) => renderToStaticMarkup((await page(props())) as React.ReactElement);
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();

let venueId = "";
beforeEach(async () => {
  store = new InMemoryStore();
  venueId = (await seedDemo(store)).venue.id;
  billingEnabled = false;
});

describe("the hosted page of a preview site", () => {
  it("shows the site with the Preview bar on the home page and the menu page, and asks search engines to stay away", async () => {
    await store.updateVenue(venueId, { preview_since: ago(4.5) });
    for (const page of [HomePage, MenuPage]) {
      const out = await html(page);
      expect(out).toContain("Кафене „Ъгъла“"); // the site itself is there
      expect(out).toContain(">Преглед</span>");
      expect(out).toContain("Този сайт още не е пуснат. Остават 10 дни.");
      expect(out).not.toContain("/billing/");
    }
    expect(await generateMetadata(props())).toMatchObject({ title: "Кафене „Ъгъла“", robots: { index: false, follow: false } });
    expect(await menuMetadata(props())).toMatchObject({ robots: { index: false, follow: false } });
  });

  it("links the plan page from the bar when billing is on", async () => {
    billingEnabled = true;
    await store.updateVenue(venueId, { preview_since: ago(1) });
    expect(await html(HomePage)).toContain('<a href="/billing/agala"');
  });

  it("shows only the notice once the preview is over: no menu, no texts, still noindex", async () => {
    await store.updateVenue(venueId, { preview_since: ago(14.01) });
    for (const page of [HomePage, MenuPage]) {
      const out = await html(page);
      expect(out).toContain("Този преглед приключи");
      expect(out).toContain("Сайтът на Кафене „Ъгъла“ е запазен.");
      expect(out).not.toContain("нищо не е изтрито"); // an unpaid preview is deleted 90 days after it ends (src/billing/preview-delete.ts)
      expect(out).not.toContain("Капучино");
      expect(out).not.toContain("Този сайт още не е пуснат");
    }
    expect(await generateMetadata(props())).toMatchObject({ robots: { index: false, follow: false } });
  });

  it("a normal site has no bar and no robots rule; it comes back in full when a preview goes live", async () => {
    const plain = await html(HomePage);
    expect(plain).not.toContain("Преглед");
    expect(await generateMetadata(props())).not.toHaveProperty("robots");
    await store.updateVenue(venueId, { preview_since: ago(45) });
    expect(await html(HomePage)).toContain("Този преглед приключи");
    await store.endPreview(venueId);
    const back = await html(HomePage);
    expect(back).toContain("Кафене „Ъгъла“");
    expect(back).not.toContain("Преглед");
    expect(await html(MenuPage)).toContain("Капучино");
  });
});
