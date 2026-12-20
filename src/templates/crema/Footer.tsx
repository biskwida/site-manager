"use client";
import Image from "next/image";
import Link from "next/link";
import type { SiteState } from "@/src/domain/types";
import { useLang } from "@/src/i18n";
import { pageHref } from "../shared/links";
import { initialOf, InstagramIcon, PhoneIcon, pick, type MediaLookup } from "./bits";
import { instagram } from "./Visit";

/** "Site by Claudia" points at the Claudia origin: the feed URL's origin on a deployed site, "/" inside the main app. */
function poweredHref(feedUrl: string): string {
  try {
    return new URL(feedUrl).origin;
  } catch {
    return "/";
  }
}

/** Three columns from 768 px: the wordmark with the tagline, the footer note and the phone; where to find the place; Instagram. */
export function Footer({ state, now, slug, feedUrl, media }: { state: SiteState; now: number; slug: string; feedUrl: string; media: MediaLookup }) {
  const { lang, t } = useLang();
  const v = state.venue;
  const logo = media(v.logo_media_id);
  const tagline = pick(lang, v.tagline_bg, v.tagline_en);
  const note = state.texts.find((x) => x.key === "footer_note");
  const noteText = note ? pick(lang, note.text_bg, note.text_en) : "";
  const ig = v.instagram ? instagram(v.instagram) : null;
  return (
    <footer className="cr-footer">
      <div className="cr-wrap cr-footer-grid">
        <div>
          <Link href={pageHref(slug, "home")} className="cr-brand cr-brand-footer" translate="no">
            {logo ? (
              <span className="cr-logo"><Image src={logo} alt="" fill sizes="36px" className="cr-cover" /></span>
            ) : (
              <span aria-hidden="true" className="cr-mark">{initialOf(v.name)}</span>
            )}
            <span className="cr-wordmark">{v.name}</span>
          </Link>
          {tagline && <p className="cr-footer-tagline">{tagline}</p>}
          {noteText && <p className="cr-footer-note">{noteText}</p>}
          {v.phone && <a href={`tel:${v.phone.replace(/[^\d+]/g, "")}`} className="cr-footer-link cr-footer-phone"><PhoneIcon size={18} /><span className="cr-nowrap">{v.phone}</span></a>}
        </div>
        {(v.address || v.maps_url) && (
          <div>
            <h2 className="cr-footer-h">{t("site.findUs")}</h2>
            {v.address && <p className="cr-footer-text">{v.address}</p>}
            {v.maps_url && <a href={v.maps_url} target="_blank" rel="noopener noreferrer" className="cr-footer-link">{t("site.map")}</a>}
          </div>
        )}
        {ig && (
          <div>
            <h2 className="cr-footer-h">Instagram</h2>
            <a href={ig.url} target="_blank" rel="noopener noreferrer" className="cr-footer-link" translate="no"><InstagramIcon size={18} />@{ig.handle}</a>
          </div>
        )}
      </div>
      <div className="cr-wrap cr-footer-base">
        <span>© <span suppressHydrationWarning>{new Date(now).getUTCFullYear()}</span> <span translate="no">{v.name}</span></span>
        <a href={poweredHref(feedUrl)} className="cr-powered" translate="no">{t("site.poweredBy")}</a>
      </div>
    </footer>
  );
}
