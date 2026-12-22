"use client";
import Image from "next/image";
import { useRef, type PointerEvent } from "react";
import type { SiteState } from "@/src/domain/types";
import { useLang } from "@/src/i18n";
import { pageHref } from "../shared/links";
import { Btn, initialOf, pick, Status, type MediaLookup } from "./bits";

/** A tagline longer than this many characters is set a size smaller, so a full sentence stays a headline. */
const LONG_STATEMENT = 44;

/**
 * Double-bezel photo frame that tilts a few degrees toward the pointer. Decorative only: the pointer writes two custom
 * properties on the frame and CSS eases the rotation, so React state is never touched. Mouse only; static under reduced motion
 * (the rule in styles.css drops the transform). Without a cover the frame holds the name's first letter on the second paper.
 */
function HeroVisual({ src, name }: { src: string | null; name: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const set = (rx: number, ry: number) => {
    ref.current?.style.setProperty("--cr-rx", `${rx.toFixed(2)}deg`);
    ref.current?.style.setProperty("--cr-ry", `${ry.toFixed(2)}deg`);
  };
  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== "mouse" || !ref.current) return;
    const r = ref.current.getBoundingClientRect();
    set(-((e.clientY - r.top) / r.height - 0.5) * 8, ((e.clientX - r.left) / r.width - 0.5) * 10);
  };
  return (
    <div ref={ref} onPointerMove={onMove} onPointerLeave={() => set(0, 0)} className="cr-tilt cr-rise" style={{ animationDelay: "200ms" }}>
      <div className="cr-bezel cr-tilt-card">
        <div className={`cr-bezel-inner cr-hero-photo${src ? "" : " is-fallback"}`}>
          {src ? (
            <Image src={src} alt="" fill preload sizes="(min-width: 1024px) 44vw, (min-width: 640px) 70vw, 92vw" className="cr-cover" />
          ) : (
            <span aria-hidden="true" className="cr-hero-fallback" translate="no">{initialOf(name)}</span>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * Home: asymmetric split, the statement on the left (the tagline as the headline, the welcome text under it, the open/closed
 * answer, Menu and Visit), the tilting cover on the right; stacked on a phone. The name is the wordmark in the bar, so it is
 * the headline only when there is no tagline.
 * Menu page: the word "Menu" as the headline, the tagline under it and the same open/closed answer; no photo.
 */
export function Hero({ state, slug, page, now, media }: { state: SiteState; slug: string; page: "home" | "menu"; now: number; media: MediaLookup }) {
  const { lang, t } = useLang();
  const v = state.venue;
  const tagline = pick(lang, v.tagline_bg, v.tagline_en);
  const welcome = state.texts.find((x) => x.key === "welcome");
  const welcomeText = welcome ? pick(lang, welcome.text_bg, welcome.text_en) : "";
  if (page === "menu") {
    return (
      <section className="cr-wrap cr-hero cr-hero-menu">
        <div className="cr-hero-text">
          <h1 className="cr-display cr-xl cr-rise">{t("site.menu")}</h1>
          {tagline && <p className="cr-lead cr-rise" style={{ animationDelay: "80ms" }}>{tagline}</p>}
          <div className="cr-rise" style={{ animationDelay: "160ms" }}><Status state={state} now={now} id="today" /></div>
        </div>
      </section>
    );
  }
  return (
    <section className="cr-wrap cr-hero cr-hero-home">
      <div className="cr-hero-text">
        {tagline ? (
          <h1 className={`cr-display cr-xl cr-rise${tagline.length > LONG_STATEMENT ? " is-long" : ""}`}>{tagline}</h1>
        ) : (
          <h1 className="cr-display cr-xl cr-rise" translate="no">{v.name}</h1>
        )}
        {welcomeText && <p className="cr-lead cr-rise" style={{ animationDelay: "80ms" }}>{welcomeText}</p>}
        <div className="cr-rise" style={{ animationDelay: "120ms" }}><Status state={state} now={now} id="today" /></div>
        <div className="cr-cta-row cr-rise" style={{ animationDelay: "160ms" }}>
          <Btn href={pageHref(slug, "menu")}>{t("site.menu")}</Btn>
          <Btn href="#visit" variant="ghost">{t("site.visit")}</Btn>
        </div>
      </div>
      <HeroVisual src={media(v.cover_media_id)} name={v.name} />
    </section>
  );
}
