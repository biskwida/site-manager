// test/builder-dish-photos.test.ts — what the photos sent with the menu show (src/builder/dish-photos.ts), and where the build puts
// them (applyPlacements in src/builder/build.ts). The whole path through the chat is in test/builder-flow.test.ts.
import type Anthropic from "@anthropic-ai/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isDishCaption } from "@/src/builder/answers";
import { applyPlacements } from "@/src/builder/build";
import { cleanPlacements, dishList, placeMenuPhotos, type PhotoPlacement } from "@/src/builder/dish-photos";
import type { Media } from "@/src/domain/types";
import type { ExtractFile } from "@/src/wizard/extract";
import type { WizardCategory, WizardItem } from "@/src/wizard/schema";

const JPEG: ExtractFile = { media_type: "image/jpeg", data: "AQID" };
const DISHES = [
  { name_bg: "Вода", name_en: "Water", section: "Drinks" },
  { name_bg: "Сьомга", name_en: "Salmon", section: "Fish" },
];

type Reply = { stop_reason: string; content: unknown[] } | Error;
function fakeClient(reply: Reply) {
  const calls: Record<string, unknown>[] = [];
  const client = {
    beta: {
      messages: {
        create: async (params: Record<string, unknown>) => {
          calls.push(params);
          if (reply instanceof Error) throw reply;
          return reply;
        },
      },
    },
  };
  return { client: client as unknown as Anthropic, calls };
}
const says = (photos: PhotoPlacement[] | unknown): Reply => ({ stop_reason: "tool_use", content: [{ type: "tool_use", id: "tu_1", name: "place_photos", input: { photos } }] });

const media = (id: string): Media => ({ id, venue_id: "v", storage_path: `v/build/menu/${id}.jpg`, public_url: `memory://${id}`, is_gallery: false, position: 0, created_at: "2026-12-21T09:00:00.000Z" });
const item = (key: string, over: Partial<WizardItem> = {}): WizardItem => ({ key, name_bg: key, name_en: key, desc_bg: "", desc_en: "", price_eur: 5, allergens: [], image_media_id: null, ...over });
const menu = (): WizardCategory[] => [
  { key: "c1", name_bg: "Напитки", name_en: "Drinks", items: [item("water")] },
  { key: "c2", name_bg: "Риба", name_en: "Fish", items: [item("salmon"), item("trout", { image_media_id: "own" })] },
];

afterEach(() => {
  vi.restoreAllMocks();
});

describe("dishList", () => {
  it("numbers the dishes from 1, with both names and the section", () => {
    expect(dishList(DISHES)).toBe("1. Вода / Water (Drinks)\n2. Сьомга / Salmon (Fish)");
  });
  it("writes a name once when both languages have the same, and says so when there are no dishes", () => {
    expect(dishList([{ name_bg: "Сьомга", name_en: "" }, { name_bg: "Latte", name_en: "Latte" }])).toBe("1. Сьомга\n2. Latte");
    expect(dishList([])).toBe("(the menu has no dishes yet)");
  });
});

describe("cleanPlacements", () => {
  it("keeps what is in range, in the order of the photos", () => {
    expect(cleanPlacements([{ photo: 2, shows: "menu", dish: 0 }, { photo: 1, shows: "dish", dish: 2 }], 2, 2)).toEqual([{ photo: 1, shows: "dish", dish: 2 }, { photo: 2, shows: "menu", dish: 0 }]);
  });
  it("drops a photo that does not exist or is named twice", () => {
    expect(cleanPlacements([{ photo: 0, shows: "dish", dish: 1 }, { photo: 3, shows: "dish", dish: 1 }, { photo: 1.5, shows: "place", dish: 0 }, { photo: 1, shows: "place", dish: 0 }, { photo: 1, shows: "dish", dish: 1 }], 2, 2)).toEqual([{ photo: 1, shows: "place", dish: 0 }]);
  });
  it("takes a dish number only for a dish photo, only from the list, and only once", () => {
    const raw: PhotoPlacement[] = [
      { photo: 1, shows: "menu", dish: 1 }, // a written menu is no dish
      { photo: 2, shows: "dish", dish: 7 }, // not on the list
      { photo: 3, shows: "dish", dish: 2 },
      { photo: 4, shows: "dish", dish: 2 }, // the same dish again: the first keeps it
      { photo: 5, shows: "dish", dish: -1 },
    ];
    expect(cleanPlacements(raw, 5, 2).map((p) => p.dish)).toEqual([0, 0, 2, 0, 0]);
  });
});

describe("placeMenuPhotos", () => {
  it("asks once, with every photo numbered, the owner's words and the dishes, and returns the cleaned answer", async () => {
    const fake = fakeClient(says([{ photo: 1, shows: "dish", dish: 2 }, { photo: 2, shows: "place", dish: 5 }]));
    const placed = await placeMenuPhotos(fake.client, { model: "claude-haiku-5-5" }, [JPEG, JPEG], DISHES, ['нашата "сьомга"', ""]);
    expect(placed).toEqual([{ photo: 1, shows: "dish", dish: 2 }, { photo: 2, shows: "place", dish: 0 }]);
    expect(fake.calls).toHaveLength(1);
    const p = fake.calls[0] as { model: string; tools: { name: string; strict: boolean }[]; tool_choice: unknown; messages: { content: { type: string; text?: string }[] }[] };
    expect(p.model).toBe("claude-haiku-5-5");
    expect(p.tools.map((t) => [t.name, t.strict])).toEqual([["place_photos", true]]);
    expect(p.tool_choice).toEqual({ type: "auto", disable_parallel_tool_use: true });
    const content = p.messages[0].content;
    expect(content.map((b) => b.type)).toEqual(["text", "image", "text", "image", "text"]);
    expect(content[0].text).toBe('Photo 1. The owner wrote with it: "нашата "сьомга"":');
    expect(content[2].text).toBe("Photo 2:");
    expect(content[4].text).toContain("1. Вода / Water (Drinks)\n2. Сьомга / Salmon (Fish)");
  });
  it("places nothing when the call fails, is refused, is cut off or comes back without a valid tool call", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const bad: Reply[] = [
      new Error("529 overloaded"),
      { stop_reason: "refusal", content: [] },
      { stop_reason: "max_tokens", content: [] },
      { stop_reason: "end_turn", content: [{ type: "text", text: "The first photo shows salmon." }] },
      says([{ photo: 1, shows: "a plate", dish: 2 }]),
      says("none"),
    ];
    for (const reply of bad) expect(await placeMenuPhotos(fakeClient(reply).client, { model: "m" }, [JPEG], DISHES)).toBeNull();
    expect(log).toHaveBeenCalledTimes(bad.length);
    // Nothing of the photos or of the model's words is logged.
    for (const [line] of log.mock.calls) expect(String(line)).toMatch(/^\[builder\] dish photos/);
  });
  it("does not ask at all without photos, or when a file is not an image", async () => {
    const fake = fakeClient(says([]));
    expect(await placeMenuPhotos(fake.client, { model: "m" }, [], DISHES)).toBeNull();
    expect(await placeMenuPhotos(fake.client, { model: "m" }, [JPEG, { media_type: "application/pdf", data: "AQID" }], DISHES)).toBeNull();
    expect(fake.calls).toHaveLength(0);
  });
});

describe("applyPlacements", () => {
  const photos = [media("m1"), media("m2"), media("m3"), media("m4"), media("m5")];
  it("puts a dish photo on its dish, counted across the sections, and leaves the menu it was given untouched", () => {
    const before = menu();
    const { categories, extra } = applyPlacements(before, photos, [{ photo: 2, shows: "dish", dish: 2 }]);
    expect(categories[1].items.map((it) => it.image_media_id)).toEqual(["m2", "own"]);
    expect(categories[0].items[0].image_media_id).toBeNull();
    expect(extra).toEqual([]);
    expect(before[1].items[0].image_media_id).toBeNull();
  });
  it("shows food that matches no dish and a photo of the place with the photos of the place, in the order sent", () => {
    const { categories, extra } = applyPlacements(menu(), photos, [{ photo: 1, shows: "place", dish: 0 }, { photo: 3, shows: "dish", dish: 0 }]);
    expect(extra.map((m) => m.id)).toEqual(["m1", "m3"]);
    expect(categories.flatMap((c) => c.items.map((it) => it.image_media_id))).toEqual([null, null, "own"]);
  });
  it("never replaces a picture a dish already has: the photo joins the others", () => {
    const { categories, extra } = applyPlacements(menu(), photos, [{ photo: 4, shows: "dish", dish: 3 }]);
    expect(categories[1].items[1].image_media_id).toBe("own");
    expect(extra.map((m) => m.id)).toEqual(["m4"]);
  });
  it("shows a written menu, anything else and a photo it has no file for nowhere", () => {
    const { categories, extra } = applyPlacements(menu(), photos, [{ photo: 1, shows: "menu", dish: 0 }, { photo: 2, shows: "other", dish: 0 }, { photo: 9, shows: "dish", dish: 1 }]);
    expect(extra).toEqual([]);
    expect(categories.flatMap((c) => c.items.map((it) => it.image_media_id))).toEqual([null, null, "own"]);
  });
});

describe("isDishCaption", () => {
  it("takes a dish with its price, with or without a currency, on one line or a few", () => {
    for (const t of ["Сьомга 20", "Salmon - 20 €", "Сьомга на скара 19,90 лв.", "Salmon 20\nWater 3"]) expect(isDishCaption(t), t).toBe(true);
  });
  it("leaves words without a price, a year and a long list alone", () => {
    for (const t of ["нашата сьомга", "това е менюто", "Нашата тераса 2024", "20", "", "Salmon 20\nthe terrace"]) expect(isDishCaption(t), t).toBe(false);
    expect(isDishCaption(Array.from({ length: 7 }, (_, i) => `Dish ${i + 1}`).join("\n"))).toBe(false);
  });
});
