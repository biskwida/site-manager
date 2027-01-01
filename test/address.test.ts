import { describe, expect, it } from "vitest";
import { addressLine, instagramName } from "../src/wizard/address";
import { emptyDraft, validateForPublish, WizardDraftSchema } from "../src/wizard/schema";

describe("addressLine", () => {
  it.each([
    ["ул. Раковски 5", "София", "ул. Раковски 5, София"],
    ["ул. Раковски 5, София", "София", "ул. Раковски 5, София"],
    ["ул. София 5", "София", "ул. София 5, София"], // a street's name is not the town
    ["ул. Пирин 5", "", "ул. Пирин 5"],
    ["", "Варна", "Варна"],
    ["A, C", "C", "A, C"],
  ])("%s + %s", (address, city, line) => expect(addressLine(address, city)).toBe(line));
});

describe("instagramName", () => {
  it.each([["@coffique", "coffique"], ["coffique", "coffique"], ["https://www.instagram.com/coffique?igsh=x", "coffique"], ["instagram.com/coffique/", "coffique"], ["@", ""]])("%s", (raw, name) => expect(instagramName(raw)).toBe(name));
});

describe("the city of a website draft", () => {
  const cityErrors = (d: Partial<ReturnType<typeof emptyDraft>>, opts = {}) => {
    const r = validateForPublish({ ...emptyDraft("lumen"), ...d }, opts);
    return r.ok ? [] : r.errors.filter((e) => e.path === "city");
  };
  it("is asked for when the address names no town", () => {
    expect(cityErrors({ address: "ул. Шипка 12" })).toHaveLength(1);
    expect(cityErrors({ address: "ул. Шипка 12", city: "София" })).toEqual([]);
    expect(cityErrors({ address: "ул. Шипка 12, София" })).toEqual([]);
    expect(cityErrors({ address: "" })).toEqual([]);
    expect(cityErrors({ address: "ул. Шипка 12" }, { allowEmptyMenu: true })).toEqual([]); // built in the chat
  });
  it("drafts saved before the field still load", () => {
    const old: Record<string, unknown> = { ...emptyDraft("lumen") };
    delete old.city;
    expect(WizardDraftSchema.safeParse(old).success).toBe(true);
  });
});
