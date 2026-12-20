"use client";
import Image from "next/image";
import { useEffect, useRef, useState } from "react";
import { allergenName } from "@/src/domain/allergens";
import { isSoldOut, visibleItems } from "@/src/domain/effective";
import { categoryName, formatPrice, itemName } from "@/src/domain/format";
import type { Item, Lang, SiteState } from "@/src/domain/types";
import { useLang } from "@/src/i18n";
import { formatDateTime } from "@/src/time";
import type { Changed } from "../shared/types";
import { Flash, type MediaLookup } from "./bits";

type T = ReturnType<typeof useLang>["t"];
type Tab = { id: string; label: string };

/**
 * Sticky glass category bar. The active tab follows the section in view through an IntersectionObserver (no scroll
 * listeners); the ink highlight is one element that slides to the active tab (its position is written straight to its style,
 * so no render happens per move). Before the script runs, and in a browser without it, the active tab carries the highlight
 * itself (styles.css, `.cr-tabs:not(.has-thumb)`).
 */
function Tabs({ tabs, label }: { tabs: Tab[]; label: string }) {
  const [active, setActive] = useState(tabs[0]?.id);
  const nav = useRef<HTMLElement>(null);
  const thumb = useRef<HTMLSpanElement>(null);
  const clickLock = useRef(0);
  const ids = tabs.map((x) => x.id).join(" ");

  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") return;
    const sections = ids.split(" ").map((id) => document.getElementById(id)).filter((el): el is HTMLElement => el !== null);
    const io = new IntersectionObserver(
      (entries) => {
        // Ignore observer updates for a moment after a click, so the highlight does not flicker through every section on the way.
        if (Date.now() < clickLock.current) return;
        const visible = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible[0]) setActive(visible[0].target.id);
      },
      { rootMargin: "-30% 0px -60% 0px", threshold: 0 },
    );
    sections.forEach((s) => io.observe(s));
    return () => io.disconnect();
  }, [ids]);

  useEffect(() => {
    const bar = nav.current;
    const el = bar?.querySelector<HTMLElement>("[aria-current='true']");
    if (!bar || !el || !thumb.current) return;
    thumb.current.style.width = `${el.offsetWidth}px`;
    thumb.current.style.transform = `translateX(${el.offsetLeft}px)`;
    bar.classList.add("has-thumb");
    // Keep the active tab inside the bar when the categories scroll sideways.
    if (el.offsetLeft < bar.scrollLeft || el.offsetLeft + el.offsetWidth > bar.scrollLeft + bar.clientWidth) bar.scrollTo({ left: Math.max(0, el.offsetLeft - 16) });
  }, [active, ids]);

  return (
    <div className="cr-tabs-sticky">
      <nav ref={nav} aria-label={label} className="cr-glass cr-tabs">
        <span ref={thumb} aria-hidden="true" className="cr-tab-thumb" />
        {tabs.map((x) => (
          <a
            key={x.id}
            href={`#${x.id}`}
            onClick={() => {
              clickLock.current = Date.now() + 900;
              setActive(x.id);
            }}
            aria-current={x.id === active ? "true" : undefined}
            className="cr-tab"
          >
            {x.label}
          </a>
        ))}
      </nav>
    </div>
  );
}

/**
 * One dish: an optional thumbnail (a category shows the thumbnail column only when one of its dishes has a photo, and a dish
 * without one keeps an empty plate so the names line up), the name with its tags, the description, the allergen codes, and
 * the price in the display face on the right.
 */
function Row({ i, lang, now, tz, changed, t, img, thumbs }: { i: Item; lang: Lang; now: number; tz: string; changed: Changed; t: T; img: string | null; thumbs: boolean }) {
  const sold = isSoldOut(i, now);
  const desc = lang === "bg" ? i.desc_bg : i.desc_en;
  return (
    <li className={`cr-row cr-reveal${sold ? " is-sold" : ""}`}>
      <Flash at={changed.get(i.id)} />
      {thumbs && <div className="cr-thumb">{img && <Image src={img} alt="" fill sizes="80px" className="cr-cover" />}</div>}
      <div className="cr-row-main">
        <div className="cr-row-head">
          <h3 className="cr-row-name">{itemName(i, lang)}</h3>
          {i.is_special && <span className="cr-tag">{t("site.today")}</span>}
          {sold && <span className="cr-tag cr-tag-muted">{i.sold_out_until ? t("site.soldOutUntil", { when: formatDateTime(i.sold_out_until, lang, tz) }) : t("site.soldOut")}</span>}
        </div>
        {desc && <p className="cr-row-desc">{desc}</p>}
        {i.allergens.length > 0 && (
          <p className="cr-allergens">
            <span className="cr-sr">{t("site.allergens")}:</span>
            {i.allergens.map((a) => (
              <span key={a} title={allergenName(a, lang)} className="cr-chip">
                {a}<span className="cr-sr"> {allergenName(a, lang)}</span>
              </span>
            ))}
          </p>
        )}
      </div>
      <span className={`cr-display cr-row-price${sold ? " is-sold" : ""}`}>{formatPrice(i.price_eur, lang)}</span>
    </li>
  );
}

/** The menu page: the sticky category bar, every active category with its dishes in two columns from 768 px, the allergen legend. */
export function MenuList({ state, now, changed, media }: { state: SiteState; now: number; changed: Changed; media: MediaLookup }) {
  const { lang, t } = useLang();
  const tz = state.venue.tz;
  const items = visibleItems(state.items, now);
  const sections = state.categories
    .filter((c) => c.active)
    .sort((a, b) => a.position - b.position)
    .map((c) => ({ c, items: items.filter((i) => i.category_id === c.id).sort((a, b) => a.position - b.position) }))
    .filter((s) => s.items.length > 0);
  if (sections.length === 0) return <p className="cr-wrap cr-empty">{t("site.noItems")}</p>;
  const used = [...new Set(sections.flatMap((s) => s.items.flatMap((i) => i.allergens)))].sort((a, b) => a - b);
  return (
    <div className="cr-wrap cr-menu">
      {sections.length > 1 && <Tabs tabs={sections.map(({ c }) => ({ id: `cat-${c.id}`, label: categoryName(c, lang) }))} label={t("site.categories")} />}
      <div className="cr-cats">
        {sections.map(({ c, items: list }) => {
          const withImg = list.map((i) => ({ i, img: media(i.image_media_id) }));
          const thumbs = withImg.some((x) => x.img);
          return (
            <section key={c.id} id={`cat-${c.id}`} aria-labelledby={`cat-h-${c.id}`} className="cr-cat">
              <h2 id={`cat-h-${c.id}`} className="cr-display cr-lg cr-reveal">{categoryName(c, lang)}</h2>
              <ul className="cr-rows">
                {withImg.map(({ i, img }) => <Row key={i.id} i={i} lang={lang} now={now} tz={tz} changed={changed} t={t} img={img} thumbs={thumbs} />)}
              </ul>
            </section>
          );
        })}
      </div>
      {used.length > 0 && (
        <section aria-labelledby="allergens" className="cr-legend">
          <h2 id="allergens" className="cr-label">{t("site.allergenLegend")}</h2>
          <dl>
            {used.map((a) => (
              <div key={a}>
                <dt>{a}</dt>
                <dd>{allergenName(a, lang)}</dd>
              </div>
            ))}
          </dl>
        </section>
      )}
      <a href="#today" className="cr-pill cr-pill-line cr-totop">{t("site.toTop")}</a>
    </div>
  );
}
