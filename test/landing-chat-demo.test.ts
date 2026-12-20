// test/landing-chat-demo.test.ts — the landing page's try-it chat understands prices, new items, closing time and undo, in both languages.
import { describe, expect, it } from "vitest";
import { applyChange, BIZ, fmt, parseMsg, startSite, type BizKey, type Change } from "@/src/landing/chat-demo";
import type { Lang } from "@/src/landing/copy";

const parse = (text: string, o: { biz?: BizKey; lang?: Lang; topic?: Change | null } = {}, site = startSite(o.biz ?? "cafe", o.lang ?? "en")) =>
  parseMsg(text, site, { biz: o.biz ?? "cafe", lang: o.lang ?? "en", topic: o.topic ?? null, uid: "1" });

describe("chat demo", () => {
  it("formats prices per language", () => {
    expect(fmt(4.2, "en")).toBe("4.20 €");
    expect(fmt(4.2, "bg")).toBe("4,20 €");
  });

  it("every suggested message does something in every business and language", () => {
    for (const lang of ["en", "bg"] as const)
      for (const biz of ["cafe", "salon", "shop"] as const) {
        const b = BIZ[lang][biz];
        for (const m of [...b.tries, b.guard]) expect(parse(m, { biz, lang }), `${lang}/${biz}: ${m}`).not.toBeNull();
        expect(parse(b.tries[0], { biz, lang })).toMatchObject({ type: "price", warn: false });
        expect(parse(b.tries[1], { biz, lang })).toMatchObject({ type: "add" });
        expect(parse(b.tries[2], { biz, lang })).toMatchObject({ type: "hours", to: "20:00" });
        expect(parse(b.guard, { biz, lang })).toMatchObject({ type: "price", warn: true });
      }
  });

  it("reads a Bulgarian price change with a decimal comma", () => {
    expect(parse("Капучиното вече е 4,20", { lang: "bg" })).toMatchObject({ type: "price", key: "cap", to: 4.2, fromTxt: "4,00 €", toTxt: "4,20 €" });
  });

  it("applies a change and adds a new item", () => {
    const site = startSite("cafe", "en");
    const add = parse("Add pumpkin spice latte, 5.00") as Change;
    const next = applyChange(site, add);
    expect(next.items.at(-1)).toMatchObject({ name: "Pumpkin spice latte", price: 5 });
    expect(site.items).toHaveLength(3);
    // The new item wins over "latte" when named.
    expect(parse("Pumpkin spice latte 5.50", {}, next)).toMatchObject({ type: "price", label: "Pumpkin spice latte" });
  });

  it("knows undo, unchanged values and a follow-up number", () => {
    expect(parse("undo the last change")).toEqual({ type: "undo" });
    expect(parse("върни последната промяна", { lang: "bg" })).toEqual({ type: "undo" });
    expect(parse("Cappuccino is 4")).toEqual({ type: "same" });
    const topic = parse("Cappuccino is 4.20 now") as Change;
    expect(parse("4.40", { topic })).toMatchObject({ type: "price", key: "cap", to: 4.4 });
    expect(parse("hello")).toBeNull();
  });
});
