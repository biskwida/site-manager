// app/components/brand-font.ts — Geologica, the brand guide's one typeface (with Bulgarian Cyrillic), for the sign-in and account
// pages. Its CSS variable goes on the page's .cl-auth wrapper. The landing loads its own instance in app/(landing)/layout.tsx.
import { Geologica } from "next/font/google";

export const geologica = Geologica({ subsets: ["latin", "cyrillic"], variable: "--font-geologica", display: "swap" });
