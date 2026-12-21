"use client";
// app/[slug]/components/PreviewBar.tsx: the mark of a PREVIEW site (src/billing/preview.ts), a site built in the chat that its owner
// has not paid for yet. PreviewBar stays at the bottom of the window on every page of the site, so nobody takes the preview for the
// finished site; PreviewOver replaces the site once the preview has run out. Own colours and inline styles on purpose: the bar is
// Claudia speaking, not the venue, and it must look the same over every design.
import type { CSSProperties } from "react";
import { useLang } from "@/src/i18n";

const PLUM = "#684479";
const FONT = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';
/** Tall enough for the bar on a narrow phone, where its text wraps to two lines. */
export const PREVIEW_BAR_SPACE = 72;

const bar: CSSProperties = {
  position: "fixed",
  insetInline: 0,
  bottom: 0,
  zIndex: 80,
  display: "flex",
  flexWrap: "wrap",
  alignItems: "center",
  justifyContent: "center",
  gap: "4px 10px",
  padding: "10px 16px calc(10px + env(safe-area-inset-bottom, 0px))",
  background: PLUM,
  color: "#fff",
  fontFamily: FONT,
  fontSize: 14,
  lineHeight: 1.35,
  textAlign: "center",
  boxShadow: "0 -1px 0 rgba(255,255,255,0.18), 0 -8px 24px rgba(0,0,0,0.18)",
};
const chip: CSSProperties = { padding: "2px 10px", borderRadius: 999, background: "#fff", color: PLUM, fontSize: 12, fontWeight: 700, letterSpacing: "0.06em", textTransform: "uppercase" };

/**
 * `daysLeft`: days until the preview is taken down, rounded up (so at least 1 while it is shown). `goLiveHref`: where the owner chooses
 * a plan (billing on); absent = no link. `reportHref`: the visitor's "Report this site" page; absent = no link.
 */
export function PreviewBar({ daysLeft, goLiveHref, reportHref }: { daysLeft: number; goLiveHref?: string | null; reportHref?: string | null }) {
  const { t } = useLang();
  const left = daysLeft <= 1 ? t("site.previewDay") : t("site.previewDays", { days: daysLeft });
  return (
    <>
      {/* Keeps the end of the page clear of the bar. */}
      <div aria-hidden="true" style={{ height: PREVIEW_BAR_SPACE }} />
      <aside role="note" aria-label={t("site.preview")} style={bar}>
        <span style={chip}>{t("site.preview")}</span>
        <span>
          {t("site.previewNote")} {left}.
        </span>
        {goLiveHref && (
          <a href={goLiveHref} style={{ color: "#fff", fontWeight: 700, textDecoration: "underline", textUnderlineOffset: 3 }}>
            {t("site.previewGoLive")}
          </a>
        )}
        {reportHref && (
          <a href={reportHref} rel="nofollow" style={{ color: "rgba(255,255,255,0.8)", fontSize: 12, textDecoration: "underline", textUnderlineOffset: 3 }}>
            {t("site.previewReport")}
          </a>
        )}
      </aside>
    </>
  );
}

/** Shown instead of the site once the preview is over. The site is kept and comes back when it goes live (an unpaid, unused one is deleted 90 days later: src/billing/preview-delete.ts). */
export function PreviewOver({ name }: { name: string }) {
  const { t } = useLang();
  return (
    <main style={{ minHeight: "100vh", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 16, padding: "48px 24px", background: "#faf7f2", color: "#1d1a22", fontFamily: FONT, textAlign: "center" }}>
      <span style={{ ...chip, background: PLUM, color: "#fff" }}>{t("site.preview")}</span>
      <h1 style={{ margin: 0, fontSize: 28, lineHeight: 1.2, fontWeight: 700 }}>{t("site.previewOverTitle")}</h1>
      <p style={{ margin: 0, maxWidth: 440, fontSize: 16, lineHeight: 1.5 }}>{t("site.previewOverText", { name })}</p>
    </main>
  );
}
