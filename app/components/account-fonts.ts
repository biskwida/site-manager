// app/components/account-fonts.ts — the landing's faces for the account pages (/start, /onboarding, /login): Sofia Sans for text and
// Sofia Sans Condensed for headings and the wordmark, both with Bulgarian Cyrillic. Used with the .cl-account class in app/globals.css.
import { Sofia_Sans, Sofia_Sans_Condensed } from "next/font/google";

const body = Sofia_Sans({ subsets: ["latin", "cyrillic"], variable: "--font-sofia", display: "swap" });
const heading = Sofia_Sans_Condensed({ subsets: ["latin", "cyrillic"], variable: "--font-sofia-cond", display: "swap" });

/** The font variables to put on the .cl-account wrapper. */
export const accountFontVars = `${body.variable} ${heading.variable}`;
