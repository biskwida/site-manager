// src/server/new-sites.ts
// The limits on starting new sites. Anyone can start one without an account (the chat builder, the web wizard), so one person must
// not be able to make sites in bulk, nor use up the day for everyone else:
//   - per chat (STARTS_PER_CHAT_PER_DAY, src/builder/flow.ts) and per internet address (NEW_PER_IP_PER_DAY), counted by the callers;
//   - per way in: MAX_SITES_PER_DAY is split in half between the chat and the web, so filling one leaves the other open;
//   - the operator gets one note a day per way in once more than half of its share is used.
import type { NotifyOps } from "../ops/notify";
import type { Store } from "../store/types";

const DAY_MS = 24 * 3_600_000;
export type SiteDoor = "chat" | "web";
const KEYS: Record<SiteDoor, string> = { chat: "new:global:chat", web: "new:global" };

/** One door's share of MAX_SITES_PER_DAY (never below 1). */
export function doorShare(maxPerDay: number): number {
  return Math.max(1, Math.ceil(maxPerDay / 2));
}

/** Counts one start through this door; false when its share of the day is used up. Tells the operator when the share is half used. */
export async function takeSiteStart(d: { store: Pick<Store, "bumpRateLimit">; notifyOps?: NotifyOps }, door: SiteDoor, maxPerDay: number, nowIso: string): Promise<boolean> {
  const share = doorShare(maxPerDay);
  if (!(await d.store.bumpRateLimit(KEYS[door], DAY_MS, share, nowIso))) return false;
  if (d.notifyOps) await warnWhenHalfUsed(d.store, d.notifyOps, door, share, nowIso).catch((e) => console.error(`[new-sites] warning failed: ${e instanceof Error ? e.message : "error"}`));
  return true;
}

async function warnWhenHalfUsed(store: Pick<Store, "bumpRateLimit">, notifyOps: NotifyOps, door: SiteDoor, share: number, nowIso: string): Promise<void> {
  // The store's counter only answers yes or no, so a second counter with half the share says when half of it is gone.
  const half = Math.ceil(share / 2);
  if (await store.bumpRateLimit(`new:half:${door}`, DAY_MS, half, nowIso)) return;
  if (!(await store.bumpRateLimit(`new:warned:${door}`, DAY_MS, 1, nowIso))) return;
  await notifyOps({
    subject: `Many new sites today (${door === "chat" ? "chat" : "web form"})`,
    lines: [`More than ${half} of the ${share} starts allowed per day are used.`, "If these are not real businesses, someone may be making sites in bulk.", "When the limit is reached, new owners are asked to come back tomorrow. To raise it: MAX_SITES_PER_DAY."],
  });
}
