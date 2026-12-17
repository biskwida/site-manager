// src/social/post-ideas/calendar.ts
// The Bulgarian calendar a café or restaurant posts about: national holidays, the big name days (имен ден, celebrated like a
// birthday, so "Честит имен ден на всички Николаи" is a classic post), folk traditions and a few fun days that suit a café.
// Fixed dates plus the movable feasts around Orthodox Easter. Pure: no clock, no zone (dates are local YYYY-MM-DD strings).

export type CalendarKind = "holiday" | "name_day" | "tradition" | "fun";

export interface CalendarEvent {
  /** Local date, YYYY-MM-DD. */
  date: string;
  kind: CalendarKind;
  bg: string;
  en: string;
  /** Name days: the names that celebrate (Bulgarian). */
  names?: string[];
}

type Entry = Omit<CalendarEvent, "date">;

/** Fixed-date entries by MM-DD. */
const FIXED: Record<string, Entry[]> = {
  "01-01": [
    { kind: "holiday", bg: "Нова година", en: "New Year's Day" },
    { kind: "name_day", bg: "Васильовден", en: "St Basil's Day", names: ["Васил", "Василка"] },
  ],
  "01-06": [{ kind: "name_day", bg: "Йордановден (Богоявление)", en: "Epiphany (Yordanovden)", names: ["Йордан", "Йорданка", "Богдан", "Богдана"] }],
  "01-07": [{ kind: "name_day", bg: "Ивановден", en: "St John's Day (Ivanovden)", names: ["Иван", "Иванка", "Йоан", "Ваня"] }],
  "01-17": [{ kind: "name_day", bg: "Антоновден", en: "St Anthony's Day", names: ["Антон", "Антония", "Тони"] }],
  "01-18": [{ kind: "name_day", bg: "Атанасовден", en: "St Athanasius' Day", names: ["Атанас", "Атанаска", "Наско"] }],
  "02-01": [{ kind: "tradition", bg: "Трифон Зарезан, денят на лозаря", en: "Trifon Zarezan, the winegrowers' day", names: ["Трифон"] }],
  "02-14": [{ kind: "fun", bg: "Свети Валентин", en: "Valentine's Day" }],
  "03-01": [{ kind: "tradition", bg: "Баба Марта (мартеници)", en: "Baba Marta (martenitsi)" }],
  "03-03": [{ kind: "holiday", bg: "Ден на Освобождението на България", en: "Bulgaria's Liberation Day" }],
  "03-08": [{ kind: "fun", bg: "Международен ден на жената", en: "International Women's Day" }],
  "03-25": [{ kind: "name_day", bg: "Благовещение", en: "Annunciation", names: ["Благовест", "Блага", "Благовеста", "Евангелина"] }],
  "04-01": [{ kind: "fun", bg: "Първи април, денят на шегата", en: "April Fools' Day" }],
  "05-01": [{ kind: "holiday", bg: "Ден на труда", en: "Labour Day" }],
  "05-06": [{ kind: "holiday", bg: "Гергьовден", en: "St George's Day", names: ["Георги", "Гергана", "Галя", "Гошо"] }],
  "05-11": [{ kind: "name_day", bg: "Св. св. Кирил и Методий", en: "Sts Cyril and Methodius", names: ["Кирил", "Методий"] }],
  "05-21": [{ kind: "name_day", bg: "Св. св. Константин и Елена", en: "Sts Constantine and Helena", names: ["Константин", "Костадин", "Елена", "Елин"] }],
  "05-24": [{ kind: "holiday", bg: "Ден на българската просвета и култура и славянската писменост", en: "Day of Bulgarian Education, Culture and the Slavic Script" }],
  "06-01": [{ kind: "fun", bg: "Ден на детето", en: "Children's Day" }],
  "06-24": [{ kind: "name_day", bg: "Еньовден", en: "Midsummer (Enyovden)", names: ["Еньо", "Енчо", "Яна"] }],
  "06-29": [{ kind: "name_day", bg: "Петровден", en: "Sts Peter and Paul", names: ["Петър", "Петя", "Павел", "Павлина"] }],
  "07-20": [{ kind: "name_day", bg: "Илинден", en: "St Elijah's Day", names: ["Илия", "Илиян", "Илияна"] }],
  "08-15": [{ kind: "name_day", bg: "Голяма Богородица", en: "Assumption of Mary", names: ["Мария", "Мариана", "Мара", "Марио"] }],
  "09-06": [{ kind: "holiday", bg: "Ден на Съединението", en: "Unification Day" }],
  "09-14": [{ kind: "name_day", bg: "Кръстовден", en: "Holy Cross Day", names: ["Кръстьо", "Кръстина"] }],
  "09-15": [{ kind: "tradition", bg: "Първи учебен ден", en: "First day of school" }],
  "09-17": [{ kind: "name_day", bg: "Света София, Вяра, Надежда и Любов", en: "Sts Sophia, Faith, Hope and Love", names: ["София", "Вяра", "Надежда", "Любов", "Люба"] }],
  "09-22": [{ kind: "holiday", bg: "Ден на Независимостта", en: "Independence Day" }],
  "10-01": [{ kind: "fun", bg: "Международен ден на кафето", en: "International Coffee Day" }],
  "10-14": [{ kind: "name_day", bg: "Петковден", en: "St Paraskeva's Day", names: ["Петко", "Петкана", "Параскева"] }],
  "10-26": [{ kind: "name_day", bg: "Димитровден", en: "St Demetrius' Day", names: ["Димитър", "Димитрина", "Митко", "Деметра"] }],
  "10-31": [{ kind: "fun", bg: "Хелоуин", en: "Halloween" }],
  "11-01": [{ kind: "holiday", bg: "Ден на народните будители", en: "Day of the National Awakeners" }],
  "11-08": [{ kind: "name_day", bg: "Архангеловден", en: "Archangels' Day", names: ["Михаил", "Михаела", "Ангел", "Ангелина", "Гаврил", "Рафаел"] }],
  "11-30": [{ kind: "name_day", bg: "Андреевден", en: "St Andrew's Day", names: ["Андрей", "Андреа", "Андрея"] }],
  "12-04": [{ kind: "name_day", bg: "Варвара", en: "St Barbara's Day", names: ["Варвара"] }],
  "12-06": [{ kind: "name_day", bg: "Никулден", en: "St Nicholas' Day", names: ["Никола", "Николай", "Николина", "Нина"] }],
  "12-20": [{ kind: "tradition", bg: "Игнажден", en: "Ignazhden", names: ["Игнат"] }],
  "12-24": [{ kind: "tradition", bg: "Бъдни вечер", en: "Christmas Eve" }],
  "12-25": [{ kind: "holiday", bg: "Коледа", en: "Christmas", names: ["Христо", "Христина", "Кристиан"] }],
  "12-26": [{ kind: "holiday", bg: "Втори ден на Коледа", en: "Second day of Christmas" }],
  "12-27": [{ kind: "name_day", bg: "Стефановден", en: "St Stephen's Day", names: ["Стефан", "Стефка", "Стефания", "Венцислав"] }],
  "12-31": [{ kind: "tradition", bg: "Новогодишна нощ", en: "New Year's Eve" }],
};

/** Orthodox Easter Sunday (Gregorian date) for 1900–2099: the Julian computus (Meeus) plus 13 days. */
export function orthodoxEaster(year: number): string {
  const a = year % 4;
  const b = year % 7;
  const c = year % 19;
  const d = (19 * c + 15) % 30;
  const e = (2 * a + 4 * b - d + 34) % 7;
  const month = Math.floor((d + e + 114) / 31);
  const day = ((d + e + 114) % 31) + 1;
  return addDays(`${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`, 13);
}

/** The feasts that move with Easter, by their offset in days from Easter Sunday. */
const MOVABLE: [number, Entry][] = [
  [-49, { kind: "tradition", bg: "Сирни заговезни (Прошка)", en: "Forgiveness Sunday (Sirni Zagovezni)" }],
  [-43, { kind: "name_day", bg: "Тодоровден", en: "St Theodore's Day (Todorovden)", names: ["Тодор", "Теодора", "Божидар"] }],
  [-8, { kind: "name_day", bg: "Лазаровден", en: "Lazarus Saturday", names: ["Лазар"] }],
  [-7, { kind: "name_day", bg: "Цветница", en: "Palm Sunday (Tsvetnitsa)", names: ["Цветан", "Цветелина", "Лиляна", "Роза", "Виолета", "Здравко", "Невена", "Теменуга"] }],
  [-2, { kind: "holiday", bg: "Разпети петък", en: "Good Friday" }],
  [0, { kind: "holiday", bg: "Великден", en: "Easter" }],
  [1, { kind: "holiday", bg: "Втори ден на Великден", en: "Easter Monday" }],
];

/** YYYY-MM-DD plus n days (calendar arithmetic in UTC, no zone involved). */
export function addDays(date: string, n: number): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** Every event on one local date. */
export function eventsOn(date: string): CalendarEvent[] {
  const year = Number(date.slice(0, 4));
  const out: CalendarEvent[] = (FIXED[date.slice(5)] ?? []).map((e) => ({ ...e, date }));
  const easter = orthodoxEaster(year);
  for (const [offset, e] of MOVABLE) if (addDays(easter, offset) === date) out.push({ ...e, date });
  return out;
}

/** The events from `from` (inclusive) over the next `days` days, in date order. */
export function upcomingEvents(from: string, days: number): CalendarEvent[] {
  const out: CalendarEvent[] = [];
  for (let i = 0; i < days; i++) out.push(...eventsOn(addDays(from, i)));
  return out;
}

/** The season of a local date (northern hemisphere, by month). */
export function seasonOf(date: string): "winter" | "spring" | "summer" | "autumn" {
  const m = Number(date.slice(5, 7));
  return m === 12 || m <= 2 ? "winter" : m <= 5 ? "spring" : m <= 8 ? "summer" : "autumn";
}
