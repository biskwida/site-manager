"use client";
import Image from "next/image";
import Link from "next/link";
import { isSoldOut, visibleItems } from "@/src/domain/effective";
import { formatPrice, itemName } from "@/src/domain/format";
import type { Item, SiteState } from "@/src/domain/types";
import { useLang } from "@/src/i18n";
import { localTime } from "@/src/time";
import { pageHref } from "../shared/links";
import type { Changed } from "../shared/types";
import { Btn, Flash, type MediaLookup } from "./bits";

type Props = { variant: "specials" | "highlights"; state: SiteState; now: number; changed: Changed; media: MediaLookup; slug: string };

/**
 * Photo-backed tiles on the second paper, never white cards. Three tiles make the bento (one tall, two stacked); any other
 * count is a plain two-column grid of wide tiles. A tile without a photo is text only. Every tile leads to its category on
 * the menu page.
 * - specials: today's live specials, with "until 15:00" and the sold-out mark.
 * - highlights: up to three picks from the menu (dishes with a photo first), and the button to the full menu.
 */
export function Tiles({ variant, state, now, changed, media, slug }: Props) {
  const { lang, t } = useLang();
  const tz = state.venue.tz;
  const items = visibleItems(state.items, now);
  const catPos = new Map(state.categories.filter((c) => c.active).map((c) => [c.id, c.position]));
  const picks: { i: Item; img: string | null }[] =
    variant === "specials"
      ? items.filter((i) => i.is_special).sort((a, b) => a.position - b.position).map((i) => ({ i, img: media(i.image_media_id) }))
      : items
          .filter((i) => !i.is_special && catPos.has(i.category_id))
          .map((i) => ({ i, img: media(i.image_media_id) }))
          .sort((a, b) => Number(!a.img) - Number(!b.img) || (catPos.get(a.i.category_id) ?? 0) - (catPos.get(b.i.category_id) ?? 0) || a.i.position - b.i.position)
          .slice(0, 3);
  if (picks.length === 0) return null;
  const bento = picks.length === 3;
  const id = variant === "specials" ? "specials" : "highlights";
  return (
    <section aria-labelledby={id} className="cr-wrap cr-section">
      <h2 id={id} className="cr-display cr-lg cr-reveal">{t(variant === "specials" ? "site.specials" : "site.highlights")}</h2>
      <ul className={`cr-tiles ${bento ? "is-bento" : "is-grid"}`}>
        {picks.map(({ i, img }, n) => {
          const sold = isSoldOut(i, now);
          const desc = lang === "bg" ? i.desc_bg : i.desc_en;
          const tall = bento && n === 0;
          return (
            <li key={i.id} className="cr-reveal">
              <Link href={`${pageHref(slug, "menu")}#cat-${i.category_id}`} className={`cr-tile cr-lift${tall ? " is-tall" : ""}${img ? "" : " is-plain"}`}>
                <Flash at={changed.get(i.id)} />
                {img && (
                  <div className="cr-tile-photo">
                    <Image src={img} alt="" fill sizes={tall ? "(min-width: 768px) 44vw, 92vw" : "(min-width: 768px) 20vw, 44vw"} className="cr-cover" />
                  </div>
                )}
                <div className="cr-tile-body">
                  <h3 className="cr-display cr-tile-name">{itemName(i, lang)}</h3>
                  {desc && <p className="cr-tile-desc">{desc}</p>}
                  <p className="cr-tile-foot">
                    <span className={`cr-price${sold ? " is-sold" : ""}`}>{formatPrice(i.price_eur, lang)}</span>
                    {sold && <span className="cr-tag cr-tag-muted">{t("site.soldOut")}</span>}
                    {variant === "specials" && i.special_expires_at && <span className="cr-mute">{t("site.specialUntil", { time: localTime(new Date(i.special_expires_at), tz) })}</span>}
                  </p>
                </div>
              </Link>
            </li>
          );
        })}
      </ul>
      {variant === "highlights" && (
        <div className="cr-after">
          <Btn href={pageHref(slug, "menu")} variant="outline">{t("site.fullMenu").replace(/\s*→\s*$/, "")}</Btn>
        </div>
      )}
    </section>
  );
}
