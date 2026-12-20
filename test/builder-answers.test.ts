// test/builder-answers.test.ts
import { describe, expect, it } from "vitest";
import { cleanName, findInstagram, findPhone, guessBusinessType, isDone, isSkip, parseHoursText, parseMenuText, parsePart } from "@/src/builder/answers";
import { isValidHours } from "@/src/domain/hours";
import { WEEKDAYS } from "@/src/domain/types";

const day = (open: string, close: string) => ({ open, close });
const all = (v: ReturnType<typeof day> | null) => Object.fromEntries(WEEKDAYS.map((d) => [d, v]));

describe("the builder's fixed words", () => {
  it("knows skip and done in both languages, with the punctuation people add", () => {
    for (const t of ["пропусни", "Пропусни.", "/skip", "skip", "няма", "Не", "-", "по-късно", "none"]) expect(isSkip(t), t).toBe(true);
    for (const t of ["готово", "Готово!", "done", "/done", "това е всичко", "That's all", "ок"]) expect(isDone(t), t).toBe(true);
    for (const t of ["Кафене Не", "готово ли е", "пропусни въпроса за адреса", "ул. Раковски 5"]) {
      expect(isSkip(t), t).toBe(false);
      expect(isDone(t), t).toBe(false);
    }
  });
  it("reads website, social media or both from a number or from words", () => {
    expect(parsePart("1")).toBe("site");
    expect(parsePart("2.")).toBe("social");
    expect(parsePart("3)")).toBe("both");
    expect(parsePart("Сайт")).toBe("site");
    expect(parsePart("само Instagram")).toBe("social");
    expect(parsePart("и двете")).toBe("both");
    expect(parsePart("website and social media")).toBe("both");
    expect(parsePart("не знам")).toBeNull();
  });
  it("accepts a name of 2 to 80 characters and removes the quotes around it", () => {
    expect(cleanName("  „Кафене  Ъгъла“ ")).toBe("Кафене Ъгъла");
    expect(cleanName("COFFIQUE")).toBe("COFFIQUE");
    expect(cleanName("A")).toBeNull();
    expect(cleanName("...")).toBeNull();
    expect(cleanName("/start")).toBeNull();
    expect(cleanName("x".repeat(81))).toBeNull();
  });
});

describe("the builder's fallback readers", () => {
  it("places a venue as a café, a bar or a restaurant by its words", () => {
    expect(guessBusinessType("кафене")).toBe("cafe");
    expect(guessBusinessType("пекарна")).toBe("cafe");
    expect(guessBusinessType("коктейл бар")).toBe("bar");
    expect(guessBusinessType("Wine bar")).toBe("bar");
    expect(guessBusinessType("ресторант и бар")).toBe("restaurant");
    expect(guessBusinessType("механа")).toBe("restaurant");
    expect(guessBusinessType("barbecue place")).toBe("cafe"); // "bar" inside a word is not a bar
    expect(guessBusinessType("")).toBe("cafe");
  });
  it("finds a phone number and an Instagram handle in one answer", () => {
    expect(findPhone("0888 123 456, @coffique")).toBe("0888 123 456");
    expect(findInstagram("0888 123 456, @coffique")).toBe("coffique");
    expect(findPhone("+359 2 987 65 43 инстаграм: coffique.sofia")).toBe("+359 2 987 65 43");
    expect(findInstagram("+359 2 987 65 43 инстаграм: coffique.sofia")).toBe("coffique.sofia");
    expect(findInstagram("https://instagram.com/my.place/")).toBe("my.place");
    expect(findPhone("нямаме")).toBe("");
    expect(findInstagram("нямаме")).toBe("");
    expect(findInstagram("пишете на office@example.com")).toBe(""); // an email address is not a handle
  });
  it("reads opening hours in Bulgarian and English", () => {
    expect(parseHoursText("пон-пет 8-18, събота 9-14, неделя почивен ден")).toEqual({ ...all(day("08:00", "18:00")), sat: day("09:00", "14:00"), sun: null });
    expect(parseHoursText("every day 9am to 10pm")).toEqual(all(day("09:00", "22:00")));
    expect(parseHoursText("8:30-17:00")).toEqual(all(day("08:30", "17:00")));
    expect(parseHoursText("Работим от 8 до 18 часа всеки ден")).toEqual(all(day("08:00", "18:00")));
    expect(parseHoursText("от понеделник до петък от 9 до 18")).toEqual({ ...all(day("09:00", "18:00")), sat: null, sun: null });
    expect(parseHoursText("Mon to Fri 9 to 5, weekend 10-4")).toEqual({ ...all(day("09:00", "17:00")), sat: day("10:00", "16:00"), sun: day("10:00", "16:00") });
    expect(parseHoursText("пон.-пет. 7:30 - 19:00; съб. и нед. 9-17")).toEqual({ ...all(day("07:30", "19:00")), sat: day("09:00", "17:00"), sun: day("09:00", "17:00") });
    expect(parseHoursText("делнични дни 8-20, уикенд 10-18")).toEqual({ ...all(day("08:00", "20:00")), sat: day("10:00", "18:00"), sun: day("10:00", "18:00") });
    expect(parseHoursText("почивен ден: неделя, иначе 10 до 22")).toEqual({ ...all(day("10:00", "22:00")), sun: null });
  });
  it("ends a day at 23:59 when the place closes at or after midnight", () => {
    expect(parseHoursText("вт-нед 18-02")).toEqual({ ...all(day("18:00", "23:59")), mon: null });
    expect(parseHoursText("8-24")).toEqual(all(day("08:00", "23:59")));
    expect(parseHoursText("24/7")).toEqual(all(day("00:00", "23:59")));
    expect(parseHoursText("денонощно")).toEqual(all(day("00:00", "23:59")));
  });
  it("returns null when no hours can be read, and only ever valid hours", () => {
    for (const t of ["не знам", "", "0888-123-456", "зависи от деня", "25-99"]) expect(parseHoursText(t), t).toBeNull();
    for (const t of ["пон-пет 8-18", "9-5", "18-02", "every day 9am to 10pm", "12-12", "събота 10-14"]) expect(isValidHours(parseHoursText(t)), t).toBe(true);
  });
  it("reads typed dishes with prices, sections and лв", () => {
    const menu = parseMenuText("Кафе:\nКапучино 3,20\nЕспресо - 2.50 лв\nЗакуски\nБаница 4 лв, Кроасан 2,80 €\nFlat white 3.5", { bg: "Меню", en: "Menu" });
    expect(menu.map((c) => [c.name_bg, c.items.map((i) => [i.name_bg || i.name_en, i.price_eur])])).toEqual([
      ["Кафе", [["Капучино", 3.2], ["Еспресо", 1.28]]],
      ["Закуски", [["Баница", 2.05], ["Кроасан", 2.8], ["Flat white", 3.5]]],
    ]);
    expect(menu[1].items[2]).toMatchObject({ name_bg: "", name_en: "Flat white" }); // kept in the language it was typed in
    expect(new Set(menu.flatMap((c) => [c.key, ...c.items.map((i) => i.key)])).size).toBe(7); // every key is its own
  });
  it("puts dishes typed without a section under the fallback one and ignores lines that are not dishes", () => {
    const menu = parseMenuText("Капучино 3,20; Еспресо 2,50\nвсичко е домашно", { bg: "Меню", en: "Menu" });
    expect(menu).toHaveLength(1);
    expect(menu[0]).toMatchObject({ name_bg: "Меню", name_en: "Menu" });
    expect(menu[0].items.map((i) => i.name_bg)).toEqual(["Капучино", "Еспресо"]);
    expect(parseMenuText("нямаме меню още", { bg: "Меню", en: "Menu" })).toEqual([]);
    expect(parseMenuText("", { bg: "Меню", en: "Menu" })).toEqual([]);
  });
});
