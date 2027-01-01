// test/prompt.test.ts — the system prompt and the per-turn user message the agent reads (src/agent/prompt.ts).
import { describe, expect, it } from "vitest";
import { SYSTEM_PROMPT, userMessage, type UserMessageContext } from "@/src/agent/prompt";
import { SocialPostSchema } from "@/src/agent/social-tools";
import { MakeVisualSchema, RestylePhotoSchema } from "@/src/agent/visual-tools";

const turn = (lang: UserMessageContext["lang"]): string =>
  userMessage({ venueName: "V", slug: "v", nowText: "now", lang, role: "owner", memory: "", correctionFor: null, text: "x", source: "text" });

describe("userMessage: the Owner language line", () => {
  it("names the owner's language in English: Owner language: German. for de", () => {
    expect(turn("de")).toContain("Owner language: German.");
    expect(turn("el")).toContain("Owner language: Greek.");
    expect(turn("pt")).toContain("Owner language: Portuguese.");
  });

  it("still reads Bulgarian and English as before", () => {
    expect(turn("bg")).toContain("Owner language: Bulgarian. Member role: owner.");
    expect(turn("en")).toContain("Owner language: English. Member role: owner.");
  });
});

describe("userMessage: a preview site", () => {
  const base: UserMessageContext = { venueName: "V", slug: "v", nowText: "now", lang: "bg", role: "owner", memory: "", correctionFor: null, text: "пусни сайта", source: "text" };

  it("tells the agent the site is a preview and gives it the one line to answer a go-live request with", () => {
    const line = "За да стане сайтът истински, напишете ми /live.";
    const text = userMessage({ ...base, previewGoLive: line });
    expect(text).toContain("This site is a preview");
    expect(text).toContain("You cannot put it live yourself.");
    expect(text).toContain(`reply with this line as it is and nothing else: "${line}"`);
    expect(text.indexOf("This site is a preview")).toBeLessThan(text.indexOf("Message from the owner:"));
  });

  it("says nothing about previews for a normal site", () => {
    expect(userMessage(base)).not.toContain("preview");
  });
});

describe("SYSTEM_PROMPT: the language rule", () => {
  it("the prompt tells the agent to write only in the owner language", () => {
    expect(SYSTEM_PROMPT).toMatch(/never mix in another language/i);
  });

  it("states the rule with its three exceptions and the script rule for picture text", () => {
    expect(SYSTEM_PROMPT).toContain(
      "Language: write every reply, question and caption in the Owner language, even when earlier messages in the recent conversation are in another one; never mix in another language, except quoting the owner, quoting a customer, or a reply drafted for a customer in the customer's language. Picture text is in the Owner language when it uses Latin or Cyrillic letters, otherwise English.",
    );
  });

  it("says Bulgarian is never Russian or Belarusian", () => {
    expect(SYSTEM_PROMPT).toContain("never a Russian, Belarusian, Ukrainian, Macedonian or Serbian word, ending or letter");
  });

  it("is one more numbered rule, and the numbering stays continuous", () => {
    const numbers = [...SYSTEM_PROMPT.matchAll(/^(\d+)\. /gm)].map((m) => Number(m[1]));
    expect(numbers).toEqual(Array.from({ length: numbers.length }, (_, i) => i + 1));
    expect(SYSTEM_PROMPT).toMatch(/^16\. Language: /m);
  });

  it("rule 4 tells the agent to write both site languages when the owner writes in neither", () => {
    expect(SYSTEM_PROMPT).toMatch(/^4\. Languages: .*When the owner gives one language, write the other yourself; when the owner writes in neither Bulgarian nor English, write both Bulgarian and English yourself:/m);
  });

  it("leaves no older rule that sends captions to the venue's language or says the owner speaks only Bulgarian or English", () => {
    expect(SYSTEM_PROMPT).not.toMatch(/default language/i);
    expect(SYSTEM_PROMPT).toMatch(/Write the caption in the Owner language unless the owner asks for another language or gives the text/);
    expect(SYSTEM_PROMPT).not.toMatch(/in Bulgarian or English/);
  });
});

describe("tool descriptions: the language of captions and picture text", () => {
  it("captions default to the owner language", () => {
    const caption = SocialPostSchema.shape.caption.description ?? "";
    expect(caption).toMatch(/owner'?s current language/i);
    expect(caption).toContain("(the Owner language line)");
    expect(caption).toContain("unless the owner asks for another language or gives the text");
    expect(caption).not.toMatch(/default language/i);
    expect(caption).toContain("Stories show no caption."); // the rest of the description is kept
  });

  it("picture text falls back to English for scripts the picture fonts lack", () => {
    // The fonts (src/visual/fonts) cover Latin and Cyrillic: a German or Bulgarian owner's text is printed as it is, a Greek or Japanese owner's is not.
    for (const field of ["dish", "line", "price"] as const) {
      const description = MakeVisualSchema.shape[field].description ?? "";
      expect(description).toMatch(/Latin or Cyrillic/);
      expect(description).toMatch(/otherwise English/);
      expect(description).toMatch(/owner'?s current language/i);
      expect(description).toContain("(the Owner language line)");
      expect(description).toContain("unless the owner asks for another language or gives the text");
      // What the fonts cover: Bulgarian, English and Western European Latin; Latin Extended letters are not covered.
      expect(description).toContain("Bulgarian, English and Western European Latin");
      expect(description).toContain("Latin Extended letters (ł č š ş ğ ő ă and the like: Polish, Czech, Turkish, Romanian, Croatian…) are not covered");
      expect(description).toContain("the picture text is English");
      expect(description).toContain("The caption stays in the owner's language.");
    }
    expect(MakeVisualSchema.shape.dish.description).toContain("at most 40 characters"); // what was there is kept
    expect(MakeVisualSchema.shape.line.description).toContain("at most 40 characters");
    expect(MakeVisualSchema.shape.price.description).toContain("Omit when you pass item_id; else the owner's price (also a promotion price for a menu dish, with no item_id), else omit — never estimate.");
  });
});

describe("SYSTEM_PROMPT: website photos", () => {
  it("rule 13: item_id for a menu dish, the owner's own price (no item_id) when they state a different one", () => {
    expect(SYSTEM_PROMPT).toContain("item_id when the dish is on the menu");
    expect(SYSTEM_PROMPT).toContain("when the owner states a different price for the picture (a promotion, \"за 3,50 днес\"), their price in price and no item_id");
    expect(MakeVisualSchema.shape.item_id.description).toContain("Omit it when the owner states a different price");
  });

  it("sends website photo requests to make_menu_photo, never make_visual", () => {
    expect(SYSTEM_PROMPT).toMatch(/make_menu_photo/);
    expect(SYSTEM_PROMPT).toMatch(/never make_visual for a website/i);
    expect(SYSTEM_PROMPT).toMatch(/make_visual is only for Instagram\/Facebook posts and stories/);
    expect(SYSTEM_PROMPT).toContain("If the result has a note, tell it to the owner in one short line in the Owner language.");
    expect(SYSTEM_PROMPT).toContain("make_visual's card never goes on the website: that is make_menu_photo (rule 17).");
    expect(SYSTEM_PROMPT).toContain("never put make_visual's card on the site");
  });

  it("tells the agent to pass on the note's colour word as it is", () => {
    expect(SYSTEM_PROMPT).toContain("The note already names the backdrop colour in plain words: tell it as it is.");
    expect(SYSTEM_PROMPT).not.toContain("nearest plain colour word");
  });

  it("redoes a menu photo from the original photo when the owner asks for a change", () => {
    expect(SYSTEM_PROMPT).toContain("A change to a proposed menu photo (\"направи го като другите\", \"по-голямо\", \"бял фон\"): cancel_change_set the waiting proposal (unless the owner tapped ✏️, rule 7), call make_menu_photo again from the ORIGINAL photo (its media_id is in the conversation as \"menu photo from photo …\"), then propose set_item_image again.");
  });

  it("keeps a photo sent as it is on set_item_image, pointing at the casual-speech rule", () => {
    expect(SYSTEM_PROMPT).toMatch(/goes straight to set_item_image \(rule 2\)/);
  });

  it("numbers the rules continuously", () => {
    const nums = [...SYSTEM_PROMPT.matchAll(/^(\d+)\. /gm)].map((m) => Number(m[1]));
    expect(nums).toEqual(nums.map((_, i) => i + 1));
  });
});

describe("SYSTEM_PROMPT: ads go to propose_boost", () => {
  it("is a numbered rule: boost requests call propose_boost, never social_post, and ✏️ re-runs it with the owner's numbers", () => {
    const rule = SYSTEM_PROMPT.split("\n").find((l) => /^\d+\. Ads: /.test(l)) ?? "";
    expect(rule).toMatch(/^18\. Ads: /);
    for (const words of ["\"пусни поста с реклама\"", "\"рекламирай\"", "\"boost\"", "\"ad\""]) expect(rule).toContain(words);
    expect(rule).toContain("call propose_boost, never social_post for an ad");
    expect(rule).toContain("call propose_boost again with the owner's numbers");
    expect(rule).toContain("Never state reach, cost or results");
    expect(rule).toContain("Pass a field only when the owner says it");
    expect(rule).toContain("pass only the changed fields");
    expect(rule).toContain("reset");
    expect(rule).toContain("for now ✅ only saves the plan");
    expect(rule).toContain("A photo that is not posted yet is proposed with social_post first; the ad comes after it is published.");
    const nums = [...SYSTEM_PROMPT.matchAll(/^(\d+)\. /gm)].map((m) => Number(m[1]));
    expect(nums).toEqual(nums.map((_, i) => i + 1));
  });
});

describe("propose_boost: the variant words", () => {
  const MORNING = "сутрин / закуска / до 11 / morning / breakfast";
  const WEEKEND = "уикенд / събота / неделя / бранч / концерт / weekend / brunch / event / live music";
  it("rule 18 and the tool description list the same morning and weekend words", async () => {
    const { makeTools } = await import("@/src/agent/tools");
    const { FakeMessenger, makeDemo } = await import("./helpers");
    const demo = await makeDemo();
    const member = (await demo.store.findMember("tg:1001"))!;
    const tool = makeTools({ store: demo.store, venueId: demo.venue.id, chatRef: "tg:1001", member, messenger: new FakeMessenger(), now: () => new Date(), baseUrl: "https://x" }).find((t) => t.name === "propose_boost")!;
    const rule = SYSTEM_PROMPT.split("\n").find((l) => /^18\. Ads: /.test(l)) ?? "";
    for (const text of [rule, (tool as { description?: string }).description ?? ""]) {
      expect(text).toContain(`"morning" ${text === rule ? "only " : ""}when the owner says ${MORNING}`);
      expect(text).toContain(`"weekend" ${text === rule ? "only " : ""}when the owner says ${WEEKEND}`);
      expect(text).toContain("reset");
      expect(text).toContain("only the changed fields");
    }
  });
});

describe("SYSTEM_PROMPT: the restyle rule", () => {
  const rule = SYSTEM_PROMPT.split("\n").find((l) => /^\d+\. Restyled photos: /.test(l)) ?? "";
  it("names the tool, the triggers in both languages and keeps make_visual as the default", () => {
    expect(rule).not.toBe("");
    expect(SYSTEM_PROMPT).toMatch(/restyle_photo/);
    expect(SYSTEM_PROMPT).toMatch(/разкраси/);
    expect(SYSTEM_PROMPT).toMatch(/make it aesthetic/i);
    expect(rule).toMatch(/only on request|only when the owner asks/i);
    expect(rule).toMatch(/make_visual/);
  });
  it("tells how a mood word and the three follow-ups are handled", () => {
    for (const w of ["по-тъмна", "darker", "brighter", "more minimal"]) expect(rule).toContain(w);
    expect(rule).toContain("social_post");
    expect(rule).toContain("set_item_image");
    expect(rule).toMatch(/never make_menu_photo on a restyled picture/);
    expect(rule).toMatch(/both/);
    expect(rule).toMatch(/fallback/);
  });
  it("does not ask again when the owner already said where the picture goes", () => {
    expect(rule).toContain("already said");
    expect(rule).toContain("do that now in this turn");
    expect(rule).toContain("разкраси я и я пусни в инстаграм");
    expect(rule).toMatch(/otherwise ask in one short message/);
  });
  it("the existing photo rules are untouched and the numbering stays continuous", () => {
    expect(SYSTEM_PROMPT).toMatch(/^13\. Pictures for Instagram: /m);
    expect(SYSTEM_PROMPT).toMatch(/^17\. Website and menu photos: /m);
    expect(SYSTEM_PROMPT).toMatch(/^18\. Ads: /m);
    expect(SYSTEM_PROMPT).not.toMatch(/AI assistant/);
    const numbers = [...SYSTEM_PROMPT.matchAll(/^(\d+)\. /gm)].map((m) => Number(m[1]));
    expect(numbers).toEqual(Array.from({ length: numbers.length }, (_, i) => i + 1));
  });
  it("the schema description tells the mood words", () => {
    expect(RestylePhotoSchema.shape.mood.description ?? "").toMatch(/darker/);
  });
});

describe("SYSTEM_PROMPT: the Google listing rule", () => {
  const rule = SYSTEM_PROMPT.split("\n").find((l) => /^\d+\. Google listing: /.test(l)) ?? "";
  it("comes right after the comments rule, with the edit-profile link and the hours conflict phrases", () => {
    expect(rule).toMatch(/^15\. Google listing: /);
    expect(SYSTEM_PROMPT.indexOf("14. Comments")).toBeLessThan(SYSTEM_PROMPT.indexOf("15. Google listing"));
    expect(SYSTEM_PROMPT).toContain("https://business.google.com/");
    expect(SYSTEM_PROMPT).toContain("hours_conflict");
    expect(rule).toContain(`"use Google's" / "вземи тези от Google" means propose set_hours with the hours in google_hours`);
    expect(rule).toContain("a review can never be hidden or deleted");
    expect(rule).toContain(`"Closed today" is add_holiday for today`);
    expect(SYSTEM_PROMPT).not.toContain("AI assistant");
  });
  it("the comments rule names Google reviews among what list_comments returns", () => {
    expect(SYSTEM_PROMPT).toContain("and Google reviews");
  });
});

describe("rule 15: Google listing", () => {
  const rule = SYSTEM_PROMPT.split("\n").find((l) => /^\d+\. Google listing: /.test(l)) ?? "";
  it("M6: 'keep the website's' with no pending proposal proposes set_hours with the website's current hours", () => {
    expect(rule).toContain("if no proposal is pending (it expires after 2 hours), propose set_hours with the website's current hours");
  });
});

describe("SYSTEM_PROMPT: a photo left as it is", () => {
  const rule = SYSTEM_PROMPT.split("\n").find((l) => /^\d+\. A photo left as it is: /.test(l)) ?? "";

  it("knows the words in both languages and never edits the photo", () => {
    for (const w of ["без да я променяш", "не махай фона", "както е", "don't change the background", "as it is"]) expect(rule).toContain(w);
    expect(rule).toContain("never call make_visual, make_menu_photo, restyle_photo or shopify_clean_photo on it");
    expect(rule).toContain("This wins over rules 13, 17 and 19");
  });

  it("covers the website, the gallery and social posts, and goes back to the original after an edit", () => {
    for (const w of ["social_post", "set_item_image", "set_cover_image", "add_gallery_image", "go back to the original"]) expect(rule).toContain(w);
  });

  it("sits with the numbered rules, before the reply rules", () => {
    expect(SYSTEM_PROMPT).toMatch(/^23\. A photo left as it is: /m);
    expect(SYSTEM_PROMPT.indexOf("23. A photo")).toBeLessThan(SYSTEM_PROMPT.indexOf("\nReplying: "));
  });
});
