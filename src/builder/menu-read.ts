// src/builder/menu-read.ts
// Server-only. The menu an owner already has (a link, the QR code on their tables, a PDF), read while the questions of a chat-built
// site go on (src/builder/flow.ts). The dishes wait in the chat state (ChatBuild.imported) until the build puts them on the site
// (src/builder/build.ts), and the owner is told what was read. Runs after the webhook answered; never throws.
import type { Messenger } from "../bot/messenger";
import { baseLang, keep } from "../domain/format";
import { problemText, type MenuInput, type MenuRead, type MenuReader } from "../menu-import/reader";
import { AI_GLOBAL_PER_DAY, aiRateLimitKeys } from "../server/wizard-ai";
import type { Store } from "../store/types";
import { mergeExtracted, withoutKnown } from "../wizard/edit";
import type { ChatBuild, WizardDraft } from "../wizard/schema";
import { builderCopy } from "./copy";
import { chatBuildOf } from "./flow";

export interface MenuReadDeps {
  store: Store;
  messenger: Messenger;
  reader: MenuReader;
  now: () => Date;
}

const DAY_MS = 24 * 3_600_000;
const MAX_CATEGORIES = 40;

export async function readBuilderMenu(d: MenuReadDeps, venueId: string, chatRef: string, input: MenuInput): Promise<void> {
  const lang = baseLang((await d.store.findMember(chatRef).catch(() => null))?.lang ?? "bg");
  const c = builderCopy(lang);
  let read: MenuRead;
  try {
    read = await d.reader.read(input, () => d.store.bumpRateLimit(aiRateLimitKeys(venueId).global, DAY_MS, AI_GLOBAL_PER_DAY, d.now().toISOString()));
  } catch (e) {
    console.error(`[builder] menu read failed: ${e instanceof Error ? e.message : String(e)}`);
    read = { ok: false, code: "unreadable", from: "files" };
  }
  try {
    // The questions went on meanwhile: the state is read again, and only these two fields are written.
    const venue = await d.store.getVenue(venueId).catch(() => null);
    const chat = venue ? chatBuildOf(venue) : null;
    if (!venue) return; // cancelled
    if (!chat) {
      if (read.ok) await d.messenger.send(chatRef, c.menuReadLate); // the build did not wait any longer
      return;
    }
    const before = chat.imported ?? [];
    const fresh = read.ok ? withoutKnown(before, read.menu) : { categories: [] };
    const next: ChatBuild = { ...chat, reading_at: null };
    if (fresh.categories.length > 0) next.imported = mergeExtracted(before, fresh).slice(0, MAX_CATEGORIES);
    await d.store.updateVenue(venueId, { wizard_draft: { ...(venue.wizard_draft as WizardDraft), chat: next } });
    // While the site is already being built the "ready" message tells the rest.
    const more = chat.step === "menu" ? c.menuReadMore : "";
    if (!read.ok) {
      console.log(`[builder] menu ${read.from} not read (${read.code})`);
      await d.messenger.send(chatRef, [problemText(read.code, lang), more].filter(Boolean).join(" "));
      return;
    }
    const dishes = fresh.categories.reduce((n, x) => n + x.items.length, 0);
    const lines = [
      dishes > 0 ? c.menuRead(dishes, fresh.categories.length) : c.menuReadNothingNew,
      read.unpriced.length ? c.menuReadUnpriced(read.unpriced.slice(0, 10).map((n) => keep(n)).join(", ") + (read.unpriced.length > 10 ? ", …" : "")) : "",
      read.partial ? c.menuReadPartial : "",
      more,
    ];
    await d.messenger.send(chatRef, lines.filter(Boolean).join(" "));
  } catch (e) {
    console.error(`[builder] menu read not stored: ${e instanceof Error ? e.message : String(e)}`);
  }
}
