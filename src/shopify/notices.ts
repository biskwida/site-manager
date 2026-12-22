// src/shopify/notices.ts
// Server-only. A Shopify change that was approved, could not be sent at once ("will retry") and then failed for good: the chat
// that approved it (or the reachable owners) hears that the store was not updated, and why.
import type { Messenger } from "../bot/messenger";
import { shopifyErrorText } from "../destinations/shopify-errors";
import { baseLang, tr } from "../domain/format";
import type { Lang } from "../domain/types";
import { reachableOwners } from "../social/comments-propose";
import type { DestinationSync, Store } from "../store/types";

export async function notifyShopifyFailed(d: { store: Store; messenger: Messenger; now: Date }, sync: DestinationSync): Promise<void> {
  const cs = await d.store.getChangeSet(sync.change_set_id);
  const text = (lang: Lang) => `⚠️ ${lang === "bg" ? cs.summary_bg : cs.summary_en}\n${tr(lang, "Shopify не е обновен", "Shopify was not updated")}: ${shopifyErrorText(sync.last_error, lang)}`;
  const member = cs.chat_ref !== null ? await d.store.findMember(cs.chat_ref) : null;
  const to = member && member.venue_id === sync.venue_id ? [member] : (await reachableOwners(d.store, sync.venue_id, d.now)).reachable;
  for (const m of to) await d.messenger.send(m.chat_ref, text(baseLang(m.lang)), { proactive: true });
}
