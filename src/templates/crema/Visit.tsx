"use client";
import Image from "next/image";
import { weekdayLabel } from "@/src/domain/format";
import { WEEKDAYS, type DayHours, type SiteState, type WeekHours, type Weekday } from "@/src/domain/types";
import { useLang } from "@/src/i18n";
import { formatDate, hhmm, localDate, localWeekday } from "@/src/time";
import { InstagramIcon, PhoneIcon, pick, PinIcon, Status } from "./bits";

/** Accepts "agala.cafe", "@agala.cafe" or a profile URL. */
export function instagram(value: string): { url: string; handle: string } {
  const handle = value.trim().replace(/^https?:\/\/(www\.)?instagram\.com\//, "").replace(/^@/, "").replace(/\/.*$/, "");
  return { url: `https://instagram.com/${encodeURIComponent(handle)}`, handle };
}

const sameHours = (a: DayHours | null, b: DayHours | null) => (a === null || b === null ? a === b : a.open === b.open && a.close === b.close);

/** Neighbouring days with the same hours as one row: Monday to Friday, Saturday, Sunday for most cafés. */
export function hourGroups(hours: WeekHours): { days: Weekday[]; hours: DayHours | null }[] {
  const out: { days: Weekday[]; hours: DayHours | null }[] = [];
  for (const d of WEEKDAYS) {
    const last = out[out.length - 1];
    if (last && sameHours(last.hours, hours[d])) last.days.push(d);
    else out.push({ days: [d], hours: hours[d] });
  }
  return out;
}

/**
 * One framed card: a photo on the left when the gallery has a second one, and on the paper beside it the address, the
 * open/closed answer, the week's hours (neighbouring days with the same hours share a row, today's row marked), upcoming
 * closures and the actions (map, call, Instagram).
 */
export function Visit({ state, now, photo }: { state: SiteState; now: number; photo: string | null }) {
  const { lang, t } = useLang();
  const v = state.venue;
  const today = localWeekday(new Date(now), v.tz);
  const todayDate = localDate(new Date(now), v.tz);
  const upcoming = state.holidays.filter((h) => h.date >= todayDate).sort((a, b) => a.date.localeCompare(b.date));
  const ig = v.instagram ? instagram(v.instagram) : null;
  return (
    <section id="visit" aria-labelledby="visit-h" className="cr-wrap cr-section cr-visit">
      <div className="cr-bezel cr-reveal">
        <div className={`cr-bezel-inner cr-visit-card${photo ? " has-photo" : ""}`}>
          {photo && (
            <div className="cr-visit-photo">
              <Image src={photo} alt={t("site.galleryPhoto", { name: v.name, n: 2 })} fill sizes="(min-width: 1024px) 45vw, 100vw" className="cr-cover" />
            </div>
          )}
          <div className="cr-visit-body">
            <div>
              <h2 id="visit-h" className="cr-display cr-md">{t("site.visit")}</h2>
              {v.address && <p className="cr-address">{v.address}</p>}
              <div className="cr-visit-status"><Status state={state} now={now} /></div>
            </div>
            <div>
              <h3 className="cr-label">{t("site.hours")}</h3>
              <dl className="cr-hours">
                {hourGroups(v.hours).map((g) => {
                  const first = g.days[0];
                  const last = g.days[g.days.length - 1];
                  return (
                    <div key={first} aria-current={g.days.includes(today) ? "date" : undefined} suppressHydrationWarning>
                      <dt>{first === last ? weekdayLabel(first, lang) : `${weekdayLabel(first, lang)} – ${weekdayLabel(last, lang)}`}</dt>
                      <dd>{g.hours ? `${hhmm(g.hours.open)}–${hhmm(g.hours.close)}` : t("site.closedDay")}</dd>
                    </div>
                  );
                })}
              </dl>
            </div>
            {upcoming.length > 0 && (
              <div>
                <h3 className="cr-label">{t("site.holidays")}</h3>
                <ul className="cr-holidays">
                  {upcoming.map((h) => {
                    const note = pick(lang, h.note_bg, h.note_en);
                    return <li key={h.id}><b>{formatDate(h.date, lang)}</b>{note && ` · ${note}`}</li>;
                  })}
                </ul>
              </div>
            )}
            {(v.maps_url || v.phone || ig) && (
              <ul className="cr-actions">
                {v.maps_url && <li><a href={v.maps_url} target="_blank" rel="noopener noreferrer" className="cr-pill cr-pill-ink"><PinIcon />{t("site.map")}</a></li>}
                {v.phone && <li><a href={`tel:${v.phone.replace(/[^\d+]/g, "")}`} className="cr-pill cr-pill-line"><PhoneIcon />{t("site.call")} <span className="cr-nowrap">{v.phone}</span></a></li>}
                {ig && <li><a href={ig.url} target="_blank" rel="noopener noreferrer" className="cr-pill cr-pill-line"><InstagramIcon /><span translate="no">@{ig.handle}</span></a></li>}
              </ul>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
