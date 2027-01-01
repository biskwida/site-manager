// src/domain/wp-post-content.ts
// A news post's text as the owner reads it in the chat (plain text) → WordPress block HTML. Pure. Everything is escaped, so a
// text can never carry markup or scripts to the site; the classic editor shows the same HTML.

const esc = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const URL_RE = /https?:\/\/[^\s<>"]+/g;

/** Escaped text with its web addresses clickable. */
function inline(s: string): string {
  let out = "";
  let last = 0;
  for (const m of s.matchAll(URL_RE)) {
    const url = m[0].replace(/[.,;:!?)\]}“”»]+$/, "");
    out += `${esc(s.slice(last, m.index))}<a href="${esc(url)}">${esc(url)}</a>`;
    last = m.index + url.length;
  }
  return out + esc(s.slice(last));
}

export interface PostPhoto { media_id: string; alt: string }

/** Blank line = new paragraph, "## " = subheading, lines starting with "- " = a list. Photos follow the text, in order. */
export function postBlocks(text: string, photos: PostPhoto[] = []): string {
  const blocks: string[] = [];
  let para: string[] = [];
  let list: string[] = [];
  const flush = () => {
    if (para.length) blocks.push(`<!-- wp:paragraph -->\n<p>${para.map(inline).join("<br>")}</p>\n<!-- /wp:paragraph -->`);
    if (list.length) blocks.push(`<!-- wp:list -->\n<ul class="wp-block-list">${list.map((l) => `<!-- wp:list-item -->\n<li>${inline(l)}</li>\n<!-- /wp:list-item -->`).join("\n")}</ul>\n<!-- /wp:list -->`);
    para = [];
    list = [];
  };
  for (const line of text.replace(/\r\n?/g, "\n").split("\n").map((l) => l.trim())) {
    const heading = line.match(/^#{1,4}\s+(.+)$/);
    const item = line.match(/^[-•*]\s+(.+)$/);
    if (!line) flush();
    else if (heading) {
      flush();
      blocks.push(`<!-- wp:heading -->\n<h2 class="wp-block-heading">${inline(heading[1])}</h2>\n<!-- /wp:heading -->`);
    } else if (item) {
      if (para.length) flush();
      list.push(item[1]);
    } else {
      if (list.length) flush();
      para.push(line);
    }
  }
  flush();
  for (const p of photos) blocks.push(`<!-- wp:image {"id":{{sm_media_id:${p.media_id}}},"sizeSlug":"full"} -->\n<figure class="wp-block-image size-full"><img src="{{sm_media_url:${p.media_id}}}" alt="${esc(p.alt)}" class="wp-image-{{sm_media_id:${p.media_id}}}"/></figure>\n<!-- /wp:image -->`);
  return blocks.join("\n\n");
}
