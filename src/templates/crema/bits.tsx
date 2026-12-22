"use client";
import Link from "next/link";
import type { ReactNode } from "react";
import { todayStatus } from "@/src/domain/hours";
import type { Lang, SiteState } from "@/src/domain/types";
import { useLang } from "@/src/i18n";
import { formatDateTime, hhmm } from "@/src/time";

/** Resolves a media id to a loadable URL (null when unknown or not allowed). Built once per render in Template.tsx. */
export type MediaLookup = (id: string | null) => string | null;

/** Bilingual text with the Bulgarian fallback the whole site uses. */
export function pick(lang: Lang, bg: string, en: string): string {
  return (lang === "bg" ? bg : en) || bg || en;
}

/** The first letter of the name (skipping quotes and punctuation), for the logo-less mark and the photo-less hero. */
export function initialOf(name: string): string {
  return name.replace(/^[^\p{L}\p{N}]+/u, "").charAt(0) || name.charAt(0);
}

/** Brief tint behind a row or tile that just changed (keyed by the change time so it re-triggers). Needs an `isolate` parent. */
export function Flash({ at }: { at: number | undefined }) {
  if (at === undefined) return null;
  return <span key={at} aria-hidden="true" className="cr-flash" />;
}

/** A translated sentence with its interpolated value kept on one line (times and dates must not break across lines). */
export function NoWrapArg({ text, arg }: { text: string; arg: string }) {
  const at = arg ? text.indexOf(arg) : -1;
  if (at < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      <span className="cr-nowrap">{arg}</span>
      {text.slice(at + arg.length)}
    </>
  );
}

/** Open / opens later / closed, with a dot. `id` marks the one copy the skip link lands on. */
export function Status({ state, now, id }: { state: SiteState; now: number; id?: string }) {
  const { lang, t } = useLang();
  const v = state.venue;
  const s = todayStatus(v.hours, state.holidays, new Date(now), v.tz);
  // Only the next-opening date-time is long enough to break across lines; it stays in one piece (NoWrapArg).
  const next = s.state === "closed" && s.next ? formatDateTime(s.next, lang, v.tz) : "";
  const text =
    s.state === "open" ? t("site.openUntil", { time: hhmm(s.until) })
    : s.state === "opens_later" ? t("site.opensAt", { time: hhmm(s.at) })
    : next ? t("site.closedUntil", { when: next })
    : t("site.closedToday");
  const note = s.holiday ? pick(lang, s.holiday.note_bg, s.holiday.note_en) : "";
  return (
    <div id={id} tabIndex={id ? -1 : undefined} className="cr-status-wrap">
      <p aria-live={id ? "polite" : undefined} className="cr-status">
        <span aria-hidden="true" className={`cr-dot cr-dot-${s.state}`} />
        <span suppressHydrationWarning><NoWrapArg text={text} arg={next} /></span>
      </p>
      {note && <p className="cr-status-note">{note}</p>}
    </div>
  );
}

type IconProps = { size?: number };
const svg = (size: number, children: ReactNode) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {children}
  </svg>
);
export const ArrowIcon = ({ size = 18 }: IconProps) => svg(size, <path d="M7 17 17 7M9 7h8v8" />);
export const PhoneIcon = ({ size = 16 }: IconProps) => svg(size, <path d="M5 4h3l1.5 4.5-2 1.5a12 12 0 0 0 6.5 6.5l1.5-2L20 16v3a1 1 0 0 1-1 1A15 15 0 0 1 4 5a1 1 0 0 1 1-1Z" />);
export const PinIcon = ({ size = 16 }: IconProps) => svg(size, <path d="m20 4-7 16-2.5-6.5L4 11l16-7Z" />);
export const InstagramIcon = ({ size = 16 }: IconProps) => svg(size, <><rect x="4" y="4" width="16" height="16" rx="5" /><circle cx="12" cy="12" r="3.5" /><path d="M17 7h.01" /></>);

/**
 * Pill button. The trailing arrow sits in its own circle and nudges diagonally on hover. An in-page target ("#visit") or an
 * outside address renders a plain anchor; a site page goes through next/link.
 */
export function Btn({ href, children, variant = "primary", external = false }: { href: string; children: ReactNode; variant?: "primary" | "ghost" | "outline"; external?: boolean }) {
  const inner = (
    <>
      <span className="cr-btn-label">{children}</span>
      <span aria-hidden="true" className="cr-btn-icon"><ArrowIcon /></span>
    </>
  );
  const cls = `cr-btn cr-btn-${variant}`;
  if (external) return <a href={href} target="_blank" rel="noopener noreferrer" className={cls}>{inner}</a>;
  if (href.startsWith("#")) return <a href={href} className={cls}>{inner}</a>;
  return <Link href={href} className={cls}>{inner}</Link>;
}
