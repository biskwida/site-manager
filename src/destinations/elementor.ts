// src/destinations/elementor.ts
// Texts inside Elementor's page data (the JSON in the `_elementor_data` post meta), for the connection without our
// plugin. Unlike the plugin's PHP it also reaches texts nested in a widget's settings: lists, tabs, accordions and
// Elementor 4's { $$type, value } settings.
import { htmlText } from "../domain/html-text";

const NOT_TEXT_KEY = /^(_|\$\$)|(^|_)(css|classes|id|url|size|unit|library)$/i;

/** A setting the visitor reads, not a layout value like "center" or "yes": it has a space or a non-Latin letter, or the page shows it. */
function isText(key: string, value: string, visible: string): boolean {
  if (NOT_TEXT_KEY.test(key)) return false;
  const text = htmlText(value);
  if (!text || /^(https?:|#|\/)\S*$/i.test(text)) return false;
  return /\s|[^\u0000-\u007f]/.test(text) || visible.includes(text);
}

function mapTexts(node: unknown, key: string, inSettings: boolean, visible: string, fn: (text: string) => string): unknown {
  if (typeof node === "string") return inSettings && isText(key, node, visible) ? fn(node) : node;
  // A list's entries keep the list's own key: ["a", "b"] under "_css_classes" is no text either.
  if (Array.isArray(node)) return node.map((n) => mapTexts(n, key, inSettings, visible, fn));
  if (node && typeof node === "object") return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, mapTexts(v, k, inSettings || k === "settings", visible, fn)]));
  return node;
}

/** The parsed page data, or null when it is missing or not Elementor's list of elements. */
export function parseElementor(data: unknown): unknown[] | null {
  if (typeof data !== "string" || !data) return null;
  try {
    const tree: unknown = JSON.parse(data);
    return Array.isArray(tree) ? tree : null;
  } catch {
    return null;
  }
}

/** The page's texts in document order. `visible` is the page's rendered text. */
export function elementorTexts(tree: unknown[], visible: string): string[] {
  const out: string[] = [];
  mapTexts(tree, "", false, visible, (t) => {
    out.push(t);
    return t;
  });
  return out;
}

/** Replaces `find` in the page's texts; `count` is how often it occurred. */
export function replaceInElementor(tree: unknown[], visible: string, find: string, replace: string): { tree: unknown[]; count: number } {
  let count = 0;
  const next = mapTexts(tree, "", false, visible, (t) => {
    const parts = t.split(find);
    count += parts.length - 1;
    return parts.join(replace);
  }) as unknown[];
  return { tree: next, count };
}
