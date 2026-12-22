// src/campaigns/types.ts
// A campaign: one date (Valentine's Day, Easter) turned into an offer and a banner on the site plus a few scheduled posts, approved
// with one ✅. Pure types, shared by the store, the tick and the agent's tools.
import type { SocialPostRow } from "../domain/types";

/**
 * drafting = the tick is writing it; failed = that did not work (tried again the next day); proposed = waiting for the owner;
 * approved = ✅, running or about to; declined = ❌ (not asked again this year); expired = nobody answered; cancelled = stopped after
 * ✅; reported = over, and the owner got the report.
 */
export type CampaignStatus = "drafting" | "failed" | "proposed" | "approved" | "declined" | "expired" | "cancelled" | "reported";

export interface CampaignOffer {
  name_bg: string;
  name_en: string;
  desc_bg: string;
  desc_en: string;
  price_eur: number;
  /** Declared codes beyond the ones of the menu items below (those are always added in code). */
  allergens: number[];
  /** The menu items the offer is made of; empty for something that is not on the menu. */
  items: { item_id: string; quantity: number }[];
}

export interface CampaignPost {
  /** Local date and time in the venue's zone. */
  date: string;
  time: string;
  format: "post" | "story";
  /** The words on the drawn card; unused when the post shows the owner's own photo. */
  headline: string;
  kicker: string | null;
  caption: string;
  /** The owner's own photo; null = a drawn card. */
  photo_media_id: string | null;
}

/** A post as stored: with its finished picture, and the change set that publishes it once the owner said yes. */
export interface PlannedPost extends CampaignPost {
  media_id: string;
  row: SocialPostRow;
  set_id: string | null;
}

export interface CampaignPlan {
  offer: CampaignOffer | null;
  banner: { bg: string; en: string } | null;
  posts: PlannedPost[];
}

export const SALES_BANDS = ["0-10", "10-30", "30+"] as const;
export type SalesBand = (typeof SALES_BANDS)[number];

/** What the report found and what the owner answered; next year's campaign reads it. */
export interface CampaignResult {
  published: number;
  /** Instagram feed posts only; null = no numbers. */
  reach: number | null;
  saved: number | null;
  shares: number | null;
  /** Average reach per campaign post against the venue's other recent posts, in percent (+35 = a third more); null = too few to compare. */
  reach_vs_usual_pct: number | null;
  sales: SalesBand | null;
  note: string | null;
}

export interface Campaign {
  id: string;
  venue_id: string;
  /** A key of src/campaigns/occasions.ts, or "custom-…" for the owner's own idea. */
  occasion: string;
  year: number;
  status: CampaignStatus;
  title_bg: string;
  title_en: string;
  /** Local dates, both inclusive. */
  starts_on: string;
  ends_on: string;
  /** The change set with the site part (it may be empty); its ✅ / ❌ decides the campaign. */
  main_set_id: string | null;
  plan: CampaignPlan | null;
  result: CampaignResult | null;
  created_at: string;
  updated_at: string;
}

export type NewCampaign = Pick<Campaign, "venue_id" | "occasion" | "year" | "status" | "title_bg" | "title_en" | "starts_on" | "ends_on">;
export type CampaignPatch = Partial<Pick<Campaign, "status" | "title_bg" | "title_en" | "starts_on" | "ends_on" | "main_set_id" | "plan" | "result">>;
