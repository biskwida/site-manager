// src/builder/answers.ts
// What an owner's free-text answers mean without asking a model: the fixed words of the chat builder ("skip", "done", 1/2/3) and
// the fallback readers used when there is no API key or the model call fails (src/builder/compose.ts). Pure and unit-tested.
import { clampPrice, round2 } from "../domain/pricing";
import { WEEKDAYS, type BusinessType, type Weekday, type WeekHours } from "../domain/types";
import { newKey } from "../wizard/edit";
import { BGN_PER_EUR } from "../wizard/extract";
import type { ChatBuildPart, WizardCategory, WizardItem } from "../wizard/schema";

/** Lower case, without the punctuation people put around a one-word answer ("Готово!", "„пропусни“", "/skip"). */
function bare(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/^[\s/„“"'«»(]+|[\s.!?…„“"'«»)]+$/gu, "")
    .replace(/\s+/g, " ");
}

const SKIP = new Set(["пропусни", "пропускам", "пропусни го", "няма", "нямам", "нямаме", "не", "не знам", "по-късно", "после", "skip", "no", "none", "nope", "later", "n/a", "na", "-", "–", "—"]);
const DONE = new Set(["готово", "готов", "готова", "готови", "това е", "това е всичко", "край", "приключих", "done", "ready", "finish", "finished", "that's all", "thats all", "that is all", "ok", "ок", "окей", "okay"]);

/** "пропусни", "skip", "няма", "-" …: the owner has no answer to this question. */
export function isSkip(text: string): boolean {
  return SKIP.has(bare(text));
}
/** "готово", "done", "това е всичко" …: no more photos are coming. */
export function isDone(text: string): boolean {
  return DONE.has(bare(text));
}

/** The answer to "website, social media or both": 1 / 2 / 3 or the words; null when it is none of them. */
export function parsePart(text: string): ChatBuildPart | null {
  const t = bare(text);
  if (/^1\b/.test(t)) return "site";
  if (/^2\b/.test(t)) return "social";
  if (/^3\b/.test(t)) return "both";
  if (/двете|и двете|всичко|both|all|everything/.test(t)) return "both";
  const site = /сайт|уебсайт|website|web ?site|\bsite\b|\bweb\b/.test(t);
  const social = /социалн|мрежи|инстаграм|фейсбук|social|instagram|facebook/.test(t);
  if (site && social) return "both";
  if (site) return "site";
  if (social) return "social";
  return null;
}

/** The venue's name as typed: quotes around it and doubled spaces removed; null when it is not a usable name (2 to 80 characters with a letter or digit). */
export function cleanName(text: string): string | null {
  const t = text
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^["„“«']+|["“”»']+$/gu, "")
    .trim();
  if (t.length < 2 || t.length > 80 || t.startsWith("/") || !/[\p{L}\p{N}]/u.test(t)) return null;
  return t;
}

const word = (alternatives: string) => new RegExp(`(?<![\\p{L}])(?:${alternatives})(?![\\p{L}])`, "iu");
const RESTAURANT = word("ресторант\\p{L}*|бистро|пицари\\p{L}*|пица|механа\\p{L}*|грил|скара|кръчма\\p{L}*|гостилница\\p{L}*|суши|бургер\\p{L}*|restaurant|bistro|pizz\\p{L}*|grill|tavern|diner|trattoria|sushi|burgers?|steakhouse|kitchen");
const CAFE = word("кафе\\p{L}*|кафене\\p{L}*|пекарн\\p{L}*|сладкарниц\\p{L}*|caf[eé]|coffee\\p{L}*|bakery|patisserie|tea ?house");
const BAR = word("бар|барче|пъб|клуб|коктейл\\p{L}*|bar|pub|club|cocktails?|taproom");

/** Café, bar or restaurant by the words of the owner's answer; a café when they say nothing we know. */
export function guessBusinessType(text: string): BusinessType {
  if (RESTAURANT.test(text)) return "restaurant";
  if (CAFE.test(text)) return "cafe";
  if (BAR.test(text)) return "bar";
  return "cafe";
}

/** The first thing in the text that looks like a phone number ("0888 123 456", "+359 2 987 65 43"); "" when there is none. */
export function findPhone(text: string): string {
  const m = /(?<![\w@.])\+?\d[\d\s()./-]{5,}\d/.exec(text);
  if (!m) return "";
  const phone = m[0].replace(/\s+/g, " ").trim();
  return phone.replace(/\D/g, "").length >= 6 && phone.length <= 40 ? phone : "";
}

/** An Instagram handle in the text: an instagram.com link, "@handle", or the word after "instagram" / "ig" / "инстаграм"; "" when there is none. No "@". */
export function findInstagram(text: string): string {
  const m =
    /instagram\.com\/([A-Za-z0-9._]{1,30})/i.exec(text) ??
    /(?<![\w.])@([A-Za-z0-9._]{1,30})/.exec(text) ??
    /(?:instagram|инстаграм|инста|(?<![\p{L}])ig)\s*[:\-–]?\s*([A-Za-z0-9._]{2,30})/iu.exec(text);
  return m ? m[1].replace(/\.+$/, "") : "";
}

// ---------------------------------------------------------------------------------------------------------------------
// Opening hours

const DAY_WORDS: [Weekday, string][] = [
  ["mon", "понеделник|пон|пн|monday|mon"],
  ["tue", "вторник|втор|вт|tuesday|tues|tue"],
  ["wed", "сряда|ср|wednesday|wed"],
  ["thu", "четвъртък|четв|чет|чт|thursday|thurs|thur|thu"],
  ["fri", "петък|пет|пт|friday|fri"],
  ["sat", "събота|съб|сб|saturday|sat"],
  ["sun", "неделя|нед|нд|sunday|sun"],
];
const EVERY_DAY = "всеки ден|всички дни|every ?day|daily|all week|7 дни";
const WORK_DAYS = "делни\\p{L}*|работни дни|в работните дни|weekdays?|working days";
const WEEKEND = "уикенд\\p{L}*|събота и неделя|weekends?";
const CLOSED = "почив\\p{L}*|затворен\\p{L}*|не работ\\p{L}*|closed|day off";
const ALWAYS = "24\\s*/\\s*7|денонощно|non-?stop|нон-?стоп";
const TIME = "(?<oh>\\d{1,2})(?:[:.](?<om>\\d{2}))?\\s*(?<oa>am|pm)?\\s*(?:ч\\.?|часа)?\\s*(?:-|–|—|до|to|till|until)\\s*(?<ch>\\d{1,2})(?:[:.](?<cm>\\d{2}))?(?!\\d)\\s*(?<ca>am|pm)?";
const b = (alternatives: string) => `(?<![\\p{L}\\d])(?:${alternatives})(?![\\p{L}\\d])`;
const TOKEN = new RegExp(
  [
    `(?<always>${ALWAYS})`,
    `(?<time>(?<![\\d:.])${TIME})`,
    `(?<closed>${b(CLOSED)})`,
    `(?<every>${b(EVERY_DAY)})`,
    `(?<weekend>${b(WEEKEND)})`,
    `(?<work>${b(WORK_DAYS)})`,
    ...DAY_WORDS.map(([d, w]) => `(?<${d}>${b(w)})\\.?`),
    "(?<to>-|–|—|(?<![\\p{L}])(?:до|to|through|thru)(?![\\p{L}]))",
  ].join("|"),
  "giu",
);

const pad = (n: number) => String(n).padStart(2, "0");

/** "8", "", "pm" → minutes after midnight; null when it is not a time of day. 24:00 counts as the end of the day. */
function minutesOf(h: string, m: string | undefined, ampm: string | undefined): number | null {
  let hour = Number(h);
  const min = m ? Number(m) : 0;
  if (ampm) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (ampm.toLowerCase() === "pm" ? 12 : 0);
  }
  if (hour > 24 || min > 59 || (hour === 24 && min > 0)) return null;
  return hour * 60 + min;
}

/** A time range of the day as the site stores it. A closing time at or after midnight becomes 23:59 (the site has no hours past midnight); "9-5" means 9 to 17. */
function dayHours(open: number, close: number, closeHadAmPm: boolean): { open: string; close: string } | null {
  let c = close;
  if (c <= open && !closeHadAmPm && c <= 12 * 60 && c + 12 * 60 > open && open >= 5 * 60) c += 12 * 60; // "9-5", "10-8"
  if (c <= open || c >= 24 * 60) c = 23 * 60 + 59; // "18-02", "8-24"
  if (open >= c) return null;
  return { open: `${pad(Math.floor(open / 60))}:${pad(open % 60)}`, close: `${pad(Math.floor(c / 60))}:${pad(c % 60)}` };
}

/**
 * Opening hours from a free-text answer: "пон-пет 8-18, събота 9-14, неделя почивен ден", "every day 9am to 10pm", "8:30-17:00",
 * "24/7". Days are read as names, ranges of names ("пон-пет"), "всеки ден", "делнични дни" and "уикенд"; a time range belongs to the
 * days named before it (to every day when none were). Days that get no hours are closed. null when no time range can be read, so the
 * caller keeps sample hours and says so.
 */
export function parseHoursText(text: string): WeekHours | null {
  const hours = Object.fromEntries(WEEKDAYS.map((d) => [d, undefined])) as Record<Weekday, { open: string; close: string } | null | undefined>;
  let pending: Weekday[] = [];
  let consumed = true; // whether `pending` already got its hours (the next day name starts a new group)
  let rangeFrom: Weekday | null = null; // set by "-" right after a day name
  let last: "day" | "to" | "other" = "other";
  let closedAhead = false; // "почивен ден: неделя": the closed word came first, the days after it are the closed ones
  let found = false;
  const addDays = (days: Weekday[]) => {
    if (consumed) pending = [];
    consumed = false;
    for (const d of days) if (!pending.includes(d)) pending.push(d);
  };
  const assign = (value: { open: string; close: string } | null) => {
    // Hours with no day named before them are for every day that has none yet ("почивен ден: неделя, иначе 10 до 22").
    for (const d of pending.length && !consumed ? pending : WEEKDAYS.filter((x) => hours[x] === undefined)) hours[d] = value;
    consumed = true;
  };
  for (const m of text.matchAll(TOKEN)) {
    const g = m.groups ?? {};
    const day = WEEKDAYS.find((d) => g[d] !== undefined);
    if (day && closedAhead) {
      hours[day] = null;
      continue;
    }
    if (day) {
      if (last === "to" && rangeFrom) {
        const from = WEEKDAYS.indexOf(rangeFrom);
        const to = WEEKDAYS.indexOf(day);
        addDays(to >= from ? WEEKDAYS.slice(from, to + 1) : [...WEEKDAYS.slice(from), ...WEEKDAYS.slice(0, to + 1)]);
      } else addDays([day]);
      rangeFrom = day;
      last = "day";
      continue;
    }
    if (g.to !== undefined) {
      last = last === "day" ? "to" : "other";
      continue;
    }
    rangeFrom = null;
    last = "other";
    if (g.closed === undefined) closedAhead = false;
    if (g.every !== undefined) addDays([...WEEKDAYS]);
    else if (g.work !== undefined) addDays(["mon", "tue", "wed", "thu", "fri"]);
    else if (g.weekend !== undefined) addDays(["sat", "sun"]);
    else if (g.closed !== undefined) {
      if (pending.length && !consumed) assign(null);
      else closedAhead = true;
    } else if (g.always !== undefined) {
      assign({ open: "00:00", close: "23:59" });
      found = true;
    } else if (g.time !== undefined) {
      const open = minutesOf(g.oh, g.om, g.oa);
      const close = minutesOf(g.ch, g.cm, g.ca);
      const dh = open !== null && close !== null ? dayHours(open, close, Boolean(g.ca)) : null;
      if (!dh) continue;
      assign(dh);
      found = true;
    }
  }
  if (!found) return null;
  return Object.fromEntries(WEEKDAYS.map((d) => [d, hours[d] ?? null])) as WeekHours;
}

// ---------------------------------------------------------------------------------------------------------------------
// A typed menu

const PRICED = /([^\d\n;]*)(\d{1,3}(?:[.,]\d{1,2})?)\s*(лв\.?|лева|bgn|€|eur|евро|euro)?(?![\d.,]*\d)/giu;

/**
 * Dishes from typed lines: "Капучино 3,20", "Espresso - 2.50 лв", several per line or one per line. A line without a price names the
 * section for the lines after it ("Кафе:"); dishes before any section go under `fallbackSection`. Prices in лв are converted to EUR.
 * The name is kept as typed in the language it is in (publishing fills the other language with the same words).
 */
export function parseMenuText(text: string, fallbackSection: { bg: string; en: string }): WizardCategory[] {
  const out: WizardCategory[] = [];
  let section: WizardCategory | null = null;
  const sectionNamed = (name: string): WizardCategory => {
    const cyr = /\p{Script=Cyrillic}/u.test(name);
    const c: WizardCategory = { key: newKey(), name_bg: cyr ? name : "", name_en: cyr ? "" : name, items: [] };
    out.push(c);
    return c;
  };
  for (const raw of text.split(/[\n;]+/)) {
    const line = raw.trim();
    if (!line) continue;
    const items: WizardItem[] = [];
    for (const m of line.matchAll(PRICED)) {
      const name = m[1].replace(/^[\s,.:•*·–—-]+|[\s,.:–—-]+$/gu, "").slice(0, 120);
      const n = Number(m[2].replace(",", "."));
      if (!name || !/\p{L}/u.test(name) || !Number.isFinite(n) || n <= 0) continue;
      const eur = /лв|лева|bgn/i.test(m[3] ?? "") ? n / BGN_PER_EUR : n;
      const cyr = /\p{Script=Cyrillic}/u.test(name);
      items.push({ key: newKey(), name_bg: cyr ? name : "", name_en: cyr ? "" : name, desc_bg: "", desc_en: "", price_eur: clampPrice(round2(eur)), allergens: [], image_media_id: null });
    }
    if (items.length === 0) {
      const name = line.replace(/[\s:–—-]+$/u, "").slice(0, 80);
      if (/\p{L}/u.test(name) && !/\d/.test(name)) section = sectionNamed(name);
      continue;
    }
    if (!section) {
      section = { key: newKey(), name_bg: fallbackSection.bg, name_en: fallbackSection.en, items: [] };
      out.push(section);
    }
    section.items.push(...items);
  }
  return out.filter((c) => c.items.length > 0);
}
