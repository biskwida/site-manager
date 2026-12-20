// Module scope on purpose: next/font/google must be called at the top level of a module.
import { Golos_Text, Prata } from "next/font/google";

/** Didone-style display serif with Cyrillic, one weight (verified subsets: cyrillic, cyrillic-ext, latin, vietnamese). */
export const display = Prata({ subsets: ["latin", "cyrillic"], weight: "400", variable: "--font-display", display: "swap", preload: false });
/** Humanist sans with Cyrillic for body and UI (verified subsets: cyrillic, cyrillic-ext, latin, latin-ext). */
export const body = Golos_Text({ subsets: ["latin", "cyrillic"], variable: "--font-body", display: "swap", preload: false });

/** Class string that defines --font-display and --font-body on the element it is applied to. */
export const fontVars = `${display.variable} ${body.variable}`;
