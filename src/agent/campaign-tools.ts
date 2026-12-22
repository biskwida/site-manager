// src/agent/campaign-tools.ts
// Campaigns in the chat (src/campaigns): what is coming up, a new one or a changed one, stopping one, the on/off switch, and the
// owner's answer to the report. The proposal is the same message the tick sends: one ✅ sets up the whole campaign.
import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { occasionByKey, OCCASIONS, upcomingOccasions } from "../campaigns/occasions";
import { canPost, checkCampaign, OfferSchema, POSTS_MAX, PostSchema, type CampaignContent } from "../campaigns/package";
import { sendCampaign } from "../campaigns/propose";
import { campaignParts } from "../campaigns/run";
import { settleCampaign, stopCampaign } from "../campaigns/settle";
import { SALES_BANDS, type Campaign } from "../campaigns/types";
import { tr } from "../domain/format";
import type { SocialPostRow } from "../domain/types";
import { localDate } from "../time";
import { aiCaption, isJpeg, isVideo, preparePictures } from "./social-tools";
import type { ToolDeps, ToolKit } from "./tools";

const AHEAD_DAYS = 90;
const LISTED = 10;

export const ProposeCampaignSchema = z.object({
  campaign_id: z.string().optional().describe("Only to change a campaign that is still waiting for ✅: its id"),
  occasion: z.string().optional().describe(`For a new campaign on a known date: ${OCCASIONS.map((o) => o.key).join(", ")}. Leave out for the owner's own idea (a birthday of the place, a new menu)`),
  title_bg: z.string().trim().min(1).max(60),
  title_en: z.string().trim().min(1).max(60),
  starts_on: z.string().describe("First day, YYYY-MM-DD (the offer and the banner appear on the site that morning)"),
  ends_on: z.string().describe("Last day, YYYY-MM-DD (they come down by themselves after it)"),
  offer: OfferSchema.nullable().describe("The offer, or null for a campaign without one"),
  banner: z.object({ bg: z.string().trim().min(1).max(160), en: z.string().trim().min(1).max(160) }).nullable().describe("One short sentence for the top of the site, or null"),
  posts: z.array(PostSchema.extend({ photo_media_id: z.string().nullable().default(null).describe("media_id of the owner's own photo for this post; null = a drawn picture with the headline") })).max(POSTS_MAX).describe("Facebook/Instagram posts on their dates; [] when neither is connected or the owner wants none"),
});
export const StopCampaignSchema = z.object({ campaign_id: z.string().min(1) });
export const SetCampaignsSchema = z.object({ on: z.boolean().describe('false for "без кампании", "не ми предлагай кампании", "no campaigns"; true to turn them back on') });
export const CampaignSalesSchema = z.object({
  campaign_id: z.string().min(1),
  sales: z.enum(SALES_BANDS).nullable().describe("How many of the offer were sold; null when the owner only leaves a remark"),
  note: z.string().trim().max(300).nullable().default(null).describe("What the owner said worked or did not, in their words; null when nothing"),
});

const brief = (c: Campaign) => ({
  campaign_id: c.id, occasion: c.occasion, year: c.year, status: c.status, title_bg: c.title_bg, title_en: c.title_en, starts_on: c.starts_on, ends_on: c.ends_on,
  offer: c.plan?.offer ? { name_bg: c.plan.offer.name_bg, price_eur: c.plan.offer.price_eur } : null,
  posts: (c.plan?.posts ?? []).map((p) => ({ date: p.date, time: p.time, change_set_id: p.set_id })),
  result: c.result,
});

export function campaignTools(d: ToolDeps, k: ToolKit) {
  const ownerOnly = () => {
    if (d.member.role !== "owner") throw new Error("Campaigns are only the owner's decision; tell the owner to send this.");
  };
  const find = async (id: string): Promise<Campaign> => {
    const c = await d.store.getCampaign(id);
    if (!c || c.venue_id !== d.venueId) throw new Error(`campaign_id "${id}" not found; use an id from list_campaigns.`);
    return c;
  };
  const deps = () => ({ store: d.store, messenger: null, now: d.now() });

  const list = betaZodTool({
    name: "list_campaigns",
    description: "The venue's campaigns (with status, dates, offer, posts and how they went) and the dates worth a campaign in the next three months.",
    inputSchema: z.object({}),
    run: () =>
      k.attempt(async () => {
        const { venue } = await k.site();
        const all = await d.store.listCampaigns({ venueId: d.venueId, limit: 50 });
        return {
          proposals: venue.campaigns ? "on" : "off",
          campaigns: all.filter((c) => c.status !== "drafting" && c.status !== "failed").slice(0, LISTED).map(brief),
          coming_up: upcomingOccasions(venue, localDate(d.now(), venue.tz), AHEAD_DAYS).map((o) => ({ occasion: o.occasion.key, bg: o.occasion.bg, en: o.occasion.en, starts_on: o.starts_on, ends_on: o.ends_on })),
        };
      }),
  });

  /** The campaign row to write on: the waiting one that is being changed, a closed one of the same date, or a new one. */
  const rowFor = async (input: z.infer<typeof ProposeCampaignSchema>): Promise<Campaign> => {
    const fields = { title_bg: input.title_bg, title_en: input.title_en, starts_on: input.starts_on, ends_on: input.ends_on };
    if (input.campaign_id) {
      const c = await find(input.campaign_id);
      if (c.status !== "proposed") throw new Error(`This campaign is "${c.status}", so it cannot be changed. ${c.status === "approved" ? "Stop it with stop_campaign first, then propose the new version without campaign_id." : "Propose a new one without campaign_id."}`);
      return { ...c, ...fields };
    }
    if (input.occasion && !occasionByKey(input.occasion)) throw new Error(`Unknown occasion "${input.occasion}"; use a key from list_campaigns or leave it out.`);
    const year = Number(input.starts_on.slice(0, 4));
    const make = (occasion: string) => d.store.createCampaign({ venue_id: d.venueId, occasion, year, status: "drafting", ...fields });
    const custom = async () => (await make(`custom-${crypto.randomUUID().slice(0, 8)}`)) as Campaign;
    if (!input.occasion) return custom();
    const made = await make(input.occasion);
    if (made) return made;
    const c = (await d.store.listCampaigns({ venueId: d.venueId, limit: 200 })).find((x) => x.occasion === input.occasion && x.year === year);
    if (!c || c.status === "reported" || c.status === "cancelled") return custom(); // that one keeps its own history
    if (c.status === "approved") throw new Error(`A campaign for this date is already running (${c.id}). Stop it with stop_campaign first if the owner wants another.`);
    if (c.status === "drafting") throw new Error("A campaign for this date is being prepared right now and will arrive in a minute; tell the owner.");
    return { ...c, ...fields };
  };

  const propose = betaZodTool({
    name: "propose_campaign",
    description: "Propose a whole campaign for a date or an idea: an offer and a banner on the site plus up to 3 Facebook/Instagram posts on their own days, all set up by one ✅ and taken down by itself after the last day. Also changes a campaign that still waits for ✅ (pass campaign_id and the COMPLETE new version). Call get_menu first for the item ids.",
    inputSchema: ProposeCampaignSchema,
    run: (input) =>
      k.attempt(async () => {
        ownerOnly();
        const render = d.renderCard;
        if (!render) throw new Error("Campaigns are not available on this server; tell the owner in one short sentence.");
        const site = await k.site();
        const parts = await campaignParts(d.store, site.venue, d.now(), d.store.billingConfig);
        if (!parts.site && !canPost(parts)) {
          await k.ensureEntitled("site"); // throws the owner's plan or payment line when that is why
          throw new Error("This venue has no website here and no Facebook or Instagram connected, so there is nowhere to run a campaign. Offer to connect Instagram or Facebook.");
        }
        const content: CampaignContent = { offer: input.offer, banner: input.banner, posts: [...input.posts].sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`)) };
        checkCampaign({ ...content, starts_on: input.starts_on, ends_on: input.ends_on }, { site, now: d.now(), parts });
        const ownPhoto = async (post: CampaignContent["posts"][number], targets: SocialPostRow["targets"]) => {
          const media = await d.store.getMedia(post.photo_media_id as string);
          if (!media || media.venue_id !== d.venueId) throw new Error(`photo_media_id "${post.photo_media_id}" not found for this venue.`);
          if (isVideo(media)) throw new Error("A video cannot be part of a campaign yet; use a photo, or post the video by itself with social_post.");
          if (parts.instagram && !isJpeg(media)) throw new Error("Instagram accepts only JPEG photos; ask the owner to send it as a regular photo (not as a file).");
          const row: SocialPostRow = { media_id: media.id, image_url: media.public_url, targets, ...aiCaption(media, post.caption, k.lang) };
          await preparePictures(d, site.venue.theme, row);
          return { media, row };
        };
        const row = await rowFor(input);
        const old = row.status === "proposed" ? row.main_set_id : null;
        const cs = await sendCampaign({ store: d.store, messenger: d.messenger, now: d.now(), render, ownPhoto }, { campaign: row, site, content, parts, chatRef: d.chatRef, lang: k.lang }).catch(async (e) => {
          await d.store.claimCampaign(row.id, "drafting", "failed");
          throw e;
        });
        if (!cs) {
          await d.store.claimCampaign(row.id, "drafting", "failed");
          throw new Error("The proposal could not be sent to the chat, so nothing will change. Do not retry now; tell the owner in one short sentence that sending failed and to write again in a moment.");
        }
        if (old) {
          // Conditional: only a version that still waits is withdrawn.
          const prev = await k.getSet(old);
          if ((await d.store.cancelChangeSet(old, d.now().toISOString())) === "cancelled" && prev.chat_ref !== null) {
            const mark = tr(k.lang, "✏️ Заменено с ново предложение.", "✏️ Replaced by a new proposal.");
            await d.messenger.conclude(prev.chat_ref, prev.message_ref, `${k.mine(prev)}\n\n${mark}`, mark);
          }
        }
        return { campaign_id: row.id, change_set_id: cs.id, status: "proposed", next: "The owner decides with the buttons. Reply with at most one short sentence, or nothing." };
      }),
  });

  const stop = betaZodTool({
    name: "stop_campaign",
    description: "Stop a campaign: one still waiting for ✅ is withdrawn, an approved one loses its scheduled posts and, if it has not started, its site part. Posts already published stay.",
    inputSchema: StopCampaignSchema,
    run: (input) =>
      k.attempt(async () => {
        ownerOnly();
        const c = await find(input.campaign_id);
        if (c.status === "proposed" && c.main_set_id) {
          const set = await k.getSet(c.main_set_id);
          if ((await d.store.cancelChangeSet(set.id, d.now().toISOString())) === "cancelled") {
            await settleCampaign(deps(), c);
            const mark = tr(k.lang, "❌ Отказано.", "❌ Cancelled.");
            if (set.chat_ref !== null) await d.messenger.conclude(set.chat_ref, set.message_ref, `${k.mine(set)}\n\n${mark}`, mark);
            return { campaign_id: c.id, status: "withdrawn", next: "Tell the owner in one short sentence." };
          }
          throw new Error("The owner has just decided on this campaign; call list_campaigns again.");
        }
        if (c.status !== "approved") throw new Error(`This campaign is "${c.status}"; there is nothing to stop.`);
        const r = await stopCampaign(deps(), c);
        return {
          campaign_id: c.id, status: "stopped", posts_cancelled: r.posts, offer_still_on_site: r.live_set_id !== null,
          next: r.live_set_id ? `The offer and banner are still on the site: call undo with change_set_id "${r.live_set_id}" so the owner can take them down with ✅.` : "Tell the owner in one short sentence that the campaign is stopped.",
        };
      }),
  });

  const settings = betaZodTool({
    name: "set_campaigns",
    description: "Turn Claudia's own campaign proposals (about three weeks before holidays) on or off. Takes effect at once. For one date only, the owner taps ❌ or you call stop_campaign.",
    inputSchema: SetCampaignsSchema,
    run: (input) =>
      k.attempt(async () => {
        ownerOnly();
        await d.store.updateVenue(d.venueId, { campaigns: input.on });
        return { campaigns: input.on ? "on" : "off", next: input.on ? "Tell the owner in one short sentence that you will propose campaigns before the big dates." : "Tell the owner in one short sentence that you will not propose campaigns any more, and that they can still ask for one any time." };
      }),
  });

  const sales = betaZodTool({
    name: "save_campaign_sales",
    description: "Save the owner's answer to the campaign report: how many of the offer were sold and what they thought. It shapes the next campaign.",
    inputSchema: CampaignSalesSchema,
    run: (input) =>
      k.attempt(async () => {
        ownerOnly();
        const c = await find(input.campaign_id);
        if (c.status !== "reported" || !c.result) throw new Error(`This campaign is "${c.status}"; sales are saved after its report.`);
        await d.store.updateCampaign(c.id, { result: { ...c.result, sales: input.sales ?? c.result.sales, note: input.note ?? c.result.note } });
        return { campaign_id: c.id, saved: true, next: "Thank the owner in one short sentence." };
      }),
  });

  return [list, propose, stop, settings, sales];
}
