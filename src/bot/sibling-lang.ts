// src/bot/sibling-lang.ts
// A switch out of another language into Russian, Ukrainian, Belarusian, Macedonian or Serbian needs more than one letter. Those
// letters (ы, і, ј…) also reach a Bulgarian owner's message by a slip of a phone keyboard or in a quoted word, and one of them used to
// move the whole chat, and everything Claudia sends on its own, into that language.
import { countWords, isBulgarianSibling } from "../domain/format";
import type { ChatLang } from "../domain/types";
import type { LangClassifier } from "./lang-classify";

/** Words a text needs before it can move a chat into one of Bulgarian's sibling languages. */
const SIBLING_MIN_WORDS = 4;

/**
 * `byLetters` (detectScriptLang) as it may be saved. Only a switch into a sibling language from a language that is not one is
 * checked: it needs four words and the classifier's word for it, which may also be "bg". A shorter text, no classifier, "unknown" or a
 * failure is null: the stored language stays. Never throws and never logs the text.
 */
export async function confirmSibling(text: string, current: ChatLang, byLetters: ChatLang | null, classify?: LangClassifier | null): Promise<ChatLang | null> {
  if (byLetters === null || !isBulgarianSibling(byLetters) || isBulgarianSibling(current)) return byLetters;
  if (!classify || countWords(text) < SIBLING_MIN_WORDS) return null;
  try {
    return await classify(text);
  } catch (e) {
    console.error(`[bot] language classifier failed: ${e instanceof Error ? e.name : "error"}`);
    return null;
  }
}
