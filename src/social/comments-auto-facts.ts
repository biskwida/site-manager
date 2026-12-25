// src/social/comments-auto-facts.ts
// Answers to simple questions, written here from the venue's saved data; no model writes a word of them. Null = the data does not
// give a sure answer, so the owner is asked. Pure.
import { isSoldOut, liveAnnouncements, visibleItems } from "../domain/effective";
import { formatPrice, itemName, tr, weekdayLabel } from "../domain/format";
import { WEEKDAYS, type Item, type Lang, type SiteState } from "../domain/types";
import { formatDate, localDate } from "../time";
import type { FactQuestion } from "./comments-auto";

const CLOSURE_DAYS = 14;
/** An announcement about opening may say something the weekly hours do not ("this week until 15:00"). */
const ABOUT_HOURS = /работ|затвор|отвор|почив|отпуск|ремонт|часа?(?!\p{L})|\d{1,2}[:.]\d{2}|open|clos|hours|holiday|vacation|renovat/iu;

/** The menu as the question is matched against it, in both languages. */
export const menuFor = (site: SiteState, nowMs: number): Item[] => visibleItems(site.items, nowMs);
export const menuLabel = (i: Item) => (i.name_en && i.name_en !== i.name_bg ? `${i.name_bg} / ${i.name_en}` : i.name_bg);

export function hoursAnswer(site: SiteState, lang: Lang, now: Date): string | null {
  const { hours, tz } = site.venue;
  if (WEEKDAYS.every((d) => !hours[d])) return null;
  if (liveAnnouncements(site.announcements, now.getTime()).some((a) => ABOUT_HOURS.test(`${a.text_bg}\n${a.text_en}`))) return null;
  const text = (d: (typeof WEEKDAYS)[number]) => (hours[d] ? `${hours[d].open}–${hours[d].close}` : tr(lang, "затворено", "closed"));
  // Neighbouring days with the same hours are said once.
  const groups: { from: (typeof WEEKDAYS)[number]; to: (typeof WEEKDAYS)[number]; text: string }[] = [];
  for (const d of WEEKDAYS) {
    const last = groups.at(-1);
    if (last && last.text === text(d)) last.to = d;
    else groups.push({ from: d, to: d, text: text(d) });
  }
  const week = groups.map((g) => `${weekdayLabel(g.from, lang)}${g.to === g.from ? "" : `–${weekdayLabel(g.to, lang)}`}: ${g.text}`).join(", ");
  const until = localDate(new Date(now.getTime() + CLOSURE_DAYS * 24 * 3_600_000), tz);
  const today = localDate(now, tz);
  const closed = site.holidays.filter((h) => h.date >= today && h.date <= until).map((h) => h.date).sort().map((x) => formatDate(x, lang));
  const closures = closed.length ? ` ${tr(lang, `Затворени сме на ${closed.join(", ")}.`, `We are closed on ${closed.join(", ")}.`)}` : "";
  return `${tr(lang, "Работното ни време", "Our opening hours")}: ${week}.${closures}`;
}

/** Whether the comment names the item: every longer word of its name, in one of its languages, by its first letters (endings change in Bulgarian). */
export function namesItem(comment: string, item: Pick<Item, "name_bg" | "name_en">): boolean {
  const words = (s: string) => s.toLowerCase().match(/\p{L}{3,}/gu) ?? [];
  const said = words(comment);
  const stem = (w: string) => w.slice(0, Math.max(3, Math.min(5, w.length - 1)));
  return [item.name_bg, item.name_en].some((name) => {
    const parts = words(name);
    return parts.length > 0 && parts.every((p) => said.some((w) => w.startsWith(stem(p))));
  });
}

export function factAnswer(site: SiteState, q: FactQuestion, comment: string, now: Date): string | null {
  const { venue } = site;
  const { lang } = q;
  if (q.topic === "hours") return hoursAnswer(site, lang, now);
  if (q.topic === "address") return venue.address.trim() ? `${tr(lang, "Адресът ни е", "Our address is")}: ${venue.address.trim()}` : null;
  if (q.topic === "phone") return venue.phone.trim() ? `${tr(lang, "Телефонът ни е", "Our phone number is")}: ${venue.phone.trim()}` : null;
  if (q.topic !== "price") return null;
  const menu = menuFor(site, now.getTime());
  const item = menu[q.item - 1];
  if (!item || isSoldOut(item, now.getTime()) || !namesItem(comment, item)) return null;
  // Another item the comment names as well ("Latte" and "Iced latte"): not sure which one is meant.
  if (menu.some((i) => i !== item && i.price_eur !== item.price_eur && namesItem(comment, i))) return null;
  return `${itemName(item, lang)}: ${formatPrice(item.price_eur, lang)}`;
}
