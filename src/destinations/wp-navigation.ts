// src/destinations/wp-navigation.ts
// The menu of a block theme: a `wp_navigation` post whose content is a list of link blocks. Read as the same items as a
// classic menu, and written back with every other block in it (search, logo, social icons) and every kept link's own
// settings left as they were.
import { htmlText } from "../domain/html-text";
import type { WpMenuItem, WpMenuItemInput } from "./wordpress-types";
import { blockMarkup, topLevelBlocks, type WpBlock } from "./wp-blocks";

export interface NavPage { id: number; title: string; url: string; parent: number }

const LINKS = new Set(["navigation-link", "navigation-submenu", "home-link", "page-list"]);

interface NavItem { title: string; url: string; parent_index: number | null; block: WpBlock | null; page: NavPage | null }

const str = (v: unknown): string => (typeof v === "string" ? v : "");
const text = (html: string): string => htmlText(html.replace(/&#8211;/g, "–").replace(/&#8217;/g, "’"));

/** null = the menu holds something we cannot rewrite safely. */
function read(content: string, pages: NavPage[], homeUrl: string): { items: NavItem[]; before: string; after: string } | null {
  const top = topLevelBlocks(content);
  if (!top) return null;
  const items: NavItem[] = [];
  const add = (b: WpBlock, parent: number | null): boolean => {
    if (b.name === "page-list") {
      // WordPress fills a page list by itself with the published pages.
      const level = (of: number, under: number | null): void => {
        for (const p of pages.filter((x) => x.parent === of)) {
          const at = items.push({ title: p.title, url: p.url, parent_index: under, block: null, page: p }) - 1;
          level(p.id, at);
        }
      };
      level(Number(b.attrs.parentPageID) || 0, parent);
      return true;
    }
    const home = b.name === "home-link";
    const at = items.push({ title: text(str(b.attrs.label)) || (home ? "Home" : ""), url: home ? homeUrl : str(b.attrs.url), parent_index: parent, block: b, page: null }) - 1;
    const inner = topLevelBlocks(b.inner);
    return inner !== null && inner.every((c) => LINKS.has(c.name) && add(c, at));
  };
  const links = top.filter((b) => LINKS.has(b.name));
  if (!links.every((b) => add(b, null))) return null;
  const others = top.filter((b) => !LINKS.has(b.name));
  const first = links[0]?.start ?? Infinity;
  return { items, before: others.filter((b) => b.start < first).map((b) => b.raw).join("\n"), after: others.filter((b) => b.start > first).map((b) => b.raw).join("\n") };
}

export function navigationItems(content: string, pages: NavPage[], homeUrl: string): WpMenuItem[] | null {
  const r = read(content, pages, homeUrl);
  return r && r.items.map((i, position) => ({
    id: Number(i.page?.id ?? i.block?.attrs.id) || 0, title: i.title, url: i.url, parent_index: i.parent_index, position,
    type: i.page || i.block?.attrs.kind === "post-type" ? "post_type" : "custom", object_id: Number(i.page?.id ?? i.block?.attrs.id) || null,
  }));
}

/** true = WordPress adds new pages to this menu by itself (until the links are written out one by one). */
export const hasPageList = (content: string): boolean => /<!--\s+wp:(core\/)?page-list[\s/]/.test(content);

const sameUrl = (a: string, b: string): boolean => a.replace(/\/+$/, "") === b.replace(/\/+$/, "");
const escapeLabel = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** The menu's content with its links replaced by `next`; null when the stored menu cannot be rewritten safely. */
export function writeNavigation(content: string, next: WpMenuItemInput[], pages: NavPage[], homeUrl: string): string | null {
  const now = read(content, pages, homeUrl);
  if (!now) return null;
  const free = new Set(now.items);
  const take = (test: (o: NavItem) => boolean): NavItem | undefined => {
    for (const o of free) {
      if (test(o)) {
        free.delete(o);
        return o;
      }
    }
    return undefined;
  };
  // Exact matches first, so a renamed link never takes the settings of one that stays.
  const old = new Map<number, NavItem>();
  for (const test of [(n: WpMenuItemInput) => (o: NavItem) => sameUrl(o.url, n.url) && o.title === n.title, (n: WpMenuItemInput) => (o: NavItem) => sameUrl(o.url, n.url), (n: WpMenuItemInput) => (o: NavItem) => o.title === n.title]) {
    next.forEach((n, i) => {
      if (old.has(i)) return;
      const o = take(test(n));
      if (o) old.set(i, o);
    });
  }
  const render = (i: number): string => {
    const n = next[i];
    const o = old.get(i);
    const children = next.flatMap((c, j) => (c.parent_index === i && j > i ? [render(j)] : []));
    if (o?.block?.name === "home-link" && sameUrl(o.url, n.url) && children.length === 0) return blockMarkup("home-link", o.title === n.title ? o.block.attrs : { ...o.block.attrs, label: escapeLabel(n.title) });
    let attrs: Record<string, unknown> = o?.block && o.block.name !== "home-link" ? { ...o.block.attrs } : {};
    const page = o?.page ?? pages.find((p) => sameUrl(p.url, n.url));
    if (!o || !sameUrl(o.url, n.url) || (!o.block && page)) {
      // A new address: the old link's page id and type no longer describe it.
      for (const k of ["id", "type", "kind"]) delete attrs[k];
      attrs = { ...attrs, ...(page ? { type: "page", id: page.id, kind: "post-type" } : { kind: "custom" }), url: n.url };
    } else if (o.block?.name === "home-link") attrs = { kind: "custom", url: n.url };
    if (!o?.block || o.title !== n.title || !attrs.label) attrs.label = escapeLabel(n.title);
    return blockMarkup(children.length ? "navigation-submenu" : "navigation-link", attrs, children.join("\n"));
  };
  const links = next.flatMap((n, i) => (n.parent_index === null || n.parent_index === undefined ? [render(i)] : []));
  return [now.before, ...links, now.after].filter(Boolean).join("\n");
}
