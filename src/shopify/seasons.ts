// src/shopify/seasons.ts
// Pure: the six seasons Claudia prepares a package for, with their dates per country.
import type { Lang } from "../domain/types";

export type SeasonKey = "valentines" | "mothers_day" | "easter" | "halloween" | "black_friday" | "christmas";
export interface Season {
  key: SeasonKey;
  name: Record<Lang, string>;
  /** The day itself, YYYY-MM-DD. */
  date: string;
  /** First and last local day of the promotion. */
  from: string;
  to: string;
  percent: number;
  banner: Record<Lang, string>;
}

const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
export const addDays = (date: string, n: number) => iso(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000);
export const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
/** The nth weekday (0 = Sunday) of a month (1–12). */
function nth(year: number, month: number, weekday: number, n: number): string {
  const first = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  return iso(Date.UTC(year, month - 1, 1 + ((weekday - first + 7) % 7) + (n - 1) * 7));
}

/** Western Easter Sunday (Gregorian computus). */
export function westernEaster(y: number): string {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100;
  const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const n = h + l - 7 * m + 114;
  return iso(Date.UTC(y, Math.floor(n / 31) - 1, (n % 31) + 1));
}
/** Orthodox Easter Sunday in today's calendar (Julian computus + 13 days, right for 1900–2099). */
export function orthodoxEaster(y: number): string {
  const d = (19 * (y % 19) + 15) % 30;
  const e = (2 * (y % 4) + 4 * (y % 7) - d + 34) % 7;
  const n = d + e + 114;
  return iso(Date.UTC(y, Math.floor(n / 31) - 1, (n % 31) + 1 + 13));
}

const ORTHODOX = new Set(["BG", "GR", "CY", "RO", "MD", "RS", "MK", "ME", "UA", "GE"]);
/** Where flowers and gifts for mothers and women go on 8 March. */
const MARCH_8 = new Set(["BG", "RO", "MD", "RS", "MK", "ME", "BA", "AL", "UA", "GE", "AM", "KZ"]);
const MOTHERING_SUNDAY = new Set(["GB", "IE"]);

function seasonsOf(year: number, country: string): Season[] {
  const easter = ORTHODOX.has(country) ? orthodoxEaster(year) : westernEaster(year);
  const march8 = MARCH_8.has(country);
  const mothers = march8 ? `${year}-03-08` : MOTHERING_SUNDAY.has(country) ? addDays(westernEaster(year), -21) : nth(year, 5, 0, 2);
  const friday = addDays(nth(year, 11, 4, 4), 1);
  const before = (key: SeasonKey, name: Record<Lang, string>, date: string, lead: number, percent: number, banner: Record<Lang, string>): Season => ({ key, name, date, from: addDays(date, -lead), to: date, percent, banner });
  return [
    before("valentines", { bg: "Свети Валентин", en: "Valentine's Day" }, `${year}-02-14`, 7, 15, { bg: "За Свети Валентин: -15% на избрани подаръци", en: "Valentine's Day: 15% off selected gifts" }),
    before("mothers_day", march8 ? { bg: "8 март", en: "8 March" } : { bg: "Деня на майката", en: "Mother's Day" }, mothers, 7, 15, march8 ? { bg: "За 8 март: -15% на избрани подаръци", en: "For 8 March: 15% off selected gifts" } : { bg: "За Деня на майката: -15% на избрани подаръци", en: "Mother's Day: 15% off selected gifts" }),
    before("easter", { bg: "Великден", en: "Easter" }, easter, 7, 10, { bg: "Великденски избор: -10%", en: "Easter picks: 10% off" }),
    before("halloween", { bg: "Хелоуин", en: "Halloween" }, `${year}-10-31`, 7, 10, { bg: "Хелоуин: -10% на избрани продукти", en: "Halloween: 10% off selected products" }),
    { key: "black_friday", name: { bg: "Черен петък", en: "Black Friday" }, date: friday, from: friday, to: addDays(friday, 3), percent: 20, banner: { bg: "Черен петък: -20% до понеделник", en: "Black Friday: 20% off until Monday" } },
    { ...before("christmas", { bg: "Коледа", en: "Christmas" }, `${year}-12-25`, 15, 15, { bg: "Коледни подаръци: -15%", en: "Christmas gifts: 15% off" }), to: `${year}-12-20` },
  ];
}

/** The seasons from `today` on, nearest first. A season whose promotion could only start in the past is left out. */
export function upcomingSeasons(today: string, country: string, count = 6): Season[] {
  const year = Number(today.slice(0, 4));
  return [...seasonsOf(year, country), ...seasonsOf(year + 1, country)]
    .filter((s) => s.from >= today)
    .sort((a, b) => a.from.localeCompare(b.from))
    .slice(0, count);
}

/** Proposed from 21 days before the day down to 14, so a missed day or a late connect still gets it, and never twice (`sent`). */
export function seasonToPropose(today: string, country: string, sent: readonly string[]): Season | null {
  return upcomingSeasons(today, country).find((s) => {
    const left = daysBetween(today, s.date);
    return left <= 21 && left >= 14 && !sent.includes(seasonId(s));
  }) ?? null;
}
export const seasonId = (s: Pick<Season, "key" | "date">) => `${s.key}-${s.date.slice(0, 4)}`;
