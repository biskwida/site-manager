"use client";
import Image from "next/image";
import type { SiteState } from "@/src/domain/types";
import { useLang } from "@/src/i18n";
import { pick } from "./bits";

/**
 * The slow moment: a wide photo (the first gallery photo) that drifts slower than the page, then "About us" as one statement
 * beside the owner's text. The drift is a scroll-driven CSS animation where the browser has one, a still photo elsewhere.
 * Without a photo it is the text alone; without the text, the photo alone; nothing when there is neither.
 */
export function Moment({ state, photo }: { state: SiteState; photo: string | null }) {
  const { lang, t } = useLang();
  const v = state.venue;
  const about = pick(lang, v.about_bg, v.about_en);
  if (!about && !photo) return null;
  const paragraphs = about.split(/\n+/).map((p) => p.trim()).filter(Boolean);
  return (
    <section aria-labelledby={about ? "about" : undefined} className="cr-wrap cr-section">
      {photo && (
        <div className="cr-parallax cr-reveal">
          <div className="cr-parallax-inner">
            <Image src={photo} alt={t("site.galleryPhoto", { name: v.name, n: 1 })} fill sizes="100vw" className="cr-cover" />
          </div>
        </div>
      )}
      {about && (
        <div className="cr-moment">
          <h2 id="about" className="cr-display cr-lg cr-reveal">{t("site.about")}</h2>
          <div className="cr-moment-body cr-reveal">
            {paragraphs.map((p, n) => <p key={n}>{p}</p>)}
          </div>
        </div>
      )}
    </section>
  );
}
