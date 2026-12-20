"use client";
import type { CSSProperties } from "react";
import Image from "next/image";
import { useLang } from "@/src/i18n";

/** Photos per row from 1024 px: up to four in one row; more than four in rows of four or three, whichever leaves the fuller last row. */
export function columns(count: number): number {
  if (count <= 4) return Math.max(1, count);
  return count % 4 === 0 || count % 4 === 3 ? 4 : 3;
}

/**
 * The rest of the gallery (the first photo is the slow moment, the second sits in the visit card): a strip of framed photos
 * that snaps sideways on a phone and becomes centred rows from 1024 px. Nothing at all when no photos are left.
 */
export function Gallery({ name, photos }: { name: string; photos: { id: string; src: string }[] }) {
  const { t } = useLang();
  if (photos.length === 0) return null;
  return (
    <section aria-labelledby="gallery" className="cr-section cr-gallery">
      <h2 id="gallery" className="cr-sr">{t("site.gallery")}</h2>
      <ul className="cr-strip" style={{ "--cr-cols": columns(photos.length) } as CSSProperties}>
        {photos.map((p, n) => (
          <li key={p.id} className="cr-bezel cr-reveal">
            <div className="cr-bezel-inner cr-strip-photo">
              <Image src={p.src} alt={t("site.galleryPhoto", { name, n: n + 3 })} fill sizes="(min-width: 1024px) 30vw, 80vw" className="cr-cover" />
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
