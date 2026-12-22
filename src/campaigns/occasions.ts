// src/campaigns/occasions.ts
// The dates worth a campaign for a place that sells food and drink, and when to bring them up. Pure: local YYYY-MM-DD strings, no clock.
// A date that suits another kind of business is one more row here (its types and, if it needs more notice, its own lead).
import type { BusinessType } from "../domain/types";
import { addDays, orthodoxEaster } from "../social/post-ideas/calendar";

export interface Occasion {
  key: string;
  bg: string;
  en: string;
  /** A major date is worth holding a minor one back for. */
  major: boolean;
  types: readonly BusinessType[];
  /** Celebrated in Bulgaria (or on another day elsewhere): only for venues in that zone. */
  bulgarian: boolean;
  /** First and last day of the campaign in a given year, both inclusive. */
  run: (year: number) => [string, string];
}

export interface Occurrence {
  occasion: Occasion;
  year: number;
  starts_on: string;
  ends_on: string;
}

/** A campaign is proposed from this many days before it starts… */
export const LEAD_DAYS = 21;
/** …until this many days before: later there is no time for the posts. */
export const LAST_CALL_DAYS = 7;
/** At most one proposal per venue in this many days. */
export const PROPOSAL_GAP_DAYS = 14;

const ALL: readonly BusinessType[] = ["cafe", "bar", "restaurant"];
const days = (from: string, to: string) => (y: number): [string, string] => [`${y}-${from}`, `${y}-${to}`];

export const OCCASIONS: readonly Occasion[] = [
  { key: "ivanovden", bg: "Ивановден", en: "St John's Day (Ivanovden)", major: false, types: ALL, bulgarian: true, run: days("01-07", "01-07") },
  { key: "trifon-zarezan", bg: "Трифон Зарезан", en: "Trifon Zarezan, the winegrowers' day", major: false, types: ["bar", "restaurant"], bulgarian: true, run: days("02-01", "02-01") },
  { key: "valentines", bg: "Свети Валентин", en: "Valentine's Day", major: true, types: ALL, bulgarian: false, run: days("02-10", "02-14") },
  { key: "baba-marta", bg: "Баба Марта", en: "Baba Marta", major: false, types: ["cafe"], bulgarian: true, run: days("03-01", "03-01") },
  { key: "womens-day", bg: "8 март", en: "International Women's Day", major: true, types: ALL, bulgarian: true, run: days("03-06", "03-08") },
  { key: "easter", bg: "Великден", en: "Easter", major: true, types: ["cafe", "restaurant"], bulgarian: true, run: (y) => [addDays(orthodoxEaster(y), -6), addDays(orthodoxEaster(y), 1)] },
  { key: "gergyovden", bg: "Гергьовден", en: "St George's Day (Gergyovden)", major: false, types: ["restaurant"], bulgarian: true, run: days("05-06", "05-06") },
  { key: "childrens-day", bg: "Ден на детето", en: "Children's Day", major: false, types: ["cafe", "restaurant"], bulgarian: true, run: days("06-01", "06-01") },
  { key: "back-to-school", bg: "Първи учебен ден", en: "First day of school", major: false, types: ["cafe"], bulgarian: true, run: days("09-13", "09-15") },
  { key: "coffee-day", bg: "Международен ден на кафето", en: "International Coffee Day", major: false, types: ["cafe"], bulgarian: false, run: days("10-01", "10-01") },
  { key: "halloween", bg: "Хелоуин", en: "Halloween", major: false, types: ["bar"], bulgarian: false, run: days("10-30", "10-31") },
  { key: "nikulden", bg: "Никулден", en: "St Nicholas' Day (Nikulden)", major: true, types: ["restaurant"], bulgarian: true, run: days("12-04", "12-06") },
  { key: "christmas", bg: "Коледа", en: "Christmas", major: true, types: ALL, bulgarian: false, run: days("12-14", "12-24") },
  { key: "new-year", bg: "Нова година", en: "New Year's Eve", major: false, types: ["bar", "restaurant"], bulgarian: false, run: days("12-27", "12-31") },
];

export function occasionByKey(key: string): Occasion | null {
  return OCCASIONS.find((o) => o.key === key) ?? null;
}

/** The venue's campaign dates that start within `within` days from `today` (today included), soonest first. */
export function upcomingOccasions(venue: { business_type: BusinessType; tz: string }, today: string, within: number): Occurrence[] {
  const until = addDays(today, within);
  const year = Number(today.slice(0, 4));
  const out: Occurrence[] = [];
  for (const occasion of OCCASIONS) {
    if (!occasion.types.includes(venue.business_type) || (occasion.bulgarian && venue.tz !== "Europe/Sofia")) continue;
    for (const y of [year, year + 1]) {
      const [starts_on, ends_on] = occasion.run(y);
      if (starts_on >= today && starts_on <= until) out.push({ occasion, year: y, starts_on, ends_on });
    }
  }
  return out.sort((a, b) => a.starts_on.localeCompare(b.starts_on));
}

/**
 * The date to bring up today, or null: its window is open and it was not brought up yet (`done`). A major date goes first, and a
 * minor one waits when a major window opens within PROPOSAL_GAP_DAYS: proposing it now would use up the major one's turn.
 */
export function occasionToPropose(venue: { business_type: BusinessType; tz: string }, today: string, done: (o: Occurrence) => boolean): Occurrence | null {
  const ahead = upcomingOccasions(venue, today, LEAD_DAYS + PROPOSAL_GAP_DAYS).filter((o) => !done(o));
  const open = ahead.filter((o) => addDays(today, LEAD_DAYS) >= o.starts_on && addDays(today, LAST_CALL_DAYS) <= o.starts_on);
  const major = open.find((o) => o.occasion.major);
  if (major) return major;
  const opensSoon = ahead.some((o) => o.occasion.major && o.starts_on > addDays(today, LEAD_DAYS));
  return opensSoon ? null : (open[0] ?? null);
}
