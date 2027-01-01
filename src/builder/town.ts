// src/builder/town.ts
// Whether an address names its town, without asking a model. The address question asks for "street, number and town", and owners
// often leave the town out ("ул. Шипка 12"): the builder then asks for it once, before the next question (src/builder/flow.ts).
// A wrong "no town" costs the owner one short extra question; a wrong "has a town" leaves the address as it was typed. Pure and
// unit-tested.

/**
 * Towns and resorts of Bulgaria an address is likely to name, in Cyrillic and in their usual Latin spellings. Left out on purpose:
 * towns that share their name with a street found in every town (Левски, Раковски, Гоце Делчев, Стамболийски, Съединение, Елена,
 * Рила). Any town, listed or not, is still found by a marker ("гр. Левски") or as the last part of "street 12, Town".
 */
const TOWNS: readonly string[] = [
  "София", "Пловдив", "Варна", "Бургас", "Русе", "Стара Загора", "Плевен", "Сливен", "Добрич", "Шумен", "Перник", "Хасково", "Ямбол",
  "Пазарджик", "Благоевград", "Велико Търново", "Враца", "Габрово", "Асеновград", "Видин", "Казанлък", "Кюстендил", "Кърджали",
  "Монтана", "Димитровград", "Търговище", "Ловеч", "Силистра", "Дупница", "Разград", "Горна Оряховица", "Свищов", "Петрич", "Смолян",
  "Сандански", "Самоков", "Севлиево", "Карлово", "Велинград", "Нова Загора", "Айтос", "Ботевград", "Пещера", "Харманли", "Карнобат",
  "Свиленград", "Панагюрище", "Чирпан", "Попово", "Радомир", "Първомай", "Нови Искър", "Несебър", "Поморие", "Созопол", "Банско",
  "Разлог", "Балчик", "Каварна", "Царево", "Приморско", "Обзор", "Свети Влас", "Слънчев бряг", "Златни пясъци", "Боровец", "Пампорово",
  "Копривщица", "Трявна", "Дряново", "Божурище", "Костинброд", "Ихтиман", "Костенец", "Берковица", "Белоградчик", "Мездра",
  "Бяла Слатина", "Козлодуй", "Червен бряг", "Павликени", "Лясковец", "Хисаря", "Калофер", "Златоград", "Чепеларе", "Ивайловград",
  "Тополовград", "Елхово", "Девня", "Провадия", "Нови пазар", "Исперих", "Тутракан", "Дулово", "Тервел", "Шабла", "Банкя", "Правец",
  "Етрополе", "Тетевен", "Луковит", "Априлци", "Момчилград", "Крумовград", "Рудозем", "Кресна", "Симитли", "Якоруда", "Добринище",
  "Сапарева баня", "Бобов дол", "Брезник", "Годеч", "Своге", "Сливница", "Драгоман", "Ахтопол", "Китен", "Равда", "Свети Константин",
  "Sofia", "Sofiya", "Plovdiv", "Varna", "Burgas", "Bourgas", "Ruse", "Rousse", "Stara Zagora", "Pleven", "Sliven", "Dobrich", "Shumen",
  "Pernik", "Haskovo", "Yambol", "Pazardzhik", "Pazardjik", "Blagoevgrad", "Veliko Tarnovo", "Veliko Turnovo", "Vratsa", "Gabrovo",
  "Asenovgrad", "Vidin", "Kazanlak", "Kazanluk", "Kyustendil", "Kardzhali", "Kardjali", "Montana", "Dimitrovgrad", "Targovishte",
  "Lovech", "Silistra", "Dupnitsa", "Razgrad", "Gorna Oryahovitsa", "Svishtov", "Petrich", "Smolyan", "Sandanski", "Samokov", "Sevlievo",
  "Karlovo", "Velingrad", "Nova Zagora", "Aytos", "Botevgrad", "Peshtera", "Harmanli", "Karnobat", "Svilengrad", "Panagyurishte",
  "Chirpan", "Popovo", "Radomir", "Parvomay", "Novi Iskar", "Nesebar", "Nessebar", "Pomorie", "Sozopol", "Bansko", "Razlog", "Balchik",
  "Kavarna", "Tsarevo", "Primorsko", "Obzor", "Sveti Vlas", "Sunny Beach", "Slanchev Bryag", "Golden Sands", "Zlatni Pyasatsi",
  "Borovets", "Pamporovo", "Koprivshtitsa", "Tryavna", "Dryanovo", "Bozhurishte", "Kostinbrod", "Ihtiman", "Kostenets", "Berkovitsa",
  "Belogradchik", "Mezdra", "Byala Slatina", "Kozloduy", "Cherven Bryag", "Pavlikeni", "Lyaskovets", "Hisarya", "Hisar", "Kalofer",
  "Zlatograd", "Chepelare", "Ivaylovgrad", "Topolovgrad", "Elhovo", "Devnya", "Provadia", "Novi Pazar", "Isperih", "Tutrakan", "Dulovo",
  "Tervel", "Shabla", "Bankya", "Pravets", "Etropole", "Teteven", "Lukovit", "Apriltsi", "Momchilgrad", "Krumovgrad", "Rudozem",
  "Kresna", "Simitli", "Yakoruda", "Dobrinishte", "Sapareva Banya", "Bobov Dol", "Breznik", "Godech", "Svoge", "Slivnitsa", "Dragoman",
  "Ahtopol", "Kiten", "Ravda",
];

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "\\s+");
/** Longest first, so "Нова Загора" is not read as nothing and "Стара Загора" is one town. */
const TOWN = new RegExp(`(?<![\\p{L}\\p{N}])(?:${[...TOWNS].sort((a, b) => b.length - a.length).map(escape).join("|")})(?![\\p{L}\\p{N}])`, "giu");
/** "гр. Левски", "град Елена", "с. Баня", "село Рибарица", "gr. Bansko", "village of …": the address says which town itself. */
const TOWN_MARK = /(?<![\p{L}\p{N}])(?:[Гг]р\.|[Гг]рад|с\.|[Сс]ело|[Gg]r\.|[Gg]rad|[Ss]elo|[Tt]own of|[Cc]ity of|[Vv]illage(?: of)?)\s*\p{Lu}/u;
/** What comes before a street's name in a Bulgarian address: a town's name between it and the house number is the street's name. */
const STREET_BEFORE = /(?<![\p{L}\p{N}])(?:ул\.?|улица|бул\.?|булевард|пл\.?|площад|ж\.?\s?к\.?|кв\.?|квартал|ul\.?|ulitsa|ulica|bul\.?|bulevard|blvd\.?|boulevard|pl\.?|ploshtad|zh\.?\s?k\.?|kv\.?)(?![\p{L}\p{N}])/giu;
/** What comes after a street's name in an English address ("12 Sofia Street"). */
const STREET_AFTER = /^\s*(?:street|str\.?|st\.?|avenue|ave\.?|road|rd\.?|boulevard|blvd\.?|square|sq\.?|lane|ln\.?)(?![\p{L}\p{N}])/iu;
/** The last part of an address that is words only and still no town: a neighbourhood, a floor, a way to find the place, the country. */
const NOT_A_TOWN =
  /^(?:ул|улица|бул|булевард|пл|площад|кв|квартал|ж\.?\s?к|бл|блок|вх|вход|ет|етаж|ап|офис|магазин|партер|мол|до|срещу|зад|пред|над|под|в|във|на|при|около|близо|ъгъла|центъра|център|ul|ulitsa|bul|blvd|kv|zh\.?\s?k|bl|vh|et|ap|floor|fl|apt|office|shop|entrance|unit|suite|near|next|opposite|behind|above|below|in|at|by|the|ground|corner|center|centre|downtown|mall)(?![\p{L}\p{N}])/iu;
const COUNTRY = /^(?:българия|bulgaria|bg|р\.?\s?българия)$/iu;
/** Words only (letters, spaces, a dot, an apostrophe or a hyphen), 3 to 40 characters, at most three of them. */
const WORDS_ONLY = /^\p{L}[\p{L} .'’-]{1,38}\p{L}\.?$/u;

function parts(address: string): string[] {
  return address
    .split(/[,;\n]+/)
    .map((p) => p.trim())
    .filter(Boolean);
}

/** A listed town in this part of the address that is not the name of a street ("ул. Варна 5", "12 Sofia Street"). */
function listedTown(part: string): string | null {
  for (const m of part.matchAll(TOWN)) {
    const before = part.slice(0, m.index);
    const after = part.slice(m.index + m[0].length);
    const marks = [...before.matchAll(STREET_BEFORE)];
    const mark = marks.at(-1);
    const streetName = mark !== undefined && !/\d/.test(before.slice(mark.index + mark[0].length));
    if (!streetName && !STREET_AFTER.test(after)) return m[0];
  }
  return null;
}

/** The listed town an address names, as it is written there ("ул. Шипка 12, София" → "София"); null when it names none we know. The last one wins: the town closes an address. */
export function townIn(address: string): string | null {
  return parts(address).reverse().map(listedTown).find((t) => t !== null) ?? null;
}

/**
 * Whether an address says which town it is in: a marker ("гр. Елена", "с. Баня"), a listed town that is not a street's name, a postal
 * code with a name ("5370 Дряново"), or a last part that is words only ("ул. Пирин 5, Горна Малина"). "ул. Шипка 12",
 * "бул. Витоша 15, ет. 2" and "ул. Шипка 12, кв. Лозенец" name none.
 */
export function namesTown(address: string): boolean {
  if (TOWN_MARK.test(address)) return true;
  const all = parts(address);
  if (all.some((p) => listedTown(p) !== null)) return true;
  const tail = all.filter((p) => !COUNTRY.test(p));
  if (tail.length < 2) return false;
  // "…, 5370 Дряново" and "…, Дряново 5370": a postal code next to a name is the town.
  if (tail.slice(1).some((p) => /^\d{4}\s+\p{L}[\p{L} .'’-]+$/u.test(p) || /^\p{L}[\p{L} .'’-]+\s+\d{4}$/u.test(p))) return true;
  const last = tail.at(-1) as string;
  return WORDS_ONLY.test(last) && last.split(/\s+/).length <= 3 && !NOT_A_TOWN.test(last);
}

/** Longest reply that is still taken for a town; longer words go the way of any other message. */
const TOWN_MAX = 60;

/** The owner's reply to "which town?", tidied: "в София." → "София". null when it is no town (empty, a paragraph, several lines). */
export function cleanTown(text: string): string | null {
  const t = text
    .trim()
    .replace(/^[\s„“"'«»(]+|[\s.!…„“"'«»)]+$/gu, "")
    .replace(/^(?:в|във|in)\s+/iu, "")
    .replace(/[ \t]+/g, " ")
    .trim();
  if (t.length < 2 || t.length > TOWN_MAX || /\n/.test(t) || t.split(" ").length > 6) return null;
  return (t.match(/\p{L}/gu) ?? []).length >= 2 ? t : null;
}

/**
 * The address with the town the owner named for it. A reply that is a whole address ("ул. Шипка 12, София") takes the place of the
 * first one; a town the address already holds is not added twice.
 */
export function withTown(address: string, town: string, max: number): string {
  const a = address.trim().replace(/[\s,;]+$/u, "");
  if (/\d/.test(town) && namesTown(town) && parts(town).length >= 2) return town.slice(0, max);
  if (a.toLowerCase().includes(town.toLowerCase())) return a.slice(0, max);
  return `${a}, ${town}`.slice(0, max);
}
