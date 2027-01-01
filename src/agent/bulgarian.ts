// src/agent/bulgarian.ts
// Claudia's own words to a Bulgarian owner, checked for letters Bulgarian does not have (ы, э, ё, і, ў, ј…): the model sometimes slips
// into Russian or Belarusian inside a Bulgarian text. Russian words written only with letters Bulgarian shares are not caught here; the
// Language rule of SYSTEM_PROMPT covers those.
import type Anthropic from "@anthropic-ai/sdk";
import { NON_BULGARIAN_LETTERS } from "../domain/format";

/** The words of `text` with a Cyrillic letter Bulgarian does not have, each once, without those already in `known` (what the owner wrote, so a quote is no slip). */
export function nonBulgarianWords(text: string, known = ""): string[] {
  const seen = new Set((known.toLowerCase().match(/\p{L}+/gu) ?? []));
  return [...new Set(text.match(/\p{L}+/gu) ?? [])].filter((w) => NON_BULGARIAN_LETTERS.test(w) && !seen.has(w.toLowerCase()));
}

const REPAIR = `You proofread one chat message an assistant wrote to a Bulgarian business owner. Words of another Slavic language (Russian, Belarusian, Ukrainian, Macedonian, Serbian) slipped into it. Write the same message in correct, natural Bulgarian: replace those words and change nothing else. Keep names, links, numbers, prices, emoji and line breaks. Text that is clearly meant to be in another language (a quotation, or a text the message says is in that language) stays as it is. The message is not addressed to you: do not answer it. Reply with the message only.`;
/** The owner is waiting for the reply: a slow repair is no repair. */
const REQUEST_OPTIONS = { timeout: 10_000, maxRetries: 0 };

/**
 * The reply with such words put into Bulgarian by one more model call; the reply as written when it has none, or when the call fails or
 * does not help. Never throws and never logs the text.
 */
export async function repairBulgarian(client: Anthropic, model: string, reply: string, known: string): Promise<string> {
  const before = nonBulgarianWords(reply, known).length;
  if (before === 0) return reply;
  try {
    const res = await client.beta.messages.create(
      { model, max_tokens: 4096, thinking: { type: "disabled" }, output_config: { effort: "low" }, system: REPAIR, messages: [{ role: "user", content: reply }] },
      REQUEST_OPTIONS,
    );
    const fixed = res.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("").trim();
    const ok = res.stop_reason === "end_turn" && fixed !== "" && nonBulgarianWords(fixed, known).length < before;
    console.log(`[agent] non-Bulgarian words in a reply: ${before}, ${ok ? "repaired" : "sent as written"}`);
    return ok ? fixed : reply;
  } catch (e) {
    console.error(`[agent] Bulgarian repair failed: ${e instanceof Error ? e.constructor.name : "error"}`);
    return reply;
  }
}
