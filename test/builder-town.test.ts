// test/builder-town.test.ts — whether an address names its town (src/builder/town.ts): the check behind "Which town is the address
// in?" of the chat builder, and the helpers that tidy the owner's reply and add it to the address.
import { describe, expect, it } from "vitest";
import { cleanTown, namesTown, withTown } from "@/src/builder/town";

describe("namesTown", () => {
  it("finds a listed town, in Cyrillic or Latin letters, with or without a comma", () => {
    for (const a of ["ул. Раковски 5, София", "ul. Shipka 12 Sofia", "ул. Пирин 5, Банско", "бул. Цар Борис III 5 Варна", "Sofia", "Шипка 12, София, България", "бул. Александър Стамболийски 100, София", "ул. Шипка 5 в Стара Загора"]) {
      expect(namesTown(a), a).toBe(true);
    }
  });
  it("finds a town that is not listed: by its marker, as the last part after the street, or next to a postal code", () => {
    for (const a of ["гр. Левски, ул. Христо Ботев 4", "с. Баня, ул. Първа 3", "ул. Васил Левски 3, Горна Малина", "ул. Шипка 12, 5641 Орешак", "12 High St, London", "ул. Първа 7, село Рибарица", "Град Елена, ул. Стара 2"]) {
      expect(namesTown(a), a).toBe(true);
    }
  });
  it("finds none in a street alone, a floor, a neighbourhood, a way to find the place or the country", () => {
    for (const a of ["ул. Шипка 12", "12 Shipka St", "Vitosha 12", "бул. Витоша 15, ет. 2", "ул. Шипка 12, кв. Лозенец", "ж.к. Младост 1, бл. 5", "ул. Иван Вазов 5, до пощата", "ул. Шипка 12, България", "ул. Шипка 12, в центъра", "бул. България 58", "ул. Георги Раковски 5", "ул. Шипка 12, партер"]) {
      expect(namesTown(a), a).toBe(false);
    }
  });
  it("does not take a street named after a town for the town", () => {
    for (const a of ["ул. Варна 5", "ул. Стара Загора 3", "бул. Русе 12, ет. 1", "12 Sofia Street", "кв. Банско 4"]) {
      expect(namesTown(a), a).toBe(false);
    }
    expect(namesTown("ул. Варна 5, Бургас")).toBe(true);
    expect(namesTown("12 Sofia Street, Plovdiv")).toBe(true);
  });
});

describe("cleanTown", () => {
  it("tidies the reply", () => {
    expect(cleanTown("София")).toBe("София");
    expect(cleanTown("  в София. ")).toBe("София");
    expect(cleanTown("in Sofia")).toBe("Sofia");
    expect(cleanTown("„В. Търново“")).toBe("В. Търново");
    expect(cleanTown("Sofia, Lozenets")).toBe("Sofia, Lozenets");
  });
  it("is null for what is no town: nothing, an emoji, several lines, a paragraph", () => {
    expect(cleanTown("")).toBeNull();
    expect(cleanTown("☕️")).toBeNull();
    expect(cleanTown("5")).toBeNull();
    expect(cleanTown("София\nи работим от 8 до 18")).toBeNull();
    expect(cleanTown("ние сме в центъра на града точно до голямата поща и работим всеки ден")).toBeNull();
  });
});

describe("withTown", () => {
  it("adds the town to the address", () => {
    expect(withTown("ул. Шипка 12", "София", 1200)).toBe("ул. Шипка 12, София");
    expect(withTown("ул. Шипка 12, ", "София", 1200)).toBe("ул. Шипка 12, София");
    expect(withTown("12 Shipka St", "Sofia 1000", 1200)).toBe("12 Shipka St, Sofia 1000");
  });
  it("does not add a town the address already holds, and takes a whole address as the new one", () => {
    expect(withTown("ul. Shipka 12 Oreshak", "oreshak", 1200)).toBe("ul. Shipka 12 Oreshak");
    expect(withTown("Шипка 12", "ул. Шипка 12, София", 1200)).toBe("ул. Шипка 12, София");
  });
  it("cuts to the stored length", () => {
    expect(withTown("у".repeat(30), "София", 20)).toHaveLength(20);
  });
});
