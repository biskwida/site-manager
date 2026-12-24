// src/agent/site-connect-tools.ts
// "Send me your link": the owner tells Claudia the address of a website they already have; connect_website looks at it
// once and returns the single easiest way in for that platform, ready for Claudia to send:
//   WordPress (Application Passwords on) → a link to the site's own "Allow Claudia?" page; one tap and it is connected.
//     The tool sends that link to the chat itself (as connect_shopify does): it is long and signed, and the model once wrote
//     "{approve_link}" instead of it.
//   WordPress with that page turned off → the plugin (zip + /connect code).
//   Wix, Squarespace, Webflow, Shopify, Tilda, any other site → the one-line embed (public/embed.js) and where to paste it.
// Nothing changes on the owner's site here; the WordPress connection is stored only after the owner approves on WordPress.
import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { copy } from "../bot/copy";
import { baseLang } from "../domain/format";
import type { InspectResult, SitePlatform } from "../destinations/site-inspect";
import type { WpApproveState } from "../destinations/wp-approve";
import type { AgentDeps, ToolKit } from "./tools";

export interface WebsiteConnector {
  inspect(url: string): Promise<InspectResult>;
  /** The signed link to WordPress's approve page; null when connecting is not enabled (no DESTINATION_SECRET_KEY). */
  approveLink(state: Omit<WpApproveState, "e">, authorizeUrl: string): string | null;
}

/** Where to paste the embed snippet, per platform (English; Claudia tells it in the owner's language). */
export const EMBED_STEPS: Record<Exclude<SitePlatform, "wordpress" | "claudia">, string> = {
  wix: "In the Wix editor: Add (+) → Embed Code → Embed HTML → Code, paste the snippet, Update, drag the box where the menu should be and make it tall enough, then Publish. One box per block (menu, hours…).",
  squarespace: "In Squarespace: edit the page → Add Block → Code, paste the snippet (turn off 'Display Source'), Save, Publish. JavaScript in code blocks needs a Core plan or higher.",
  webflow: "In Webflow Designer: Add (+) → Components → Code Embed, paste the snippet, Save & Close, Publish. Needs a paid Site plan.",
  shopify: "In Shopify: Online Store → Themes → Customize → Add section → Custom Liquid, paste the snippet, Save.",
  tilda: "In Tilda: add block 'Other' → T123 (HTML code), paste the snippet, Publish.",
  framer: "In Framer: Insert → Utility → Embed → HTML, paste the snippet, Publish.",
  godaddy: "In GoDaddy Website Builder: Add Section → HTML, paste the snippet in 'Custom Code', Publish.",
  jimdo: "In Jimdo: Add Element → Widget/HTML, paste the snippet, Save.",
  weebly: "In Weebly/Square Online: drag an 'Embed Code' element onto the page, Edit Custom HTML, paste the snippet, Publish.",
  lovable: "In Lovable: tell it 'Add this HTML exactly where the menu should be' and paste the snippet, then Publish.",
  other: "Whoever edits the site pastes the snippet into the page's HTML where the block should appear (any 'HTML', 'Code' or 'Embed' box works).",
};

const BLOCKS = ["menu", "specials", "hours", "announcements", "photos"] as const;

export function embedSnippet(baseUrl: string, slug: string, block: (typeof BLOCKS)[number] = "menu"): string {
  return `<div data-claudia="${block}"></div>\n<script src="${baseUrl.replace(/\/+$/, "")}/embed.js" data-venue="${slug}" async></script>`;
}

export function siteConnectTools(d: AgentDeps, k: ToolKit) {
  const w = d.websites;
  if (!w) return [];

  const connectWebsite = betaZodTool({
    name: "connect_website",
    description: "The owner gave the address of a website they already have (not the Claudia site) and wants Claudia to work with it. Looks at the site once and finds the one easiest way to connect it: for WordPress the tool sends the approve link to the chat itself; for other sites it returns the embed snippet with where to paste it. Never write an approve link yourself. Owner only.",
    inputSchema: z.object({ url: z.string().min(3).max(300).describe("The site address as the owner wrote it") }),
    run: (input) =>
      k.attempt(async () => {
        if (d.member.role !== "owner") throw new Error("Only the owner can connect a website; tell them to send this.");
        const r = await w.inspect(input.url);
        if (!r.ok) return { ok: false, tell_owner: k.lang === "bg" ? r.reason.bg : r.reason.en };
        const s = await k.site();
        const slug = s.venue.slug;
        if (r.platform === "claudia") return { ok: true, platform: "claudia", url: r.url, next: "This site already shows Claudia's live menu. Nothing to connect; say so in one line." };
        if (r.platform === "wordpress") {
          const authorize = r.wordpress?.authorizeUrl ?? null;
          const link = authorize && r.wordpress?.apiRoot ? w.approveLink({ v: d.venueId, c: d.chatRef, s: r.url, r: r.wordpress.apiRoot }, authorize) : null;
          if (link) {
            await d.messenger.send(d.chatRef, copy(baseLang(d.member.lang)).connectWordPress(r.url, link));
            return {
              ok: true, platform: "wordpress", url: r.url, sent: "approve_link", expires_in_minutes: 60,
              next: "The approve link and the steps are in the owner's chat now (the message above yours). Write no link yourself and do not repeat the steps. Say in one short line that you will write here when the site is connected. Then offer in one line that their menu, prices and hours can also show live on that site with one copy-paste; send the embed_snippet exactly as given only when they want it.",
              embed_snippet: embedSnippet(d.baseUrl, slug),
            };
          }
          return {
            ok: true, platform: "wordpress", url: r.url, approve_available: false,
            next: "This WordPress site has its one-tap approve turned off (old WordPress, or a security plugin). Tell the owner the plugin way in short steps: download the plugin from plugin_zip, WordPress → Plugins → Add New → Upload → Activate, Settings → Claudia → 'Generate code', then send the line it shows here (/connect …). Offer to walk them through it.",
            plugin_zip: `${d.baseUrl.replace(/\/+$/, "")}/wp/site-manager.zip`,
          };
        }
        return {
          ok: true, platform: r.platform, url: r.url,
          embed_snippet: embedSnippet(d.baseUrl, slug),
          other_blocks: BLOCKS.filter((b) => b !== "menu").map((b) => ({ block: b, snippet_div: `<div data-claudia="${b}"></div>` })),
          where_to_paste: EMBED_STEPS[r.platform],
          next: "Tell the owner in 2–3 short lines: this site cannot be edited by Claudia directly, but one copy-paste puts the live menu on it and it then updates by itself whenever they change something here. Send the embed_snippet exactly as given, on its own, then where_to_paste in the owner's language. Mention hours, specials, announcements and photos work the same way (swap the word in data-claudia) only if they ask. Offer that whoever made the site can paste it.",
        };
      }),
  });

  return [connectWebsite];
}
