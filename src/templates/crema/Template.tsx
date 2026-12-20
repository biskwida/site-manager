"use client";
import type { CSSProperties } from "react";
import { liveAnnouncements } from "@/src/domain/effective";
import { useLang } from "@/src/i18n";
import type { TemplateProps } from "../index";
import { capAccent, ensureContrast, mixHex } from "../shared/color";
import { groundFor, onGround, type Ground } from "../shared/ground";
import { mediaUrl } from "../shared/media";
import { useLiveSite, useNow } from "../shared/useLiveSite";
import { pick, type MediaLookup } from "./bits";
import { fontVars } from "./fonts";
import { Footer } from "./Footer";
import { Gallery } from "./Gallery";
import { Hero } from "./Hero";
import { Marquee } from "./Marquee";
import { MenuList } from "./MenuList";
import { Moment } from "./Moment";
import { Nav } from "./Nav";
import { Tiles } from "./Tiles";
import { Visit } from "./Visit";
import "./styles.css";

const ACCENT_RE = /^#[0-9a-f]{6}$/i;
/** sRGB of the two papers in styles.css (--cr-bg, --cr-bg-2), for the contrast maths. */
const CREAM = "#faf5ed";
const CREAM_2 = "#f4ece0";

/** Passive "this is a draft" note; the page renders the real Apply/Reject banner outside the template. */
function DraftNote({ summary_bg, summary_en }: { summary_bg: string; summary_en: string }) {
  const { lang, t } = useLang();
  return (
    <div role="status" className="cr-draft">
      <p className="cr-wrap cr-draft-inner">
        <span className="cr-draft-badge">{t("site.draft")}</span>
        <span>{lang === "bg" ? summary_bg : summary_en}</span>
      </p>
    </div>
  );
}

/**
 * The accent as it is used on the page. Buttons are espresso ink, so the accent only marks things: the open dot, the marquee
 * dots, the focus ring and the "special" tag.
 * - soft: 12% accent on the cream paper (OKLab), the tag fill.
 * - text: OKLCH lightness capped at 0.5 and chroma at 0.14, then darkened until it reads >= 4.9:1 on --cr-bg-2 (so more on
 *   --cr-bg) and >= 4.5:1 on its own soft tint.
 * Computed here rather than with CSS relative colour syntax; test/template-crema.test.ts sweeps the colour space.
 */
export function accentVars(accent: string) {
  const soft = mixHex(accent, CREAM, 0.12);
  const text = ensureContrast(ensureContrast(capAccent(accent, { maxL: 0.5, maxC: 0.14 }), CREAM_2, 4.9, "darken"), soft, 4.5, "darken");
  return { "--cr-accent-text": text, "--cr-accent-soft": soft };
}

/**
 * The owner's background (shared/ground.ts): paper, the second paper, the bezel, ink and soft ink from the ground; the accent
 * as text moved until it reads >= 4.5:1 on both papers (lighter on a dark ground), its soft tint mixed into the ground.
 * Nothing without a background, so the cream palette above stays exactly as it is.
 */
export function groundVars(g: Ground | null, accent: string): Record<string, string> {
  if (!g) return {};
  const soft = mixHex(accent, g.bg, 0.12);
  return {
    "--cr-bg": g.bg,
    "--cr-bg-2": g.bg2,
    "--cr-raised": mixHex(g.ink, g.bg, 0.16),
    "--cr-ink": g.ink,
    "--cr-ink-soft": g.inkSoft,
    "--cr-ink-mute": g.inkSoft,
    "--cr-accent-text": onGround(accent, g, [g.bg, g.bg2, soft]),
    "--cr-accent-soft": soft,
    "--cr-photo-blend": g.dark ? "normal" : "multiply",
    colorScheme: g.dark ? "dark" : "light",
  };
}

/** Crema: cream paper, espresso ink, a floating glass bar and photo-backed tiles (Prata + Golos Text). */
export function Template({ state: initial, now: initialNow, slug, page, draft, live, feedUrl, preview = false }: TemplateProps) {
  const { lang } = useLang();
  const { state, changed } = useLiveSite(initial, feedUrl, live);
  const now = useNow(initialNow);
  const accent = ACCENT_RE.test(state.venue.theme.accent) ? state.venue.theme.accent : "#1e6e4b";
  const media: MediaLookup = (id) => mediaUrl(id ? state.media.find((m) => m.id === id) : null, { preview });
  const news = liveAnnouncements(state.announcements, now);
  const gallery = state.media
    .filter((m) => m.is_gallery)
    .sort((a, b) => a.position - b.position)
    .flatMap((m) => {
      const src = media(m.id);
      return src ? [{ id: m.id, src }] : [];
    });
  return (
    <div className={`tpl-crema ${fontVars}`} style={{ "--accent": accent, ...accentVars(accent), ...groundVars(groundFor(state.venue.theme.background), accent) } as CSSProperties} data-page={page}>
      {draft && <DraftNote summary_bg={draft.summary_bg} summary_en={draft.summary_en} />}
      <Nav state={state} slug={slug} page={page} media={media} />
      {news.length > 0 && (
        <div className="cr-news">
          <p className="cr-news-pill">
            <span aria-hidden="true" className="cr-dot cr-dot-open" />
            <span>{news.map((a) => pick(lang, a.text_bg, a.text_en)).join(" · ")}</span>
          </p>
        </div>
      )}
      <main id="main" className="cr-main">
        <Hero state={state} slug={slug} page={page} now={now} media={media} />
        {page === "home" ? (
          <>
            <Tiles variant="specials" state={state} now={now} changed={changed} media={media} slug={slug} />
            <Tiles variant="highlights" state={state} now={now} changed={changed} media={media} slug={slug} />
            <Marquee state={state} now={now} />
            <Moment state={state} photo={gallery[0]?.src ?? null} />
            <Gallery name={state.venue.name} photos={gallery.slice(2)} />
            <Visit state={state} now={now} photo={gallery[1]?.src ?? null} />
          </>
        ) : (
          <MenuList state={state} now={now} changed={changed} media={media} />
        )}
      </main>
      <Footer state={state} now={now} slug={slug} feedUrl={feedUrl} media={media} />
    </div>
  );
}
