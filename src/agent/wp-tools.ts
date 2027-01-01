// src/agent/wp-tools.ts
// Agent tools for a connected WordPress site. Every write becomes a change set with wp_* rows; the push to
// WordPress happens only after the owner approves (src/destinations/store-hook.ts).
import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { WordPressApiError } from "../destinations/wordpress-client";
import type { WpMenuItemInput, WpOptionKey, WpPageChangeRow, WpPageFields, WpProductPatch } from "../destinations/wordpress-types";
import { clip } from "../domain/wp-preview";
import type { Change, Row } from "../domain/types";
import { topLevelBlocks } from "../destinations/wp-blocks";
import { embedSnippet } from "./site-connect-tools";
import { deliverProposal, proposalText, type AgentDeps, type ToolKit } from "./tools";
import { WpAddLiveBlockSchema, WpEditMenuSchema, WpEditPageSchema, WpEditProductSchema, WpPhotoSchema, WpReadPageSchema, WpSetOptionSchema, WpUploadPhotoSchema } from "./wp-tool-schemas";

const PLACEHOLDER = /\{\{sm_media_(?:url|id):([^}]+)\}\}/g;
const TEXT_LIMIT = 6000;
const CONTENT_LIMIT = 12000;

/** Turns a plugin error into an instruction the model can act on. */
export function wpErrorMessage(e: WordPressApiError, baseUrl = ""): string {
  switch (e.code) {
    case "sm_replace_failed":
      return `"${String(e.data.find)}" occurs ${String(e.data.count)} times on the page; choose a longer unique anchor copied verbatim from wp_read_page (texts when the page has them, otherwise content).`;
    case "sm_replace_breaks":
      return `Replacing "${String(e.data.find)}" would break the page's layout: change only the words, and use no straight double quotes or square brackets in the new text.`;
    case "sm_builder_unsupported":
      if (e.data.needs_plugin === true) return `This page is built with Elementor and this site does not let the one-tap connection read its texts. Do not try again. Tell the owner that Claudia can edit it once her free plugin is on the site: download ${baseUrl.replace(/\/+$/, "")}/wp/site-manager.zip, upload it in WordPress (Plugins → Add New → Upload), then follow its settings page.`;
      if (e.data.builder === "elementor") return "This page is built with Elementor; send replacements instead of full content.";
      return e.data.builder === "divi" || e.data.builder === "wpbakery" ? "This page is built with a page builder; send replacements instead of full content." : `This page is built with an unsupported editor (${String(e.data.builder)}); it cannot be edited here. Offer the hosted Claudia page instead.`;
    case "sm_unreachable":
      return "The WordPress site did not answer; tell the owner the site seems down and try again later.";
    case "sm_unauthorized":
      return "The WordPress connection is no longer valid; ask the owner to send their site address again (connect_website) to reconnect.";
    default:
      return e.message;
  }
}

export function wpTools(d: AgentDeps, k: ToolKit) {
  const wp = d.wordpress;
  if (!wp) return [];
  const requireOwner = () => {
    if (d.member.role !== "owner") throw new Error("WordPress changes are only the owner's decision; tell the owner to send this.");
  };
  const api = async <T>(fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (e) {
      throw e instanceof WordPressApiError ? new Error(wpErrorMessage(e, d.baseUrl)) : e;
    }
  };

  /** wp_media rows for photos the owner sent; verifies each id belongs to this venue. */
  const photoRows = async (photos: z.infer<typeof WpPhotoSchema>[], page: { id: number; title: string; featured_media: number | null } | null, startPosition: number): Promise<{ rows: Change[]; placeholders: Record<string, string> }> => {
    const rows: Change[] = [];
    const placeholders: Record<string, string> = {};
    for (const [i, p] of photos.entries()) {
      const m = await d.store.getMedia(p.media_id);
      if (!m || m.venue_id !== d.venueId) throw new Error(`media_id "${p.media_id}" not found for this venue; use an id from a photo you received.`);
      rows.push({
        position: startPosition + i, op: "wp_upload_photo", entity: "wp_media", entity_id: m.id, before: null,
        after: { source_url: m.public_url, title: p.alt_bg || p.alt_en, alt_bg: p.alt_bg, alt_en: p.alt_en, page_id: page?.id ?? null, page_title: page?.title ?? "", as_featured: p.as_featured === true, previous_featured: p.as_featured === true ? page?.featured_media ?? null : null },
      });
      placeholders[`{{sm_media_url:${m.id}}}`] = m.public_url;
    }
    return { rows, placeholders };
  };

  const propose = async (summary_bg: string, summary_en: string, changes: Change[], extra: Record<string, unknown> = {}) => {
    await k.ensureEntitled("site");
    await k.ensureWithinLimit();
    await k.ensureNoPending();
    const s = await k.site();
    const p = k.previews(s, changes);
    const cs = await d.store.createChangeSet({ venue_id: d.venueId, chat_ref: d.chatRef, summary_bg, summary_en, ...p, source: d.source ?? "text", status: "proposed", changes });
    await deliverProposal(d, cs.id, proposalText(k.mine(p), k.lang, null, s.venue.tz), k.lang);
    return { change_set_id: cs.id, status: "proposed", preview: k.mine(p), ...extra, next: "The owner decides with the buttons. Reply with at most one short sentence, or nothing." };
  };

  const listSite = betaZodTool({
    name: "wp_list_site",
    description: "The owner's connected WordPress site: pages (id, title, url, editor/builder), navigation menus, site title and tagline, whether WooCommerce is active, and products. Call it before any WordPress edit.",
    inputSchema: z.object({}),
    run: () =>
      k.attempt(async () => {
        const s = await api(() => wp.site());
        // The whole list is replaced by wp_edit_menu, so the model has to see what is in it now.
        const menus = await Promise.all(s.menus.slice(0, 6).map(async (m) => {
          try {
            const full = await wp.menu(m.id);
            return { ...m, items: full.items.map((i) => ({ title: i.title, url: i.url, parent_index: i.parent_index })), ...(full.auto_pages ? { note: "WordPress adds every new page to this menu by itself; once the menu is edited here it no longer does. Say so when you propose an edit." } : {}) };
          } catch (e) {
            return { ...m, editable: false, note: e instanceof WordPressApiError ? e.message : "could not be read" };
          }
        }));
        return {
          site_name: s.name, site_url: s.home_url, wp_version: s.wp_version, theme: s.theme.name, locale: s.locale,
          pages: s.pages.map((p) => ({ id: p.id, title: p.title, url: p.url, status: p.status, builder: p.builder, is_front_page: p.is_front_page, featured_media: p.featured_media })),
          menus,
          ...(s.block_theme ? { menus_note: "Block theme. A menu with location \"default\" or \"header\" is the one at the top of the site; one with no locations may not be shown anywhere. If the owner's links are in none of these, they are written into the theme's header and are edited in WordPress (Appearance → Editor)." } : {}),
          options: s.options,
          woocommerce: s.woocommerce,
          products: s.products.slice(0, 50),
          shop_currency: s.woocommerce ? s.currency ?? "unknown: write shop prices without a currency" : undefined,
          // plugin_version is empty on the one-tap connection (core REST, no plugin on the site).
          claudia_plugin_installed: s.plugin_version !== "",
          note: `Edit page text with wp_edit_page (read it first with wp_read_page). Menu, prices, hours, specials and announcements are managed with propose_changes. ${s.plugin_version !== "" ? "The plugin shows them on this site by itself." : `This site has no Claudia plugin, so they do NOT appear on it by themselves: they show only on pages that hold the live block. Put it on a page with wp_add_live_block; only if that is not possible give the owner this snippet to paste (a Custom HTML block): ${embedSnippet(d.baseUrl, (await k.site()).venue.slug)}`}${s.menus.length === 0 ? " No navigation menu can be edited from here: this theme keeps its navigation in the WordPress site editor (Appearance → Editor → Navigation), or no menu exists yet. Say so plainly; do not say the site has no navigation." : ""}`,
        };
      }),
  });

  const readPage = betaZodTool({
    name: "wp_read_page",
    description: "One WordPress page: title, builder, the visible text, and the raw content (block HTML) to copy exact `find` anchors from for wp_edit_page.",
    inputSchema: WpReadPageSchema,
    run: (input) =>
      k.attempt(async () => {
        const p = await api(() => wp.page(input.page_id));
        return {
          id: p.id, title: p.title, url: p.url, builder: p.builder, editable: p.editable, featured_media: p.featured_media,
          text: p.text.length > TEXT_LIMIT ? `${p.text.slice(0, TEXT_LIMIT)}…` : p.text,
          content: p.content.length > CONTENT_LIMIT ? p.content.slice(0, CONTENT_LIMIT) : p.content,
          content_truncated: p.content.length > CONTENT_LIMIT,
          texts: p.builder === "elementor" || p.texts.length > 0 ? p.texts : undefined,
          photos: p.photos,
          hint: p.builder === "elementor" ? "Elementor page: edit with replacements only; copy each find verbatim from texts, long enough to occur once. Photos cannot be added to this page from here." : p.builder === "divi" || p.builder === "wpbakery" ? `Page builder page: edit with replacements only; copy each find verbatim from texts, long enough to occur once. No straight double quotes or square brackets in new text.${p.photos?.length ? " To swap a photo for one the owner sent, find is its address from photos and replace is {{sm_media_url:<media_id>}}. New photos and new sections cannot be added from here." : " Photos cannot be added to this page from here."}` : "Use replacements with a find text copied verbatim from content; use content only to rewrite the whole page.",
        };
      }),
  });

  const editPage = betaZodTool({
    name: "wp_edit_page",
    description: "Propose a WordPress page edit: a new title, exact text replacements (preferred) or full new content, optionally with photos the owner sent. preview_url is a link to see the result first, or null when the site has none; nothing is published until the owner taps ✅.",
    inputSchema: WpEditPageSchema,
    run: (input) =>
      k.attempt(async () => {
        requireOwner();
        // Refuse before the plugin stores a pending preview, so a refused proposal leaves nothing behind on the site.
        await k.ensureEntitled("site");
        await k.ensureWithinLimit();
        await k.ensureNoPending();
        const page = await api(() => wp.page(input.page_id));
        const { rows, placeholders } = await photoRows(input.photos ?? [], page, 0);
        const known = new Set((input.photos ?? []).map((p) => p.media_id));
        for (const text of [input.title ?? "", input.content ?? "", ...(input.replacements ?? []).map((r) => r.replace)]) {
          for (const m of text.matchAll(PLACEHOLDER)) if (!known.has(m[1])) throw new Error(`Placeholder for media_id "${m[1]}" is not in photos; add it there or remove the placeholder.`);
        }
        const preview = await api(() => wp.previewPage(input.page_id, { title: input.title, content: input.content, replacements: input.replacements, placeholders }));
        // The plugin resolved our placeholders to our storage URLs for the preview only; the stored `after` keeps the
        // tokens on every field, so the push substitutes the uploaded attachment after the wp_media rows ran.
        const unresolve = (s: string | null) => (s === null ? s : Object.entries(placeholders).reduce((acc, [token, url]) => acc.split(url).join(token), s));
        const afterFields: WpPageFields = { ...preview.after, title: unresolve(preview.after.title) as string, content: unresolve(preview.after.content) as string, elementor_data: unresolve(preview.after.elementor_data) };
        const pageUnchanged = JSON.stringify(preview.before) === JSON.stringify(afterFields);
        if (!pageUnchanged) {
          const before: WpPageChangeRow = { ...preview.before, page_title: page.title, page_url: page.url };
          const after: WpPageChangeRow = { ...afterFields, page_title: page.title, page_url: page.url, replacements: input.replacements ?? [], preview_url: preview.preview_url };
          rows.push({ position: rows.length, op: "wp_edit_page", entity: "wp_page", entity_id: String(page.id), before: before as unknown as Row, after: after as unknown as Row });
        }
        if (rows.length === 0) throw new Error("Nothing would change on the page; check the replacements or the title.");
        return propose(input.summary_bg, input.summary_en, rows, { preview_url: preview.preview_url, pending_key: preview.pending_key });
      }),
  });

  const addLiveBlock = betaZodTool({
    name: "wp_add_live_block",
    description: "Propose putting Claudia's live menu (with prices), today's specials, opening hours, announcements or photos on a page of the WordPress site. It then updates by itself whenever they change here. Use it when the owner wants their menu, prices or hours shown on their own site.",
    inputSchema: WpAddLiveBlockSchema,
    run: (input) =>
      k.attempt(async () => {
        requireOwner();
        await k.ensureEntitled("site");
        await k.ensureWithinLimit();
        await k.ensureNoPending();
        const s = await k.site();
        const [page, info] = await Promise.all([api(() => wp.page(input.page_id)), api(() => wp.site())]);
        const plugin = info.plugin_version !== "";
        const snippet = embedSnippet(d.baseUrl, s.venue.slug, input.block);
        const byHand = `Give the owner this snippet to paste on the page in an HTML or Code module, exactly as written: ${snippet}`;
        if (page.builder !== "gutenberg" && page.builder !== "classic") throw new Error(`This page is built with a page builder, so the live block cannot be added from here. ${byHand}`);
        if (page.content.includes(`data-claudia="${input.block}"`) || page.content.includes(`wp:site-manager/${input.block} `) || page.content.includes(`[site_manager_${input.block}`)) throw new Error("This page already has that live block; it updates by itself. Tell the owner.");
        if (!plugin && wp.canAddScripts && !(await api(() => wp.canAddScripts!()))) throw new Error(`The WordPress user who approved the connection is not an administrator, so WordPress will not keep the live block. Ask for an administrator to approve (connect_website again). ${byHand}`);
        const gutenberg = page.builder === "gutenberg";
        const markup = plugin ? (gutenberg ? `<!-- wp:site-manager/${input.block} /-->` : `[site_manager_${input.block}]`) : gutenberg ? `<!-- wp:html -->\n${snippet}\n<!-- /wp:html -->` : snippet;
        let at = input.place === "start" ? 0 : page.content.length;
        if (input.place === "after_text") {
          const text = input.after_text?.trim() ?? "";
          const holders = (gutenberg ? topLevelBlocks(page.content) ?? [] : []).filter((b) => text && b.raw.includes(text));
          if (holders.length !== 1) throw new Error(`after_text must be text copied from content that is in exactly one block of the page (found in ${holders.length}); choose another text, or place start or end.`);
          at = holders[0].end;
        }
        const content = [page.content.slice(0, at), markup, page.content.slice(at)].filter((x) => x.trim()).join("\n\n");
        const preview = await api(() => wp.previewPage(page.id, { content }));
        const shared = { page_title: page.title, page_url: page.url };
        const before: WpPageChangeRow = { ...preview.before, ...shared };
        const after: WpPageChangeRow = { ...preview.after, ...shared, replacements: [], preview_url: preview.preview_url, live_block: input.block };
        return propose(input.summary_bg, input.summary_en, [{ position: 0, op: "wp_edit_page", entity: "wp_page", entity_id: String(page.id), before: before as unknown as Row, after: after as unknown as Row }], {
          preview_url: preview.preview_url,
          ...(input.block === "menu" && s.items.length === 0 ? { warning: "The menu in Claudia is still empty, so the page would show an empty menu. Tell the owner and offer to fill it first." } : {}),
        });
      }),
  });

  const uploadPhoto = betaZodTool({
    name: "wp_upload_photo",
    description: "Propose uploading a photo the owner sent into the WordPress media library, optionally as a page's featured image. Uploaded only after ✅.",
    inputSchema: WpUploadPhotoSchema,
    run: (input) =>
      k.attempt(async () => {
        requireOwner();
        if (input.as_featured === true && !input.page_id) throw new Error("as_featured needs page_id (the page that gets the featured image).");
        const page = input.page_id ? await api(() => wp.page(input.page_id as number)) : null;
        const { rows } = await photoRows([{ media_id: input.media_id, alt_bg: input.alt_bg, alt_en: input.alt_en, as_featured: input.as_featured }], page, 0);
        return propose(input.summary_bg, input.summary_en, rows);
      }),
  });

  const setOption = betaZodTool({
    name: "wp_set_option",
    description: "Propose a change of the WordPress site title (blogname), tagline (blogdescription), logo (custom_logo, from a photo the owner sent) or site icon (site_icon).",
    inputSchema: WpSetOptionSchema,
    run: (input) =>
      k.attempt(async () => {
        requireOwner();
        const options = await api(() => wp.options());
        const key = input.key as WpOptionKey;
        const rows: Change[] = [];
        let value: string | number | null;
        if (key === "custom_logo" || key === "site_icon") {
          if (input.media_id) {
            const { rows: photos } = await photoRows([{ media_id: input.media_id, alt_bg: input.alt_bg || "Лого", alt_en: input.alt_en || "Logo" }], null, 0);
            rows.push(...photos);
            value = `{{sm_media_id:${input.media_id}}}`;
          } else if (input.value === null) value = null;
          else throw new Error(`${key} needs media_id (a photo the owner sent) or value null to remove it.`);
        } else {
          if (typeof input.value !== "string" || !input.value.trim()) throw new Error(`${key} needs a non-empty value.`);
          value = input.value.trim();
        }
        rows.push({ position: rows.length, op: "wp_set_option", entity: "wp_option", entity_id: key, before: { value: options[key] }, after: { value } });
        return propose(input.summary_bg, input.summary_en, rows);
      }),
  });

  const editMenu = betaZodTool({
    name: "wp_edit_menu",
    description: "Propose replacing a WordPress navigation menu with a complete new list of items (title, url, optional parent_index). Read the current one with wp_list_site first and keep every item the owner did not ask to change.",
    inputSchema: WpEditMenuSchema,
    run: (input) =>
      k.attempt(async () => {
        requireOwner();
        const menu = await api(() => wp.menu(input.menu_id));
        const items: WpMenuItemInput[] = input.items.map((i) => ({ title: i.title.trim(), url: i.url.trim(), parent_index: i.parent_index ?? null, type: "custom", object_id: null }));
        for (const i of items) if (i.parent_index !== null && (i.parent_index as number) >= items.length) throw new Error("parent_index must point at an item in the list.");
        // A block theme's menu also keeps its stored markup, so undo puts back exactly what was there.
        const row: Change = { position: 0, op: "wp_edit_menu", entity: "wp_menu", entity_id: String(menu.id), before: { name: menu.name, items: menu.items, ...(menu.content === undefined ? {} : { content: menu.content }) }, after: { name: menu.name, items, ...(menu.auto_pages ? { ends_auto_pages: true } : {}) } };
        return propose(input.summary_bg, input.summary_en, [row]);
      }),
  });

  const editProduct = betaZodTool({
    name: "wp_edit_product",
    description: "Propose a WooCommerce product change (name, prices, stock status, descriptions). Only when wp_list_site says woocommerce is true.",
    inputSchema: WpEditProductSchema,
    run: (input) =>
      k.attempt(async () => {
        requireOwner();
        const p = await api(() => wp.product(input.product_id));
        const patch = input.patch as WpProductPatch;
        const keys = (Object.keys(patch) as (keyof WpProductPatch)[]).filter((k2) => patch[k2] !== undefined && patch[k2] !== p[k2]);
        if (keys.length === 0) throw new Error("Nothing would change on the product.");
        const shown: Row = { product_name: p.name, ...(p.currency ? { currency: p.currency } : {}) };
        const before: Row = { ...shown };
        const after: Row = { ...shown };
        for (const k2 of keys) {
          before[k2] = p[k2];
          after[k2] = patch[k2] as string;
        }
        const row: Change = { position: 0, op: "wp_edit_product", entity: "wp_product", entity_id: String(p.id), before, after };
        return propose(input.summary_bg, input.summary_en, [row], { product: clip(p.name, 60), shop_currency: p.currency ? `${p.currency}: write this shop's prices in it, never in another currency` : "unknown: write shop prices without a currency" });
      }),
  });

  return [listSite, readPage, editPage, addLiveBlock, uploadPhoto, setOption, editMenu, editProduct];
}
