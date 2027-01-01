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

const SITE_ALT = "уеб ?сайт\\p{L}*|сайт\\p{L}*|web ?sites?|sites?|web ?pages?";
const SOCIAL_ALT = "социалн\\p{L}*(?: (?:мрежи|медии)\\p{L}*)?|мрежи\\p{L}*|инстаграм\\p{L}*|фейсбук\\p{L}*|social(?: media| networks?)?|socials|instagram|facebook";
const BOTH_ALT = "и двете|двете|both";
const whole = (alternatives: string, flags = "iu") => new RegExp(`(?<![\\p{L}])(?:${alternatives})(?![\\p{L}])`, flags);
/** "no", "without", "не искам" … right before the part (a comma or a full stop in between ends it: "No, a website" is a website). */
const NOT_BEFORE = "без|не(?: искам| искаме| ми трябва| ни трябва| трябва| ща)?|нямам нужда от|no(?: need for)?|not|without|(?:do not|don'?t|dont|does not|doesn'?t) (?:need|want)";
const FILLER = "(?: (?:a|an|the|any|my|our|new|един|една|никакъв|никакви|нов))*";
/** "сайт не ми трябва": the same said after the part. */
const NOT_AFTER = "не (?:ми |ни )?(?:трябва|искам|искаме)";
const negated = (alt: string, flags = "iu") => new RegExp(`(?<![\\p{L}])(?:(?:${NOT_BEFORE})${FILLER} (?:${alt})(?![\\p{L}])|(?:${alt}) ${NOT_AFTER}(?![\\p{L}]))`, flags);
const NO_SITE = negated(SITE_ALT);
const NO_SOCIAL = negated(SOCIAL_ALT);
const NO_BOTH = negated(BOTH_ALT);
const NO_ANY = negated(`${SITE_ALT}|${SOCIAL_ALT}|${BOTH_ALT}`, "giu");
const SITE_WORD = whole(SITE_ALT);
const SOCIAL_WORD = whole(SOCIAL_ALT);
const BOTH_WORD = whole(BOTH_ALT);
const ALL_WORD = whole(`${BOTH_ALT}|всичко|all|everything`);

/**
 * What the words ask for. The part an owner says they do NOT want is left out first: "no site, social media only" is social media,
 * not both, and "no website" alone leaves social media. `loose` also takes a part written inside a longer word ("уебсайтче").
 */
function partIn(t: string, loose: boolean): ChatBuildPart | null {
  const noSite = NO_SITE.test(t);
  const noSocial = NO_SOCIAL.test(t);
  const rest = t.replace(NO_ANY, " ");
  if ((loose ? ALL_WORD : BOTH_WORD).test(rest)) return "both";
  const site = SITE_WORD.test(rest) || (loose && /сайт|website|\bweb\b/.test(rest));
  const social = SOCIAL_WORD.test(rest) || (loose && /социалн|мрежи|инстаграм|фейсбук|social|instagram|facebook/.test(rest));
  if (site && social) return "both";
  if (site) return "site";
  if (social) return "social";
  if (noSite !== noSocial && !NO_BOTH.test(t)) return noSite ? "social" : "site";
  return null;
}

const OWN_SITE_ALT = `${SITE_ALT}|wordpress|word press|уърдпрес|уордпрес|wp|wix|squarespace|shopify`;
/** "свържи", "connect", "link my" …: a request to work with a website that exists. "Link" alone is usually the noun. */
const CONNECT_ALT = "свърж\\p{L}*|свърз\\p{L}*|закач\\p{L}*|connect(?:ing)?|integrate|hook up|link(?= (?:to |up )?(?:my|our|the)(?![\\p{L}]))";
const CONNECT = whole(CONNECT_ALT);
const NOT_CONNECT = whole(`(?:не|no|not|don'?t|without|без)(?: \\p{L}+)? (?:${CONNECT_ALT})`);
const OWN_SITE_WORD = whole(OWN_SITE_ALT);
/** "вече имаме сайт", "I have a website", "we've already got our own site". "Нямам сайт" and "I don't have a website" do not match. */
const HAVE_SITE = new RegExp(
  `(?<![\\p{L}])(?:(?<!(?:да|ако|не) )имам(?:е)?(?: (?:си|вече|един|мой|наш|собствен|готов|стар|съществуващ|направен))*|(?:i|we)(?:'ve| have)(?: already)?(?: got)?(?: (?:a|an|my|our|own|existing|old|working))*|already (?:have|got)(?: (?:a|an|my|our|own))*)(?: (?:wordpress|wp|wix|shopify|squarespace))? (?:${OWN_SITE_ALT})(?![\\p{L}])`,
  "iu",
);
const EXISTING_SITE = whole(`(?:existing|current|съществуващ\\p{L}*|сегашн\\p{L}*) (?:${OWN_SITE_ALT})`);
/** "имам сайт, но искам нов": a new website after all. */
const NEW_SITE = whole("нов|нова|нови|new|another|друг");

/** "my WordPress" is a site that exists; "I want a WordPress website" is one that does not. */
const PLATFORM = whole("wordpress|word press|уърдпрес|уордпрес|wix|squarespace|shopify");
const WANTS = whole("искам|искаме|направи\\p{L}*|трябва|нямам|нямаме|want|need|make|build|create|don'?t|no");

/** Addresses that are not a website Claudia can connect: profiles, chats and maps. */
const NOT_A_SITE = /(^|\.)(instagram\.com|instagr\.am|facebook\.com|fb\.com|fb\.me|m\.me|t\.me|telegram\.me|wa\.me|whatsapp\.com|tiktok\.com|youtube\.com|youtu\.be|goo\.gl|google\.[a-z.]+|linktr\.ee)$/i;
const ADDRESS = /(?<![\p{L}\p{N}@._-])(?:https?:\/\/)?((?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+(?:[a-z]{2,24}|[A-Z]{2,24}|бг|срб|рф)(?![\p{L}\p{N}@-])(?::\d+)?(?:\/[^\s"'„“”«»<>]*)?)/gu;

/** The first website address in a message, as https ("виж moeto-kafene.bg." → "https://moeto-kafene.bg"); null when it has none. An e-mail or a social media profile is not one. */
export function findSiteUrl(text: string): string | null {
  for (const m of text.matchAll(ADDRESS)) {
    let u: URL;
    try {
      u = new URL(`https://${m[1].replace(/[.,;:!?)]+$/, "")}`);
    } catch {
      continue;
    }
    if (NOT_A_SITE.test(u.hostname)) continue;
    const url = `https://${u.host}${u.pathname.replace(/\/+$/, "")}`;
    if (url.length <= 300) return url;
  }
  return null;
}

/**
 * The owner asks, in the middle of the questions, to connect the website they have ("connect my WordPress site: https://…", "свържи
 * сайта ми"). Needs the word for connecting: an address alone may be part of another answer. `name`: asked while the name is open,
 * where "we already have a website" or an address alone also says so (neither is a name).
 */
export function wantsOwnSite(text: string, name = false): boolean {
  const t = bare(text);
  if (CONNECT.test(t) && !NOT_CONNECT.test(t) && (OWN_SITE_WORD.test(t) || findSiteUrl(text) !== null)) return true;
  if (!name) return false;
  return t === "4" || (HAVE_SITE.test(t) && !NEW_SITE.test(t)) || (/^(?:https?:\/\/|www\.)\S+$/i.test(text.trim()) && findSiteUrl(text) !== null);
}

/** "a new website, please", "искам нов сайт": written where the address of the owner's website is asked. */
export function wantsNewSite(text: string): boolean {
  const t = bare(text);
  return NEW_SITE.test(t) && SITE_WORD.test(t) && findSiteUrl(text) === null;
}

/** The answer to "a new website, social media, both, or the website you have": 1 / 2 / 3 / 4 or the words; null when it is none of them. */
export function parsePart(text: string): ChatBuildPart | null {
  const t = bare(text);
  if (/^4(?![\p{L}\p{N}])/u.test(t) || wantsOwnSite(text, true) || (EXISTING_SITE.test(t) && !NEW_SITE.test(t)) || (PLATFORM.test(t) && !WANTS.test(t) && !NEW_SITE.test(t)) || findSiteUrl(text) !== null) return "own";
  if (/^1\b/.test(t)) return "site";
  if (/^2\b/.test(t)) return "social";
  if (/^3\b/.test(t)) return "both";
  return partIn(t, true);
}

const PART_INTENT = /(?<![\p{L}])(?:искам|искаме|всъщност|предпочитам|само|също|смени|промени|нека|actually|i want|we want|i'd like|i would like|instead|rather|only|just|also|as well|change|switch|let's)(?![\p{L}])/iu;

/**
 * A change of mind about "website, social media or both" written where the name is asked: a bare 1 / 2 / 3, or a sentence that says
 * so ("actually I want both", "искам само сайт", "no website"). Stricter than parsePart, because here the words could be a name: it
 * takes a word of intent (or a "no") and a whole word for the part ("Just a Small Café" and "Social Club" are names). null when it is not one.
 */
export function parsePartChange(text: string): ChatBuildPart | null {
  const t = bare(text);
  if (/^[123]$/.test(t)) return parsePart(t);
  if (!PART_INTENT.test(t) && !NO_SITE.test(t) && !NO_SOCIAL.test(t)) return null;
  return partIn(t, false);
}

/** Whether a message has nothing an answer could be made of: no letters or digits (an emoji, "?", "…"), or a single character. */
export function isBlankAnswer(text: string): boolean {
  return (text.match(/[\p{L}\p{N}]/gu) ?? []).length < 2;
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

/** Café, bar or restaurant by the words of a text; null when it has none we know. */
export function findBusinessType(text: string): BusinessType | null {
  if (RESTAURANT.test(text)) return "restaurant";
  if (CAFE.test(text)) return "cafe";
  if (BAR.test(text)) return "bar";
  return null;
}
/** Café, bar or restaurant by the words of the owner's answer; a café when they say nothing we know. */
export function guessBusinessType(text: string): BusinessType {
  return findBusinessType(text) ?? "cafe";
}

/** The first thing in the text that looks like a phone number ("0888 123 456", "+359 2 987 65 43"); "" when there is none. */
export function findPhone(text: string): string {
  const m = /(?<![\w@.])\+?\d[\d\s()./-]{5,}\d/.exec(text);
  if (!m) return "";
  const phone = m[0].replace(/\s+/g, " ").trim();
  return phone.replace(/\D/g, "").length >= 6 && phone.length <= 40 ? phone : "";
}

/**
 * A phone number in a text that was not asked for one (the owner wrote it under another question): only what cannot be anything
 * else, a number that starts with "+" or "0" and has nine digits or more. A street number, a postcode or "8-18" never match.
 */
export function findMobilePhone(text: string): string {
  for (const m of text.matchAll(/(?<![\w@.])\+?\d[\d\s()./-]{5,}\d/g)) {
    const phone = m[0].replace(/\s+/g, " ").trim();
    if (/^(\+|0)/.test(phone) && phone.replace(/\D/g, "").length >= 9 && phone.length <= 40) return phone;
  }
  return "";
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
  ["mon", "понеделни[кц]\\p{L}*|пон|пн|mondays?|mon"],
  ["tue", "вторни[кц]\\p{L}*|втор|вт|tuesdays?|tues|tue"],
  ["wed", "сряда|срядата|среди|ср|wednesdays?|wed"],
  ["thu", "четвъртъ[кц]\\p{L}*|четв|чет|чт|thursdays?|thurs|thur|thu"],
  ["fri", "петъ[кц]\\p{L}*|пет|пт|fridays?|fri"],
  ["sat", "събот\\p{L}*|съб|сб|saturdays?|sat"],
  ["sun", "недел\\p{L}*|нед|нд|sundays?|sun"],
];
const EVERY_DAY = "всеки ден|всички дни|every ?day|daily|all week|7 дни";
const WORK_DAYS = "делни\\p{L}*|работни дни|в работните дни|weekdays?|working days";
const WEEKEND = "уикенд\\p{L}*|събота и неделя|weekends?";
const CLOSED = "почив\\p{L}*|затворен\\p{L}*|не работ\\p{L}*|closed|day off";
/** The days named after these are the closed ones: "every day 11-23 except Mondays", "всеки ден без неделя". */
const EXCEPT = "без|освен|except|but not";
const ALWAYS = "24\\s*/\\s*7|денонощно|non-?stop|нон-?стоп";
const TIME = "(?<oh>\\d{1,2})(?:[:.](?<om>\\d{2}))?\\s*(?<oa>am|pm)?\\s*(?:ч\\.?|часа)?\\s*(?:-|–|—|до|to|till|until)\\s*(?<ch>\\d{1,2})(?:[:.](?<cm>\\d{2}))?(?!\\d)\\s*(?<ca>am|pm)?";
const b = (alternatives: string) => `(?<![\\p{L}\\d])(?:${alternatives})(?![\\p{L}\\d])`;
const TOKEN = new RegExp(
  [
    `(?<always>${ALWAYS})`,
    `(?<time>(?<![\\d:.])${TIME})`,
    `(?<closed>${b(CLOSED)})`,
    `(?<except>${b(EXCEPT)})`,
    `(?<every>${b(EVERY_DAY)})`,
    `(?<weekend>${b(WEEKEND)})`,
    `(?<work>${b(WORK_DAYS)})`,
    ...DAY_WORDS.map(([d, w]) => `(?<${d}>${b(w)})\\.?`),
    "(?<to>-|–|—|(?<![\\p{L}])(?:до|to|through|thru)(?![\\p{L}]))",
    "(?<stop>[;\\n]|\\.(?=\\s|$))",
  ].join("|"),
  "giu",
);

/** Short day names: a dot after one of these belongs to it ("пон.-пет."); a dot after a full name ends the sentence. */
const DAY_ABBR = new Set(["пон", "пн", "втор", "вт", "ср", "четв", "чет", "чт", "пет", "пт", "съб", "сб", "нед", "нд", "mon", "tue", "tues", "wed", "thu", "thur", "thurs", "fri", "sat", "sun"]);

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
    // "Closed on Monday. Tuesday to Sunday 10-22": the dot after a full day name ends the sentence, like the `stop` token.
    const sentenceEnd = day !== undefined && m[0].endsWith(".") && !DAY_ABBR.has((g[day] ?? "").toLowerCase());
    if (g.stop !== undefined) {
      closedAhead = false; // a new sentence: "Closed on Monday. Tuesday to Sunday 10-22"
      rangeFrom = null;
      last = "other";
      continue;
    }
    if (day && closedAhead) {
      // "closed Monday to Wednesday" closes the days between too. A closed day is no longer one of the days that wait for hours.
      const from = last === "to" && rangeFrom ? WEEKDAYS.indexOf(rangeFrom) : -1;
      const to = WEEKDAYS.indexOf(day);
      for (const c of from >= 0 && to >= from ? WEEKDAYS.slice(from, to + 1) : [day]) {
        hours[c] = null;
        pending = pending.filter((x) => x !== c);
      }
      rangeFrom = sentenceEnd ? null : day;
      last = sentenceEnd ? "other" : "day";
      if (sentenceEnd) closedAhead = false;
      continue;
    }
    if (day) {
      if (last === "to" && rangeFrom) {
        const from = WEEKDAYS.indexOf(rangeFrom);
        const to = WEEKDAYS.indexOf(day);
        addDays(to >= from ? WEEKDAYS.slice(from, to + 1) : [...WEEKDAYS.slice(from), ...WEEKDAYS.slice(0, to + 1)]);
      } else addDays([day]);
      rangeFrom = sentenceEnd ? null : day;
      last = sentenceEnd ? "other" : "day";
      continue;
    }
    if (g.to !== undefined) {
      last = last === "day" ? "to" : "other";
      continue;
    }
    rangeFrom = null;
    last = "other";
    const group: Weekday[] | null = g.every !== undefined ? [...WEEKDAYS] : g.work !== undefined ? ["mon", "tue", "wed", "thu", "fri"] : g.weekend !== undefined ? ["sat", "sun"] : null;
    if (group && closedAhead) {
      // "closed on weekends", "всеки ден без уикенда"
      for (const c of group) hours[c] = null;
      pending = pending.filter((x) => !group.includes(x));
      continue;
    }
    if (g.closed === undefined && g.except === undefined) closedAhead = false;
    if (g.except !== undefined) closedAhead = true;
    else if (group) addDays(group);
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

const CURRENCY = "(?:лв\\.?|лева|bgn|€|eur|евро|euro)";
/** A line that ends with a price after some words: "Капучино 3,20", "Espresso - 2.50 лв", "Cappuccino 3". */
const ENDS_WITH_PRICE = new RegExp(`\\p{L}.*?\\d{1,3}(?:[.,]\\d{1,2})?\\s*${CURRENCY}?\\s*[.,;]?\\s*$`, "iu");
/** A price that cannot be a time or a count: it has cents or a currency. */
const CLEAR_PRICE = new RegExp(`(?:\\d[.,]\\d{1,2}\\s*${CURRENCY}?|\\d\\s*${CURRENCY})\\s*[.,;]?\\s*$`, "iu");

/**
 * Whether a message is plainly a typed menu: most of its lines end with a price, and there are two such lines or one whose price
 * has cents or a currency. "we close at 7 on Sundays" and "open until 8" are not; they are read like any other message.
 */
export function looksLikeMenu(text: string): boolean {
  const lines = text.split(/[\n;]+/).map((l) => l.trim()).filter(Boolean);
  const priced = lines.filter((l) => ENDS_WITH_PRICE.test(l));
  if (priced.length === 0 || priced.length * 2 < lines.length) return false;
  return priced.length >= 2 || CLEAR_PRICE.test(priced[0]);
}

/**
 * Whether the words sent with a photo for the menu are dishes with their prices ("Сьомга 20", "Salmon - 20 €"): every line ends
 * with a price. Looser than looksLikeMenu, because the photo and the open question already say what the words are about. A year or
 * another long number is no price ("Нашата тераса 2024").
 */
export function isDishCaption(text: string): boolean {
  const lines = text.split(/[\n;]+/).map((l) => l.trim()).filter(Boolean);
  return lines.length > 0 && lines.length <= 6 && lines.every((l) => ENDS_WITH_PRICE.test(l) && !/\d{4,}\s*[.,;]?\s*$/.test(l));
}

const PRICED = /([^\d\n;]*)(\d{1,3}(?:[.,]\d{1,2})?)\s*(лв\.?|лева|bgn|€|eur|евро|euro)?(?![\d.,]*\d)/giu;
/** A size inside a dish's name ("30cm", "0.5 l", "200 г", "2 бр"): a number with a unit is never the price. */
const SIZE = /\d+(?:[.,]\d+)?\s*(?:cm|см|mm|мм|ml|мл|cl|kg|кг|гр|oz|pcs|pc|бр|l|л|g|г)\.?(?![\p{L}\d])/giu;
/** Stands for a size while the prices of a line are read (no digits, so it stays in the dish's name). */
const SIZE_MARK = "\uE000";

/**
 * Dishes from typed lines: "Капучино 3,20", "Espresso - 2.50 лв", several per line or one per line. A size is part of the name
 * ("Margherita 30cm 12.50", "Water 0.5l 2", and "Бира 0,5 6 лв", where the last number of two is the price). A line without a
 * price names the section for the lines after it ("Кафе:"); dishes before any section go under `fallbackSection`. A section that
 * ends up with no dishes was a dish without a price: it is left out and counted in `unpriced`. Prices in лв are converted to EUR.
 * The name is kept as typed in the language it is in (publishing fills the other language with the same words).
 */
export function parseMenu(text: string, fallbackSection: { bg: string; en: string }): { categories: WizardCategory[]; unpriced: number } {
  const out: WizardCategory[] = [];
  let section: WizardCategory | null = null;
  const sectionNamed = (name: string): WizardCategory => {
    const cyr = /\p{Script=Cyrillic}/u.test(name);
    const c: WizardCategory = { key: newKey(), name_bg: cyr ? name : "", name_en: cyr ? "" : name, items: [] };
    out.push(c);
    return c;
  };
  for (const raw of text.split(/[\n;]+/)) {
    const sizes: string[] = [];
    const line = raw.trim().replace(SIZE, (size) => {
      sizes.push(size);
      return SIZE_MARK;
    });
    if (!line) continue;
    const withSizes = (name: string) => name.replace(/\uE000/g, () => sizes.shift() ?? "");
    const found: { name: string; price: string; n: number; currency: string }[] = [];
    for (const m of line.matchAll(PRICED)) {
      const n = Number(m[2].replace(",", "."));
      const prev = found.at(-1);
      // Two numbers with nothing between them: the first was a size ("Бира 0,5 6 лв"), the second is the price.
      if (prev && /^\s*$/.test(m[1])) {
        prev.name = `${prev.name} ${prev.price}`;
        prev.price = m[2];
        prev.n = n;
        prev.currency = m[3] ?? "";
        continue;
      }
      found.push({ name: m[1].replace(/^[\s,.:•*·–—-]+|[\s,.:–—-]+$/gu, ""), price: m[2], n, currency: m[3] ?? "" });
    }
    const items: WizardItem[] = [];
    for (const f of found) {
      const name = withSizes(f.name).replace(/\s+/g, " ").trim().slice(0, 120);
      if (!name || !/\p{L}/u.test(name) || !Number.isFinite(f.n) || f.n <= 0) continue;
      const eur = /лв|лева|bgn/i.test(f.currency) ? f.n / BGN_PER_EUR : f.n;
      const cyr = /\p{Script=Cyrillic}/u.test(name);
      items.push({ key: newKey(), name_bg: cyr ? name : "", name_en: cyr ? "" : name, desc_bg: "", desc_en: "", price_eur: clampPrice(round2(eur)), allergens: [], image_media_id: null });
    }
    if (items.length === 0) {
      const name = withSizes(line).replace(/[\s:–—-]+$/u, "").slice(0, 80);
      if (/\p{L}/u.test(name) && !/\d/.test(name)) section = sectionNamed(name);
      continue;
    }
    if (!section) {
      section = { key: newKey(), name_bg: fallbackSection.bg, name_en: fallbackSection.en, items: [] };
      out.push(section);
    }
    section.items.push(...items);
  }
  const categories = out.filter((c) => c.items.length > 0);
  return { categories, unpriced: out.length - categories.length };
}

/** The dishes of `parseMenu` alone. */
export function parseMenuText(text: string, fallbackSection: { bg: string; en: string }): WizardCategory[] {
  return parseMenu(text, fallbackSection).categories;
}
