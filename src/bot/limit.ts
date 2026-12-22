// src/bot/limit.ts
// Owner-facing lines for the change limit (definition in src/domain/limits.ts; the trial and plan limits in src/billing/entitlements.ts).
import { billingUrl, effectiveLimit, type BillingConfig } from "../billing/entitlements";
import { previewOver } from "../billing/preview";
import type { Lang, Venue } from "../domain/types";
import type { Store } from "../store/types";
import { changeUsage } from "../store/usage";
import { copy } from "./copy";

type LimitStore = Pick<Store, "getVenue" | "countAppliedChangeSets"> & Pick<Partial<Store>, "billingConfig">;

/** How the owner of a preview site puts it live: by choosing a plan when billing is on, otherwise by asking with /live. */
export function goLiveLine(config: Pick<BillingConfig, "billingEnabled" | "publicBaseUrl"> | undefined, slug: string, lang: Lang): string {
  return config?.billingEnabled ? copy(lang).goLivePlan(billingUrl(config, slug)) : copy(lang).goLiveAsk;
}

/** The refusal of a counted change on a preview site: the preview is over, or its changes are used up. */
export function previewRefusalLine(config: Pick<BillingConfig, "billingEnabled" | "publicBaseUrl"> | undefined, venue: Pick<Venue, "slug" | "preview_since">, limit: number, now: Date, lang: Lang): string {
  const how = goLiveLine(config, venue.slug, lang);
  return previewOver(venue, now) ? copy(lang).previewEndedRefusal(how) : copy(lang).previewLimitReached(limit, how);
}

/** "Промени този месец: 12/60" (a free trial: "Промени в пробния период: 6/20"; a preview site: "Промени в прегледа: 6/20") for the confirmation after an applied set; null when the venue has no limit. */
export async function usageLine(store: LimitStore, venueId: string, now: Date, lang: Lang): Promise<string | null> {
  const venue = await store.getVenue(venueId);
  if (effectiveLimit(venue, store.billingConfig, now).limit === null) return null; // no limit: no count to make
  const u = await changeUsage(store, venue, now);
  if (u.limit === null) return null;
  if (u.kind === "preview") return copy(lang).changesInPreview(u.used, u.limit);
  return u.kind === "trial" ? copy(lang).changesInTrial(u.used, u.limit) : copy(lang).changesThisMonth(u.used, u.limit);
}

/** "Лимитът от 60 промени за този месец е достигнат (60/60). Нови промени от 1 ноември." In a free trial: the choose-a-plan line. */
export async function limitReachedLine(store: LimitStore, venueId: string, now: Date, lang: Lang): Promise<string> {
  const venue = await store.getVenue(venueId);
  const u = await changeUsage(store, venue, now);
  if (u.kind === "preview") return previewRefusalLine(store.billingConfig, venue, u.limit ?? u.used, now, lang);
  if (u.kind === "trial" && store.billingConfig) return copy(lang).trialLimitReached(u.limit ?? u.used, billingUrl(store.billingConfig, venue.slug));
  return copy(lang).limitReached(u.limit ?? u.used, u.used, u.resets_on);
}
