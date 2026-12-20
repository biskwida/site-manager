"use client";
import { visibleItems } from "@/src/domain/effective";
import { itemName } from "@/src/domain/format";
import type { SiteState } from "@/src/domain/types";
import { useLang } from "@/src/i18n";

/**
 * One slow band of names from the menu, in the display face with an accent dot between them. Duplicated once so the loop is
 * seamless; aria-hidden on the copy so a screen reader hears each name once. Nothing for a menu with fewer than four names
 * (the band would show its own seam).
 */
export function Marquee({ state, now }: { state: SiteState; now: number }) {
  const { lang } = useLang();
  const catPos = new Map(state.categories.filter((c) => c.active).map((c) => [c.id, c.position]));
  const names = [
    ...new Set(
      visibleItems(state.items, now)
        .filter((i) => catPos.has(i.category_id))
        .sort((a, b) => (catPos.get(a.category_id) ?? 0) - (catPos.get(b.category_id) ?? 0) || a.position - b.position)
        .map((i) => itemName(i, lang)),
    ),
  ].slice(0, 12);
  if (names.length < 4) return null;
  const row = (hidden: boolean) => (
    <ul aria-hidden={hidden || undefined} className="cr-marquee-row">
      {names.map((name) => (
        <li key={name}>
          <span className="cr-display cr-marquee-name">{name}</span>
          <span aria-hidden="true" className="cr-marquee-dot" />
        </li>
      ))}
    </ul>
  );
  return (
    <div className="cr-marquee">
      <div className="cr-marquee-track">
        {row(false)}
        {row(true)}
      </div>
    </div>
  );
}
