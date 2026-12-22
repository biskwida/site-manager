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
    <footer className="n-footer">
      <div className="n-wrap n-footer-inner">
        <div>
          <p className="n-display font-bold" translate="no">{state.venue.name}</p>
          {noteText && <p className="n-soft mt-1">{noteText}</p>}
        </div>
        <a href={CLAUDIA_URL} className="n-powered" translate="no">{t("site.poweredBy")}</a>
      </div>
    </footer>
  );
}
