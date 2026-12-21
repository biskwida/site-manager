// src/billing/preview.ts
// Pure (no store, no Stripe): the rules of a PREVIEW site. A site built in the chat (src/builder) starts as a preview: the owner and
// anyone with the link can open it, with a bar that says it is a preview; search engines are asked to stay away; the owner gets a few
// changes to try Claudia out; and after PREVIEW_DAYS the page is taken down (the content is kept for PREVIEW_DELETE_DAYS more, then an
// abandoned preview is deleted: src/billing/preview-delete.ts). It becomes a normal site when the
// owner pays (the Stripe webhook clears venues.preview_since) or the operator puts it live (`npm run venue:set -- --preview off`).
// Only the WEBSITE is limited: posting to social media is never part of the preview.
import type { Venue } from "../domain/types";

const DAY = 86_400_000;
/** How long a preview stays up. */
export const PREVIEW_DAYS = 14;
/** Applied changes the owner gets over the whole preview (the same counting as the monthly limit, src/domain/limits.ts). */
export const PREVIEW_CHANGE_LIMIT = 20;
/** The "it ends soon" reminder goes out this many days before the end. */
export const PREVIEW_SOON_DAYS = 3;
/** The last reminder goes out this many days before the end: the day before. */
export const PREVIEW_LAST_DAYS = 1;

/** An unpaid preview is deleted this many days after it ended (src/billing/preview-delete.ts). */
export const PREVIEW_DELETE_DAYS = 90;
/** The owner is warned of the deletion this many days before, and the venue is never deleted sooner than this after the warning. */
export const PREVIEW_DELETE_WARN_DAYS = 7;

type PreviewFields = Pick<Venue, "preview_since">;

export function isPreview(v: PreviewFields): boolean {
  return v.preview_since !== null;
}

/** ISO of the moment the preview is taken down; null for a normal site. */
export function previewEndsAt(v: PreviewFields): string | null {
  return v.preview_since === null ? null : new Date(Date.parse(v.preview_since) + PREVIEW_DAYS * DAY).toISOString();
}

/** The ISO [from, to) the preview's changes are counted in; null for a normal site. */
export function previewWindow(v: PreviewFields): { from: string; to: string } | null {
  const to = previewEndsAt(v);
  return v.preview_since === null || to === null ? null : { from: v.preview_since, to };
}

/** The preview ran out: the page is no longer shown and no new change is taken. False for a normal site. */
export function previewOver(v: PreviewFields, now: Date): boolean {
  const end = previewEndsAt(v);
  return end !== null && Date.parse(end) <= now.getTime();
}

/** Whole days left, rounded up (0 once it is over); null for a normal site. */
export function previewDaysLeft(v: PreviewFields, now: Date): number | null {
  const end = previewEndsAt(v);
  return end === null ? null : Math.max(0, Math.ceil((Date.parse(end) - now.getTime()) / DAY));
}

/** ISO of the moment an ended, unpaid preview is due to be deleted (PREVIEW_DELETE_DAYS after its end); null for a normal site. */
export function previewDeleteDueAt(v: PreviewFields): string | null {
  const end = previewEndsAt(v);
  return end === null ? null : new Date(Date.parse(end) + PREVIEW_DELETE_DAYS * DAY).toISOString();
}
