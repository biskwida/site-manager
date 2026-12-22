// src/campaigns/propose.ts
// Turns a campaign's content into the message the owner decides on: the pictures, the text and ONE proposal whose ✅ sets up the site
// part and schedules the posts (src/campaigns/settle.ts). Used by the tick and by the propose_campaign tool.
import { proposalText } from "../agent/tools";
import type { Messenger } from "../bot/messenger";
import { storyBackground } from "../domain/color";
import { planChanges } from "../domain/changes";
import { previewPictures } from "../domain/social-preview";
import type { ChangeSet, Lang, Media, SiteState, SocialPostRow } from "../domain/types";
import { targetsFor } from "../social/post-ideas/run";
import type { Store } from "../store/types";
import { formatDate, zonedToIso } from "../time";
import type { CardProps } from "../visual/card";
import { colours } from "../visual/palette";
import { campaignPreview, siteOps, START_TIME, type CampaignContent, type CampaignParts } from "./package";
import type { Campaign, CampaignPlan, PlannedPost } from "./types";

export interface ProposeCampaignDeps {
  store: Store;
  messenger: Messenger;
  now: Date;
  /** The card as a JPEG (renderCardJpeg; a fake in tests). */
  render: (props: CardProps) => Promise<Uint8Array>;
  /** The row for a post with the owner's own photo (padded for the feed, 9:16 for a story); absent = such posts are refused. */
  ownPhoto?: (post: CampaignContent["posts"][number], targets: SocialPostRow["targets"]) => Promise<{ media: Media; row: SocialPostRow }>;
}

/** The posts with their finished pictures: a drawn card on the venue's colour, or the owner's photo. */
export async function finishPosts(d: ProposeCampaignDeps, site: SiteState, posts: CampaignContent["posts"], parts: CampaignParts): Promise<PlannedPost[]> {
  const palette = colours(storyBackground(site.venue.theme));
  const out: PlannedPost[] = [];
  for (const p of posts) {
    const targets = targetsFor(p.format, parts);
    if (p.photo_media_id) {
      if (!d.ownPhoto) throw new Error("The owner's own photos cannot be used here.");
      const { media, row } = await d.ownPhoto(p, targets);
      out.push({ ...p, caption: row.caption, media_id: media.id, row, set_id: null });
      continue;
    }
    const bytes = await d.render({ format: p.format, venueName: site.venue.name, headline: p.headline, kicker: p.kicker, colours: palette });
    const m = await d.store.saveMedia(site.venue.id, bytes, "image/jpeg");
    const row: SocialPostRow = { media_id: m.id, image_url: m.public_url, caption: p.caption, targets };
    if (p.format === "story") row.story_image_url = m.public_url;
    out.push({ ...p, media_id: m.id, row, set_id: null });
  }
  return out;
}

/**
 * Sends the proposal and stores the finished plan on the campaign row, which then waits for the owner (status "proposed"). Returns
 * null when the message did not reach the chat: the set is cancelled and the row is left as it was.
 */
export async function sendCampaign(
  d: ProposeCampaignDeps,
  o: { campaign: Campaign; site: SiteState; content: CampaignContent; parts: CampaignParts; chatRef: string; lang: Lang; intro?: string },
): Promise<ChangeSet | null> {
  const { campaign: c, site, content, parts, chatRef, lang } = o;
  const changes = parts.site ? planChanges(site, siteOps({ ...content, ends_on: c.ends_on }, site), { newId: () => crypto.randomUUID(), now: d.now.toISOString() }) : [];
  const posts = await finishPosts(d, site, content.posts, parts);
  const plan: CampaignPlan = { offer: content.offer, banner: content.banner, posts };
  const shown = { ...content, posts, title_bg: c.title_bg, title_en: c.title_en, starts_on: c.starts_on, ends_on: c.ends_on };
  // An empty site part has nothing to wait for: ✅ settles it at once and the posts go out on their own days.
  const start = zonedToIso(c.starts_on, START_TIME, site.venue.tz);
  const applyAt = changes.length > 0 && Date.parse(start) > d.now.getTime() ? start : null;
  const cs = await d.store.createChangeSet({
    venue_id: site.venue.id, chat_ref: chatRef,
    summary_bg: `Кампания: ${c.title_bg}`, summary_en: `Campaign: ${c.title_en}`,
    preview_bg: campaignPreview(shown, site, parts, "bg"), preview_en: campaignPreview(shown, site, parts, "en"),
    source: "campaign", status: "proposed", apply_at: applyAt, changes,
  });
  if (o.intro) await d.messenger.send(chatRef, o.intro, { proactive: true });
  for (const [i, p] of posts.entries()) {
    for (const pic of previewPictures(p.row, lang)) await d.messenger.sendPhoto(chatRef, pic.url, `${i + 1}. ${formatDate(p.date, lang)}, ${p.time} · ${pic.label}`);
  }
  // The row names the set before its buttons exist, so even an instant tap finds the campaign.
  const before = { status: c.status, main_set_id: c.main_set_id, plan: c.plan };
  await d.store.updateCampaign(c.id, { status: "proposed", main_set_id: cs.id, plan, title_bg: c.title_bg, title_en: c.title_en, starts_on: c.starts_on, ends_on: c.ends_on });
  const ref = await d.messenger.sendProposal(chatRef, proposalText(lang === "bg" ? cs.preview_bg : cs.preview_en, lang, applyAt, site.venue.tz), cs.id, lang);
  if (ref === null) {
    await d.store.updateCampaign(c.id, before);
    await d.store.cancelChangeSet(cs.id, d.now.toISOString());
    return null;
  }
  await d.store.updateChangeSet(cs.id, { message_ref: ref });
  return cs;
}
