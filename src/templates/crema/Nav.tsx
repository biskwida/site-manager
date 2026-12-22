"use client";
import Image from "next/image";
import Link from "next/link";
import type { SiteState } from "@/src/domain/types";
import { LangToggle, useLang } from "@/src/i18n";
import { pageHref } from "../shared/links";
import { initialOf, type MediaLookup } from "./bits";

/**
 * Floating glass pill, detached from the top edge: the logo (or the name's first letter) and the name as a spaced wordmark,
 * Home and Menu, the language switch. Sticky rather than fixed, so a banner the page puts above the template pushes it down.
 * On a narrow phone the Home link goes (the wordmark already leads home) and a long name is cut with an ellipsis.
 */
export function Nav({ state, slug, page, media }: { state: SiteState; slug: string; page: "home" | "menu"; media: MediaLookup }) {
  const { t } = useLang();
  const v = state.venue;
  const logo = media(v.logo_media_id);
  const links = [
    { href: pageHref(slug, "home"), label: t("site.home"), current: page === "home", home: true },
    { href: pageHref(slug, "menu"), label: t("site.menu"), current: page === "menu", home: false },
  ];
  return (
    <header className="cr-header">
      <a href="#today" className="cr-skip">{t("site.skip")}</a>
      <div className="cr-glass cr-bar">
        <Link href={pageHref(slug, "home")} className="cr-brand" translate="no">
          {logo ? (
            <span className="cr-logo"><Image src={logo} alt="" fill sizes="36px" className="cr-cover" /></span>
          ) : (
            <span aria-hidden="true" className="cr-mark">{initialOf(v.name)}</span>
          )}
          <span className="cr-wordmark">{v.name}</span>
        </Link>
        <nav aria-label={t("site.nav")} className="cr-nav">
          {links.map((l) => (
            <Link key={l.href} href={l.href} aria-current={l.current ? "page" : undefined} className={`cr-navlink${l.current ? " is-current" : ""}${l.home ? " is-home" : ""}`}>{l.label}</Link>
          ))}
        </nav>
        <LangToggle className="cr-lang" />
      </div>
    </header>
  );
}
