// app/(landing)/layout.tsx — the frame of the getclaudia.app landing page (`/`). Geologica (the brand guide's one typeface, with
// Bulgarian Cyrillic forms) and the landing's own tokens load here and nowhere else, so the wizard, the dashboard and the venue
// sites keep their look. The font's CSS variable is set on the wrapper, not on <html>.
import { Geologica } from "next/font/google";
import type { ReactNode } from "react";
import "./landing.css";

const body = Geologica({ subsets: ["latin", "cyrillic"], variable: "--font-lp-body", display: "swap" });

export default function LandingLayout({ children }: { children: ReactNode }) {
  return <div className={`lp ${body.variable}`}>{children}</div>;
}
