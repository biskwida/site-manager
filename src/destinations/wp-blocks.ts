// src/destinations/wp-blocks.ts
// The block markup WordPress stores in a page or a navigation menu (<!-- wp:name {json} --> … <!-- /wp:name -->), read
// and written the way WordPress core does it, so that what we do not touch stays byte for byte as it was.

export interface WpBlock {
  /** "navigation-link", "divi/text"; core blocks carry no "core/". */
  name: string;
  attrs: Record<string, unknown>;
  /** The markup between the opening and the closing comment; "" for a self-closing block. */
  inner: string;
  /** The whole block as stored. */
  raw: string;
  start: number;
  end: number;
}

const DELIMITER = /<!--\s+(\/)?wp:([a-z][a-z0-9_-]*(?:\/[a-z][a-z0-9_-]*)?)\s+(?:(\{[\s\S]*?\})\s+)?(\/)?-->/g;

/** The top-level blocks of `content`, in order; null when the markup does not pair up or a block's JSON is broken. */
export function topLevelBlocks(content: string): WpBlock[] | null {
  const out: WpBlock[] = [];
  const open: { name: string; attrs: Record<string, unknown>; start: number; innerStart: number }[] = [];
  for (const m of content.matchAll(DELIMITER)) {
    const [whole, closing, fullName, json, selfClosing] = m;
    const name = fullName.replace(/^core\//, "");
    const end = m.index + whole.length;
    if (closing) {
      const o = open.pop();
      if (!o || o.name !== name) return null;
      if (open.length === 0) out.push({ name, attrs: o.attrs, inner: content.slice(o.innerStart, m.index), raw: content.slice(o.start, end), start: o.start, end });
      continue;
    }
    let attrs: Record<string, unknown> = {};
    if (json) {
      try {
        attrs = JSON.parse(json) as Record<string, unknown>;
      } catch {
        return null;
      }
    }
    if (!selfClosing) open.push({ name, attrs, start: m.index, innerStart: end });
    else if (open.length === 0) out.push({ name, attrs, inner: "", raw: whole, start: m.index, end });
  }
  return open.length === 0 ? out : null;
}

/** Every block's attributes, nested blocks included; null when the markup is broken. */
export function allBlockAttrs(content: string): { name: string; attrs: Record<string, unknown> }[] | null {
  const top = topLevelBlocks(content);
  if (!top) return null;
  const out: { name: string; attrs: Record<string, unknown> }[] = [];
  for (const b of top) {
    out.push({ name: b.name, attrs: b.attrs });
    if (b.inner) {
      const nested = allBlockAttrs(b.inner);
      if (!nested) return null;
      out.push(...nested);
    }
  }
  return out;
}

/** JSON as WordPress writes it inside a block comment (serialize_block_attributes): nothing that could end the comment or the tag. */
export function blockJson(value: unknown): string {
  return JSON.stringify(value).replace(/\\\\/g, "\\u005c").replace(/\\"/g, "\\u0022").replace(/--/g, "\\u002d\\u002d").replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026");
}

export function blockMarkup(name: string, attrs: Record<string, unknown>, inner = ""): string {
  const a = Object.keys(attrs).length ? `${blockJson(attrs)} ` : "";
  return inner ? `<!-- wp:${name} ${a}-->${inner}<!-- /wp:${name} -->` : `<!-- wp:${name} ${a}/-->`;
}
