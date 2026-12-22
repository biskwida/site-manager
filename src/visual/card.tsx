// src/visual/card.tsx
// The picture of a post idea (src/social/post-ideas): no photo, just words on the venue's colour. A clearly designed graphic,
// so it is not "realistic AI imagery" and needs no AI label. The venue's name at the top, a small kicker (the date and the
// occasion) in a pill, the headline large in the middle. Rendered by next/og (satori: flexbox only).
import type { Colours } from "./palette";
import { SIZE, type Format } from "./template";

export interface CardProps {
  format: Format;
  venueName: string;
  headline: string;
  kicker?: string | null;
  colours: Colours;
}

/** The headline's font size: long headlines get smaller so they stay within four or five lines. */
export function headlineSize(headline: string): number {
  const n = Array.from(headline).length;
  return n <= 18 ? 120 : n <= 32 ? 96 : n <= 46 ? 80 : 68;
}

export function Card(p: CardProps) {
  const { width, height } = SIZE[p.format];
  const c = p.colours;
  return (
    <div style={{ width, height, display: "flex", position: "relative", background: c.bg, fontFamily: "Golos, GolosCyr", color: c.ink }}>
      {/* two soft shapes of a deeper tone */}
      <div style={{ position: "absolute", left: -220, top: -180, width: 760, height: 760, borderRadius: 380, background: c.deep }} />
      <div style={{ position: "absolute", right: -260, bottom: -240, width: 820, height: 820, borderRadius: 410, background: c.deep }} />
      <div style={{ position: "absolute", top: p.format === "story" ? 220 : 96, left: 0, width, display: "flex", justifyContent: "center" }}>
        <div style={{ fontFamily: "Prata, PrataCyr", fontSize: 44, letterSpacing: 4, display: "flex" }}>{p.venueName.toUpperCase()}</div>
      </div>
      <div style={{ position: "absolute", left: 100, right: 100, top: 0, bottom: 0, display: "flex", flexDirection: "column", justifyContent: "center", alignItems: "center" }}>
        {p.kicker ? (
          <div style={{ display: "flex", background: c.pill, color: c.pillInk, fontWeight: 700, fontSize: 40, padding: "12px 34px", borderRadius: 999, marginBottom: 48 }}>{p.kicker}</div>
        ) : null}
        <div style={{ display: "flex", textAlign: "center", justifyContent: "center", fontFamily: "Prata, PrataCyr", fontSize: headlineSize(p.headline), lineHeight: 1.08 }}>{p.headline}</div>
      </div>
    </div>
  );
}
