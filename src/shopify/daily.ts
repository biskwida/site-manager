// src/shopify/daily.ts
// Claudia's own messages to a Shopify store owner: the morning brief and, about three weeks before a season, a ready
// package to approve. Global tick only, once per local day per store, from brief_hour on.
// The run also refreshes the store's token, so a quiet store never sleeps past the refresh token's 90 days.
import { shopifyClientFor } from "../destinations/shopify-connect";
import { ORDERS_TO_SHIP, type ShopifyClient, type ShopifyLowStock, type ShopifyOrder } from "../destinations/shopify-client";
import type { SyncDeps } from "../destinations/sync";
import { proposalText } from "../agent/tools";
import type { Messenger } from "../bot/messenger";
import { baseLang, keep, tr } from "../domain/format";
import { renderPreview } from "../domain/preview";
import type { Lang, Member, Venue } from "../domain/types";
import { reachableOwners } from "../social/comments-propose";
import type { Destination } from "../store/types";
import { formatDate, localDate, localTime, zonedToIso } from "../time";
import { seasonPackage } from "./promo";
import { addDays, seasonId, seasonToPropose, type Season } from "./seasons";
import { bannerLink, DAILY_KEY, DAILY_ON, shopifySettings, shopTz } from "./settings";

/** After brief_hour + this many hours the day is skipped: a "good morning" in the evening helps nobody. */
const WINDOW_HOURS = 4;
const RETRY_MS = 10 * 60_000;
const ORDERS_MAX = 250;
const LOW_SHOWN = 5;

export interface ShopifyDailyDeps {
  sync: SyncDeps;
  messenger: Messenger;
  /** The plan and payment gate (billing on): a store whose plan is paused gets no messages. */
  allowed?: (venue: Venue) => boolean;
}
export interface BriefData {
  /** The day the numbers are of, YYYY-MM-DD. */
  date: string;
  orders: ShopifyOrder[];
  more: boolean;
  unshipped: ShopifyOrder[];
  unshipped_more: boolean;
  low: ShopifyLowStock[];
}

export async function readBrief(client: ShopifyClient, now: Date, tz: string, lowStock: number): Promise<BriefData> {
  const today = localDate(now, tz);
  const date = addDays(today, -1);
  const [day, open, low] = await Promise.all([
    client.orders(`created_at:>='${zonedToIso(date, "00:00", tz)}' created_at:<'${zonedToIso(today, "00:00", tz)}'`, ORDERS_MAX),
    client.orders(ORDERS_TO_SHIP, 50, { oldest: true }),
    // What is already sold out is no news every morning, and would push out what the owner can still reorder in time.
    lowStock > 0 ? client.lowStock(lowStock, LOW_SHOWN + 1, { inStock: true }) : [],
  ]);
  const real = (o: ShopifyOrder) => !o.cancelled && !o.test;
  return { date, orders: day.orders.filter(real), more: day.more, unshipped: open.orders.filter(real), unshipped_more: open.more, low };
}

const variantName = (v: { product_title: string; title: string }) => (v.title && v.title !== "Default Title" ? `${v.product_title}, ${v.title}` : v.product_title);

export function briefText(b: BriefData, shopName: string, tz: string, lang: Lang): string {
  const bg = lang === "bg";
  const lines = [`☀️ ${tr(lang, "Добро утро!", "Good morning!")} ${keep(shopName)}, ${formatDate(b.date, lang)}:`];
  const plus = (more: boolean) => (more ? "+" : "");
  if (b.orders.length === 0) lines.push(tr(lang, "🛍️ Вчера нямаше поръчки.", "🛍️ No orders yesterday."));
  else {
    const totals = new Map<string, number>();
    for (const o of b.orders) totals.set(o.currency, (totals.get(o.currency) ?? 0) + Number(o.total));
    const money = [...totals].map(([c, n]) => `${n.toFixed(2)}${plus(b.more)} ${c}`).join(" + ");
    const n = b.orders.length;
    lines.push(`🛍️ ${n}${plus(b.more)} ${bg ? (n === 1 ? "поръчка" : "поръчки") : n === 1 ? "order" : "orders"}, ${money}`);
  }
  if (b.unshipped.length > 0) {
    const oldest = formatDate(localDate(new Date(b.unshipped[0].created_at), tz), lang);
    lines.push(`📦 ${tr(lang, "За изпращане", "To ship")}: ${b.unshipped.length}${plus(b.unshipped_more)} (${tr(lang, "най-старата е", "the oldest is")} ${keep(b.unshipped[0].name)}, ${oldest})`);
  } else lines.push(tr(lang, "📦 Всичко е изпратено.", "📦 Everything is shipped."));
  if (b.low.length > 0) {
    const shown = b.low.slice(0, LOW_SHOWN).map((v) => `${keep(variantName(v))} (${v.quantity})`).join(", ");
    lines.push(`⚠️ ${tr(lang, "На привършване", "Running low")}: ${shown}${b.low.length > LOW_SHOWN ? "…" : ""}`);
    lines.push(`\n${tr(lang, "Напишете например", "Write for example")} ${bg ? "„" : "“"}${tr(lang, "изчерпано", "sold out")}: ${keep(variantName(b.low[0]))}${bg ? "“" : "”"}.`);
  }
  return lines.join("\n");
}

function seasonIntro(s: Season, lang: Lang): string {
  return tr(lang, `🗓️ ${s.name.bg} е на ${formatDate(s.date, "bg")}. Подготвих предложение от най-продаваните ви продукти:`, `🗓️ ${s.name.en} is on ${formatDate(s.date, "en")}. I prepared a package from your best sellers:`);
}

/** Proposes the package to one owner. Its set has source "season": it waits 3 days and never blocks other changes. */
async function proposeSeason(d: ShopifyDailyDeps, venue: Venue, dest: Destination, client: ShopifyClient, owner: Member, season: Season, now: Date, tz: string): Promise<boolean> {
  const { store } = d.sync;
  const lang = baseLang(owner.lang);
  // The banner is read by the shop's customers: Bulgarian only for a shop in Bulgaria.
  const change = await seasonPackage(client, season, { now, tz, lang: dest.config.country === "BG" ? "bg" : "en" });
  if (!change) return true; // nothing on sale: this season is settled
  const site = await store.getSite(venue.id);
  const preview_bg = renderPreview(site, [change], "bg", venue.tz);
  const preview_en = renderPreview(site, [change], "en", venue.tz);
  const cs = await store.createChangeSet({
    venue_id: venue.id, chat_ref: owner.chat_ref, summary_bg: `Промоция за ${season.name.bg}`, summary_en: `${season.name.en} promotion`,
    preview_bg, preview_en, source: "season", status: "proposed", changes: [change],
  });
  const link = shopifySettings(dest).banner_on ? null : bannerLink(client.shopDomain, d.sync.shopify?.clientId);
  const extra = link ? tr(lang, `За да се вижда банерът, отворете веднъж този линк и натиснете Save (отстъпката работи и без него): ${link}`, `For the banner to show, open this link once and press Save (the discount works without it): ${link}`) : undefined;
  const ref = await d.messenger.sendProposal(owner.chat_ref, proposalText(`${seasonIntro(season, lang)}\n\n${lang === "bg" ? preview_bg : preview_en}`, lang, null, venue.tz, { extra }), cs.id, lang);
  if (ref === null) {
    await store.cancelChangeSet(cs.id, now.toISOString());
    return false;
  }
  await store.updateChangeSet(cs.id, { message_ref: ref });
  return true;
}

/** Runs every connected store that is due; one store's failure never stops the others. Returns the venues that got a brief or a package. */
export async function runShopifyDaily(d: ShopifyDailyDeps, now: Date): Promise<{ briefs: string[]; seasons: string[] }> {
  const { store } = d.sync;
  const log = d.sync.log ?? ((s: string) => console.log(s));
  const out = { briefs: [] as string[], seasons: [] as string[] };
  if (!d.sync.secretKey) return out;
  for (const dest of await store.findDestinationsByConfig("shopify", DAILY_KEY, DAILY_ON)) {
    try {
      if (dest.status !== "connected") continue;
      const venue = await store.getVenue(dest.venue_id);
      const set = shopifySettings(dest);
      const tz = shopTz(dest, venue.tz);
      const today = localDate(now, tz);
      const hour = Number(localTime(now, tz).slice(0, 2));
      if (dest.config.daily_last === today || hour < set.brief_hour || hour >= set.brief_hour + WINDOW_HOURS) continue;
      // One run at a time, and a failed one is tried again after 10 minutes, not at every tick.
      if (!(await store.bumpRateLimit(`shopify-daily:${dest.id}`, RETRY_MS, 1, now.toISOString()))) continue;
      const client = await shopifyClientFor({ store, secretKey: d.sync.secretKey, creds: d.sync.shopify ?? null, fetch: d.sync.fetch, now: () => now }, venue.id);
      if (!client) continue;
      const patch = async (set: Record<string, unknown>) => {
        const fresh = await store.getDestination(venue.id, "shopify");
        if (fresh?.id === dest.id) await store.updateDestination(dest.id, { config: { ...fresh.config, ...set } });
      };
      const owners = (await reachableOwners(store, venue.id, now)).reachable;
      if (owners.length > 0 && (d.allowed?.(venue) ?? true)) {
        if (set.brief) {
          const data = await readBrief(client, now, tz, set.low_stock);
          let sent = 0;
          for (const o of owners) if ((await d.messenger.send(o.chat_ref, briefText(data, String(dest.config.shop_name ?? dest.config.shop), tz, baseLang(o.lang)), { proactive: true })) !== null) sent++;
          if (sent === 0) continue; // tried again in 10 minutes
          out.briefs.push(venue.id);
        }
        await patch({ daily_last: today });
        const done = Array.isArray(dest.config.seasons_sent) ? (dest.config.seasons_sent as string[]) : [];
        const season = set.seasons ? seasonToPropose(today, String(dest.config.country ?? ""), done) : null;
        // One owner gets it to approve: the first it can be delivered to.
        for (const o of season ? owners : []) {
          if (!(await proposeSeason(d, venue, dest, client, o, season!, now, tz))) continue;
          await patch({ seasons_sent: [...done, seasonId(season!)].slice(-12) });
          out.seasons.push(venue.id);
          break;
        }
      } else await patch({ daily_last: today });
    } catch (e) {
      log(`[shopify] daily run for venue ${dest.venue_id} failed: ${e instanceof Error ? e.name : "error"}`);
    }
  }
  return out;
}
