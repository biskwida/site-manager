"use client";
import type { SiteState } from "@/src/domain/types";
import { useLang } from "@/src/i18n";
import { pick } from "./bits";
import { CLAUDIA_URL } from "../shared/links";

export function Footer({ state }: { state: SiteState; feedUrl: string }) {
  const { lang, t } = useLang();
  const note = state.texts.find((x) => x.key === "footer_note");
  const noteText = note ? pick(lang, note.text_bg, note.text_en) : "";
  return (
    <footer className="l-footer">
      <div className="l-wrap l-footer-inner">
        <div>
          <p className="l-display text-lg" translate="no">{state.venue.name}</p>
          {noteText && <p className="l-soft mt-1">{noteText}</p>}
        </div>
        <a href={CLAUDIA_URL} className="l-powered" translate="no">{t("site.poweredBy")}</a>
      </div>
    </footer>
  );
}
