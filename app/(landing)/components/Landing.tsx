"use client";
// The getclaudia.app landing page, built from the approved mockup (design canvas "Landing page (EN), interactive", 2026-12-21):
// hero with the demo video, the try-it chat, four businesses, before/after photo, "all of this" job tiles, Google (coming soon), "Nothing goes
// live without you", pricing, questions and the closing call to action. Every string is in src/landing/copy.ts (EN + BG).
import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { motion, useReducedMotion } from "motion/react";
import { ClaudiaLogo } from "@/app/components/ClaudiaLogo";
import { startPath } from "@/src/auth/start-links";
import { BUSINESS_KEYS, copy, COFFIQUE_URL, trialLine, type Copy, type Lang } from "@/src/landing/copy";
import { LANG_STORAGE_KEY, persistLang, resolveClientLang } from "@/src/landing/lang";
import { ChatDemo } from "./ChatDemo";

const EASE = [0.23, 1, 0.32, 1] as const;

/** localStorage, or null when the browser blocks it (reading the property itself can throw). */
function safeStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export interface LandingProps {
  /** The language the server chose (?lang=, the claudia-lang cookie, Accept-Language, English). The visitor's saved choice can still replace it after hydration. */
  initialLang: Lang;
  /** A signed-in visitor sees "Dashboard" instead of "Log in". */
  signedIn: boolean;
  /** NEXT_PUBLIC_CONTACT_EMAIL; null hides the "Talk to us" line. */
  contactEmail: string | null;
  /** TRIAL_REQUIRES_CARD: "no card" is part of the trial line only when no card is asked for. */
  requiresCard: boolean;
  /** https://t.me/<TELEGRAM_BOT_USERNAME>; null hides the footer's Telegram link. */
  telegramUrl: string | null;
}

export function Landing({ initialLang, signedIn, contactEmail, requiresCard, telegramUrl }: LandingProps) {
  const [lang, setLang] = useState<Lang>(initialLang);
  useEffect(() => {
    // Read once on mount: the server cannot see localStorage.
    try {
      const next = resolveClientLang({ search: window.location.search, stored: localStorage.getItem(LANG_STORAGE_KEY), initial: initialLang });
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setLang(next);
    } catch {
      /* no storage: keep the server's language */
    }
  }, [initialLang]);
  useEffect(() => {
    document.documentElement.lang = lang;
    persistLang(lang, { storage: safeStorage(), setCookie: (c) => void (document.cookie = c), secure: location.protocol === "https:" });
  }, [lang]);
  const t = copy[lang];
  const start = startPath("/start", { lang });
  return (
    // `lang` here (not only on <html>) so the server's HTML already announces the right language before hydration.
    <div lang={lang} className="contents">
      <Nav t={t} start={start} signedIn={signedIn} onToggle={() => setLang(lang === "en" ? "bg" : "en")} />
      <main>
        <Hero t={t} lang={lang} start={start} requiresCard={requiresCard} />
        <Section id="how" labelledBy="how-h">
          <Reveal className="mb-[clamp(28px,4vw,48px)]">
            <h2 id="how-h" className="lp-h1">{t.how.h}</h2>
            <p className="lp-lead mt-3 max-w-[52ch]">{t.how.sub}</p>
          </Reveal>
          <ChatDemo t={t} lang={lang} />
        </Section>
        <Businesses t={t} />
        <Photo t={t} />
        <Jobs t={t} />
        <Google t={t} />
        <Trust t={t} />
        <Pricing t={t} lang={lang} />
        <Faq t={t} />
        <Closing t={t} start={start} contactEmail={contactEmail} requiresCard={requiresCard} />
      </main>
      <Footer t={t} contactEmail={contactEmail} telegramUrl={telegramUrl} />
    </div>
  );
}

const Section = ({ id, labelledBy, className = "", children }: { id?: string; labelledBy: string; className?: string; children: React.ReactNode }) => (
  <section id={id} aria-labelledby={labelledBy} className={`mx-auto max-w-[1200px] px-6 pb-[clamp(72px,9vw,128px)] ${className}`}>
    {children}
  </section>
);

/** Fade-up on first view; static under reduced motion. */
function Reveal({ children, delay = 0, className = "" }: { children: React.ReactNode; delay?: number; className?: string }) {
  const reduce = useReducedMotion();
  return (
    <motion.div
      className={className}
      initial={reduce ? false : { opacity: 0, y: 18 }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, amount: 0.2 }}
      transition={{ duration: 0.6, delay, ease: EASE }}
    >
      {children}
    </motion.div>
  );
}

const Arrow = ({ size = 20 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M5 12h14M13 6l6 6-6 6" />
  </svg>
);

/** "Run it all from <plum>one chat.</plum>": the second half of a title in the accent colour. */
const Two = ({ a, b }: { a: string; b: string }) => (
  <>
    {a}
    <span className="text-lp-accent">{b}</span>
  </>
);

function Nav({ t, start, signedIn, onToggle }: { t: Copy; start: string; signedIn: boolean; onToggle: () => void }) {
  return (
    <header className="lp-nav-glass sticky top-0 z-20">
      <div className="mx-auto flex max-w-[1200px] items-center justify-between gap-4 px-6 py-3.5 max-sm:px-4">
        <a href="#top" className="inline-flex min-h-11 items-center">
          <ClaudiaLogo height={48} className="max-[480px]:h-[42px] max-[480px]:w-auto" />
        </a>
        <nav aria-label={t.nav.menu} className="flex items-center gap-[clamp(10px,2.2vw,28px)] font-semibold">
          <a className="lp-nav-sec hover:text-lp-accent" href="#how">{t.nav.how}</a>
          <a className="lp-nav-sec hover:text-lp-accent" href="#jobs">{t.nav.jobs}</a>
          <a className="lp-nav-sec hover:text-lp-accent" href="#pricing">{t.nav.pricing}</a>
          <a className="lp-nav-sec hover:text-lp-accent" href="#questions">{t.nav.questions}</a>
          <button type="button" onClick={onToggle} aria-label={t.nav.langLabel} className="-mx-1 min-h-11 px-2 hover:text-lp-accent">
            {t.nav.lang}
          </button>
          <Link href={signedIn ? "/dashboard" : "/login"} className="inline-flex min-h-11 items-center whitespace-nowrap hover:text-lp-accent max-[400px]:hidden">
            {signedIn ? t.nav.dashboard : t.nav.login}
          </Link>
          <Link href={start} className="lp-btn lp-btn-primary min-h-11 px-[clamp(16px,2vw,22px)]">
            {t.nav.start}
          </Link>
        </nav>
      </div>
    </header>
  );
}

function Hero({ t, lang, start, requiresCard }: { t: Copy; lang: Lang; start: string; requiresCard: boolean }) {
  const reduce = useReducedMotion();
  // The server always renders the hidden start state (it cannot know the visitor's motion setting), so the client must always
  // animate out of it. Under reduced motion that happens at once.
  const rise = (i: number) => ({
    initial: { opacity: 0, y: 24 },
    animate: { opacity: 1, y: 0 },
    transition: reduce ? { duration: 0 } : { duration: 0.8, delay: 0.08 * i, ease: EASE },
  });
  return (
    <section id="top" className="mx-auto flex max-w-[1200px] flex-wrap items-center gap-x-14 gap-y-10 px-6 pt-[clamp(32px,5vw,72px)] pb-[clamp(64px,8vw,112px)]">
      <div className="min-w-0 flex-[1_1_400px]">
        <motion.p {...rise(0)} className="mb-6 inline-block">
          <a href={COFFIQUE_URL} className="inline-block rounded-[20px] bg-lp-accent-soft px-4 py-2 text-sm font-semibold hover:underline">
            {t.hero.badge}
          </a>
        </motion.p>
        <motion.h1 {...rise(1)} className="lp-display text-balance text-[clamp(36px,4vw,48px)] leading-[1.167]">
          <Two a={t.hero.h1a} b={t.hero.h1b} />
        </motion.h1>
        <motion.p {...rise(2)} className="lp-lead mt-6 max-w-[36ch]">
          <span className="font-semibold text-lp-ink">{t.hero.subStrong}</span>
          {t.hero.sub}
        </motion.p>
        <motion.div {...rise(3)} className="mt-8 flex flex-wrap items-center gap-x-6 gap-y-3.5">
          <Link href={start} className="lp-btn lp-btn-primary min-h-14 px-[30px]">
            {t.nav.start}
            <Arrow />
          </Link>
          <a href="#how" className="lp-link">
            {t.hero.how}
          </a>
        </motion.div>
        <motion.p {...rise(3)} className="mt-[18px] max-w-[46ch] text-sm text-lp-ink-2">
          <span className="font-semibold text-lp-ink">{trialLine(t, requiresCard)}</span>
          <br />
          {t.hero.from}
        </motion.p>
      </div>
      <motion.figure {...rise(2)} id="demo" className="relative m-0 min-w-0 flex-[1.5_1_520px]">
        <Video t={t} lang={lang} />
        <figcaption className="mt-3.5 text-center text-sm text-lp-ink-2">{t.hero.caption}</figcaption>
      </motion.figure>
    </section>
  );
}

/** The real product video. Shows its first frame with a play button; one tap plays it with sound and controls. */
function Video({ t, lang }: { t: Copy; lang: Lang }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  // A new language is a new video: back to the still with the play button.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => setPlaying(false), [lang]);
  const play = () => {
    const v = ref.current;
    if (!v) return;
    v.muted = false;
    v.controls = true;
    v.currentTime = 0;
    setPlaying(true);
    v.play().catch(() => setPlaying(false));
  };
  return (
    <div className="relative overflow-hidden rounded-[clamp(20px,2.4vw,30px)] bg-lp-bg-2 shadow-[0_50px_90px_-50px_rgb(75_45_89/0.5),0_0_0_1px_var(--lp-line)]">
      <video
        key={lang}
        ref={ref}
        className="block aspect-video w-full"
        src={lang === "bg" ? "/landing/claudia-demo-bg.mp4" : "/landing/claudia-demo.mp4"}
        poster={lang === "bg" ? "/landing/poster-bg.jpg" : "/landing/poster.jpg"}
        aria-label={t.hero.videoLabel}
        playsInline
        preload="metadata"
        onEnded={() => setPlaying(false)}
      />
      {!playing ? (
        <button type="button" className="lp-play" aria-label={t.hero.play} onClick={play}>
          <svg viewBox="0 0 24 24" aria-hidden className="ml-[4%] size-[38%]">
            <path d="M8 5.5v13l11-6.5z" fill="#fff" />
          </svg>
        </button>
      ) : null}
    </div>
  );
}

const BZ_PHOTOS: Record<(typeof BUSINESS_KEYS)[number], string> = {
  bakery: "/landing/photos/bakery.jpg",
  bistro: "/landing/photos/bistro.jpg",
  barber: "/landing/photos/barber.jpg",
  flowers: "/landing/photos/flowers.jpg",
};

function Businesses({ t }: { t: Copy }) {
  return (
    <Section id="business" labelledBy="biz-h">
      <Reveal className="mb-[clamp(28px,4vw,48px)] flex flex-wrap items-end justify-between gap-x-10 gap-y-3">
        <h2 id="biz-h" className="lp-h1 max-w-[18ch]">
          <Two a={t.business.h1} b={t.business.h2} />
        </h2>
        <p className="lp-lead max-w-[36ch]">{t.business.sub}</p>
      </Reveal>
      <ul className="lp-bz">
        {BUSINESS_KEYS.map((k, i) => {
          const it = t.business.items[i];
          return (
            <li key={k}>
              <Reveal delay={i * 0.06}>
                <figure>
                  <Image src={BZ_PHOTOS[k]} alt={it.alt} width={1000} height={667} sizes="(min-width: 900px) 280px, 50vw" className="aspect-[3/2] w-full rounded-3xl object-cover" />
                  <figcaption>
                    <p className="mt-3.5 font-semibold">{it.name}</p>
                    <p className="lp-say">{it.say}</p>
                  </figcaption>
                </figure>
              </Reveal>
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

const Ticks = ({ items, className = "" }: { items: readonly React.ReactNode[]; className?: string }) => (
  <ul className={`lp-ticks flex flex-col gap-3 ${className}`}>
    {items.map((x, i) => (
      <li key={i}>
        <span>{x}</span>
      </li>
    ))}
  </ul>
);

function Photo({ t }: { t: Copy }) {
  return (
    <Section id="photo" labelledBy="photo-h" className="flex flex-wrap items-center gap-x-[72px] gap-y-9">
      <Reveal className="min-w-0 flex-[1_1_400px]">
        <h2 id="photo-h" className="lp-h1 max-w-[15ch]">
          <Two a={t.photo.h1} b={t.photo.h2} />
        </h2>
        <p className="lp-lead mt-3.5 max-w-[40ch]">{t.photo.sub}</p>
        <Ticks items={t.photo.ticks} className="mt-6 max-w-[44ch]" />
      </Reveal>
      <Reveal className="mx-auto min-w-0 max-w-[460px] flex-[1_1_340px] min-[881px]:order-first">
        <Compare t={t} />
      </Reveal>
    </Section>
  );
}

/** Before/after slider: drag anywhere on the picture, or use the arrow keys on the hidden range. It sweeps once when first seen. */
function Compare({ t }: { t: Copy }) {
  const box = useRef<HTMLDivElement>(null);
  const range = useRef<HTMLInputElement>(null);
  const touched = useRef(false);
  const drag = useRef(false);
  const set = (p: number) => {
    const v = Math.max(0, Math.min(100, p));
    box.current?.style.setProperty("--p", `${v}%`);
    if (range.current && Math.round(Number(range.current.value)) !== Math.round(v)) range.current.value = String(Math.round(v));
  };
  const fromX = (x: number) => {
    const r = box.current?.getBoundingClientRect();
    if (r?.width) set(((x - r.left) / r.width) * 100);
  };
  useEffect(() => {
    const el = box.current;
    if (!el || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches || !("IntersectionObserver" in window)) return;
    let raf = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const keys = [
      [0, 50],
      [0.3, 26],
      [0.72, 68],
      [1, 50],
    ];
    const sweep = () => {
      let t0 = 0;
      const step = (ts: number) => {
        if (touched.current) return;
        if (!t0) t0 = ts;
        const k = Math.min(1, (ts - t0) / 2200);
        for (let i = 1; i < keys.length; i++) {
          if (k <= keys[i][0]) {
            let u = (k - keys[i - 1][0]) / (keys[i][0] - keys[i - 1][0]);
            u = u * u * (3 - 2 * u);
            set(keys[i - 1][1] + (keys[i][1] - keys[i - 1][1]) * u);
            break;
          }
        }
        if (k < 1) raf = requestAnimationFrame(step);
      };
      raf = requestAnimationFrame(step);
    };
    const io = new IntersectionObserver(
      (e) => {
        if (e[0]?.isIntersecting) {
          timer = setTimeout(sweep, 350);
          io.disconnect();
        }
      },
      { threshold: 0.6 },
    );
    io.observe(el);
    return () => {
      io.disconnect();
      clearTimeout(timer);
      cancelAnimationFrame(raf);
    };
  }, []);
  return (
    <>
      <div
        ref={box}
        className="lp-cmp shadow-[0_40px_70px_-44px_rgb(53_44_58/0.55)]"
        onPointerDown={(e) => {
          touched.current = true;
          drag.current = true;
          e.currentTarget.setPointerCapture?.(e.pointerId);
          fromX(e.clientX);
        }}
        onPointerMove={(e) => drag.current && fromX(e.clientX)}
        onPointerUp={() => (drag.current = false)}
        onPointerCancel={() => (drag.current = false)}
      >
        <Image className="a" src="/landing/photos/photo-after.jpg" alt={t.photo.afterAlt} width={1600} height={2005} sizes="(min-width: 1024px) 800px, 130vw" />
        <Image className="b" src="/landing/photos/photo-before.jpg" alt={t.photo.beforeAlt} width={800} height={1000} sizes="460px" />
        <span className="lay-b" aria-hidden>
          <span className="tag l">{t.photo.yours}</span>
        </span>
        <span className="lay-a" aria-hidden>
          <span className="tag r">{t.photo.hers}</span>
        </span>
        <input
          ref={range}
          type="range"
          min={0}
          max={100}
          defaultValue={50}
          aria-label={t.photo.range}
          onInput={(e) => {
            touched.current = true;
            set(Number(e.currentTarget.value));
          }}
        />
        <span className="line" aria-hidden>
          <span className="knob">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#684479" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
              <path d="M9 7l-5 5 5 5M15 7l5 5-5 5" />
            </svg>
          </span>
        </span>
      </div>
      <p className="mt-3.5 text-center text-sm text-lp-ink-2">{t.photo.hint}</p>
    </>
  );
}

const TickDot = () => (
  <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden className="flex-none">
    <circle cx="12" cy="12" r="11" fill="#684479" />
    <path d="M7 12.5l3.4 3.4L17 9" fill="none" stroke="#fff" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

const Wave = () => (
  <svg width="62" height="18" viewBox="0 0 62 18" aria-hidden className="flex-none">
    <g fill="currentColor">
      {[6, 12, 18, 10, 14, 18, 8, 16, 12, 6, 12].map((h, i) => (
        <rect key={i} x={i * 6} y={(18 - h) / 2} width="3" height={h} rx="1.5" />
      ))}
    </g>
  </svg>
);

/** One row of a small drawn list: name, price (or hours), and the old value struck through when it just changed. */
const MiniRow = ({ r }: { r: string[] }) => (
  <div className={`lp-mrow ${r[2] ? "hi" : ""}`}>
    <span>{r[0]}</span>
    <span className="whitespace-nowrap">
      {r[2] ? <s>{r[2]}</s> : null}
      {r[1]}
    </span>
  </div>
);

function Tile({ span, soon, title, line, extra, children }: { span: "s7" | "s5" | "s4"; soon?: boolean; title: string; line: string; extra?: React.ReactNode; children: React.ReactNode }) {
  return (
    <article className={`lp-jt ${span} ${soon ? "soon" : ""}`}>
      <div>
        <h3 className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          {title}
          {extra}
        </h3>
        <p className="mt-1 text-lp-ink-2">{line}</p>
      </div>
      <div className="mt-auto">{children}</div>
    </article>
  );
}

/** "One chat does all of this.": seven drawn tiles (the mockup's Jobs B board, Tanya's pick). The Google tile is "Coming soon". */
function Jobs({ t }: { t: Copy }) {
  const j = t.jobs;
  return (
    <Section id="jobs" labelledBy="jobs-h">
      <Reveal className="mb-[clamp(28px,4vw,48px)] flex flex-wrap items-end justify-between gap-x-10 gap-y-3">
        <h2 id="jobs-h" className="lp-h1">
          <Two a={j.h1} b={j.h2} />
        </h2>
        <p className="lp-lead max-w-[36ch]">{j.sub}</p>
      </Reveal>
      <Reveal className="lp-bento">
        <Tile span="s7" title={j.web.t} line={j.web.d}>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-3.5">
            <div className="flex min-w-0 flex-[1_1_240px] flex-col gap-2">
              <p className="lp-bub me flex max-w-full flex-wrap items-center gap-x-3 gap-y-1.5">
                <span className="sr-only">{j.web.voiceLabel}: </span>
                <Wave />
                <span>{j.web.voice}</span>
              </p>
              <p className="lp-bub c">{j.web.reply}</p>
            </div>
            <div className="min-w-0 flex-[1_1_260px]">
              <div className="lp-mini">
                <div className="lp-mhead">
                  <span className="text-sm font-semibold">{j.web.menu}</span>
                  <span className="lp-badge">{j.live}</span>
                </div>
                <div className="px-1.5 pt-1.5 pb-2">
                  {j.web.items.map((r) => (
                    <MiniRow key={r[0]} r={r} />
                  ))}
                </div>
              </div>
            </div>
          </div>
        </Tile>
        <Tile span="s5" title={j.photo.t} line={j.photo.d}>
          <div className="grid grid-cols-2 gap-2">
            <figure className="relative m-0">
              <Image src="/landing/photos/photo-before.jpg" alt={j.photo.beforeAlt} width={800} height={1000} sizes="240px" className="block aspect-square h-auto w-full rounded-[14px] object-cover" />
              <figcaption className="lp-phcap">{t.photo.yours}</figcaption>
            </figure>
            <figure className="relative m-0">
              <Image src="/landing/photos/photo-after.jpg" alt={j.photo.afterAlt} width={1600} height={2005} sizes="240px" className="block aspect-square h-auto w-full rounded-[14px] object-cover" />
              <figcaption className="lp-phcap">{t.photo.hers}</figcaption>
            </figure>
          </div>
        </Tile>
        <Tile span="s4" title={j.caption.t} line={j.caption.d}>
          <div className="lp-mini px-4 py-3.5">
            <p>{j.caption.text}</p>
            <p className="mt-2.5 flex flex-wrap gap-1.5">
              {j.caption.tags.map((x) => (
                <span key={x} className="lp-tag">{x}</span>
              ))}
            </p>
          </div>
        </Tile>
        <Tile span="s4" title={j.posted.t} line={j.posted.d}>
          <div className="flex flex-col gap-2">
            {["Instagram", "Facebook"].map((n) => (
              <div key={n} className="lp-dest">
                <TickDot />
                <span>
                  {n}
                  <i>{j.posted.done}</i>
                </span>
              </div>
            ))}
          </div>
        </Tile>
        <Tile span="s4" title={j.comments.t} line={j.comments.d}>
          <div className="lp-mini flex flex-col gap-2.5 px-4 py-3.5">
            <p>
              <span className="block text-sm font-semibold text-lp-ink-2">{j.comments.who}</span>
              {j.comments.q}
            </p>
            <p className="rounded-xl bg-lp-soft px-3 py-2.5">
              <span className="block text-sm font-semibold text-lp-accent">{j.comments.you}</span>
              {j.comments.a}
            </p>
          </div>
        </Tile>
        <Tile span="s7" title={j.plan.t} line={j.plan.d}>
          <div className="lp-wk">
            {j.plan.days.map((d, i) => {
              const kind = [0, 3, 5].includes(i) ? "on" : [1, 4].includes(i) ? "st" : "";
              return (
                <div key={d} className={kind}>
                  <b>{d}</b>
                  {kind === "on" ? j.plan.post : kind === "st" ? j.plan.story : null}
                </div>
              );
            })}
          </div>
        </Tile>
        <Tile span="s5" soon title={j.google.t} line={j.google.d} extra={<span className="lp-next">{j.soon}</span>}>
          <div className="lp-mini border-dashed border-[#bfa9cb]">
            <div className="lp-mhead border-dashed">
              <span className="text-sm font-semibold">{j.google.head}</span>
            </div>
            <div className="px-1.5 pt-1.5 pb-2">
              {j.google.rows.map((r) => (
                <MiniRow key={r[0]} r={r} />
              ))}
            </div>
          </div>
        </Tile>
      </Reveal>
    </Section>
  );
}

const Star = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
    <path d="M12 2.6l2.9 5.9 6.5.9-4.7 4.6 1.1 6.5-5.8-3.1-5.8 3.1 1.1-6.5L2.6 9.4l6.5-.9z" />
  </svg>
);

function Google({ t }: { t: Copy }) {
  const g = t.google;
  return (
    <Section id="google" labelledBy="google-h" className="flex flex-wrap items-center gap-x-[72px] gap-y-9">
      <Reveal className="min-w-0 flex-[1_1_400px]">
        <p className="lp-pill mb-4">{g.soon}</p>
        <h2 id="google-h" className="lp-h1 max-w-[16ch]">
          <Two a={g.h1} b={g.h2} />
        </h2>
        <p className="lp-lead mt-3.5 max-w-[42ch]">{g.sub}</p>
        <Ticks items={g.ticks} className="mt-6 max-w-[46ch]" />
        <p className="mt-5 max-w-[46ch] text-sm text-lp-ink-2">{g.note}</p>
      </Reveal>
      <Reveal className="mx-auto min-w-0 max-w-[460px] flex-[1_1_340px]">
        <div className="lp-card p-2 shadow-[0_40px_70px_-44px_rgb(53_44_58/0.55)]" role="img" aria-label={g.cardLabel}>
          <div className="flex items-center gap-3 p-3.5">
            <span className="flex size-10 flex-none items-center justify-center rounded-full bg-lp-soft text-lp-accent">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <path d="M12 21s-7-6.1-7-11.2A7 7 0 0 1 12 3a7 7 0 0 1 7 6.8C19 14.9 12 21 12 21z" />
                <circle cx="12" cy="10" r="2.6" />
              </svg>
            </span>
            <span className="min-w-0">
              <span className="block font-semibold">{g.onGoogle}</span>
              <span className="block text-sm text-lp-ink-2">{g.searchMaps}</span>
            </span>
          </div>
          <div className="border-t border-lp-line p-3.5">
            <span className="block text-sm font-semibold text-lp-ink-2">{g.hours}</span>
            <span className="block">{g.open}</span>
            <span className="lp-pill mt-2 px-2.5 py-0.5">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <path d="M5 12.5l4.5 4.5L19 7.5" />
              </svg>
              {g.same}
            </span>
          </div>
          <div className="border-t border-lp-line p-3.5">
            <span className="flex items-center gap-2.5">
              <span className="inline-flex gap-0.5 text-lp-accent">
                <Star />
                <Star />
                <Star />
                <Star />
                <Star />
              </span>
              <span className="text-sm text-lp-ink-2">{g.reviewer}</span>
            </span>
            <span className="mt-1.5 block">{g.review}</span>
            <span className="mt-3 block rounded-[18px] rounded-tl-md bg-lp-bg px-3.5 py-3">
              <span className="block text-sm font-semibold text-lp-ink-2">{g.drafted}</span>
              <span className="mt-0.5 block">{g.reply}</span>
              <span className="lp-pill mt-2 px-2.5 py-0.5">{g.waiting}</span>
            </span>
          </div>
        </div>
      </Reveal>
    </Section>
  );
}

function Trust({ t }: { t: Copy }) {
  return (
    <section aria-labelledby="trust-h" className="mx-auto max-w-[1200px] px-6">
      <div className="flex flex-wrap items-center gap-x-[72px] gap-y-10 rounded-[clamp(28px,4vw,44px)] bg-lp-accent-soft px-[clamp(24px,5vw,72px)] py-[clamp(36px,6vw,80px)]">
        <Reveal className="min-w-0 flex-[1_1_400px]">
          <h2 id="trust-h" className="lp-h1 max-w-[13ch]">{t.trust.h}</h2>
          <Ticks
            className="mt-7 max-w-[46ch] gap-3.5"
            items={t.trust.items.map((it) => (
              <>
                <b className="font-semibold">{it.t}</b> {it.d}
              </>
            ))}
          />
          <p className="mt-6">
            <a className="lp-link" href="#how">{t.trust.try}</a>
          </p>
        </Reveal>
        <Reveal className="mx-auto min-w-0 max-w-[400px] flex-[1_1_300px]">
          <Image src="/landing/photos/phone.jpg" alt={t.trust.phoneAlt} width={506} height={1024} sizes="400px" className="block aspect-[4/5] h-auto w-full rounded-[28px] object-cover object-[50%_46%]" />
        </Reveal>
      </div>
    </section>
  );
}

function Pricing({ t, lang }: { t: Copy; lang: Lang }) {
  const p = t.pricing;
  return (
    <section id="pricing" aria-labelledby="price-h" className="mx-auto max-w-[1200px] px-6 py-[clamp(72px,9vw,128px)]">
      <Reveal className="mb-[clamp(28px,4vw,48px)] flex flex-wrap items-end justify-between gap-x-10 gap-y-3">
        <h2 id="price-h" className="lp-h1 max-w-[16ch]">{p.h}</h2>
        <p className="lp-lead max-w-[30ch]">{p.sub}</p>
      </Reveal>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(270px,1fr))] items-stretch gap-4">
        {p.plans.map((plan, i) => {
          const dark = !!plan.featured;
          return (
            <Reveal key={plan.id} delay={i * 0.06} className="h-full">
              <article className={`flex h-full flex-col gap-1.5 p-8 ${dark ? "lp-on-panel rounded-[28px] bg-lp-panel text-lp-panel-ink" : "lp-card"}`}>
                <h3 className="lp-h2 flex flex-wrap items-center gap-2.5">
                  {plan.t}
                  {dark ? <span className="rounded-full bg-[#d9c5e2] px-3 py-1 text-sm font-semibold tracking-normal text-[#352c3a]">{p.best}</span> : null}
                </h3>
                <p className={dark ? "" : "text-lp-ink-2"}>{plan.d}</p>
                <p className="mt-[18px] mb-1 text-[56px] leading-none font-semibold tracking-[-0.03em]">
                  {plan.price} <span className={`text-base font-normal tracking-normal ${dark ? "" : "text-lp-ink-2"}`}>{p.unit}</span>
                </p>
                <Ticks items={plan.items} className="mt-[18px] mb-[26px] gap-2.5" />
                <Link href={startPath("/start", { plan: plan.id, lang })} className={`lp-btn mt-auto min-h-[52px] ${dark ? "lp-btn-on-panel" : "lp-btn-ghost"}`}>
                  {plan.cta}
                </Link>
              </article>
            </Reveal>
          );
        })}
      </div>
      <Reveal className="mt-8 flex flex-wrap gap-x-14 gap-y-4 text-lp-ink-2">
        <p className="flex-[1_1_320px]">
          <b className="font-semibold text-lp-ink">{p.noSiteB}</b>
          {p.noSite}
        </p>
        <p className="flex-[1_1_320px]">
          <b className="font-semibold text-lp-ink">{p.haveSiteB}</b>
          {p.haveSite}
        </p>
      </Reveal>
    </section>
  );
}

function Faq({ t }: { t: Copy }) {
  const [open, setOpen] = useState(0);
  return (
    <Section id="questions" labelledBy="faq-h" className="flex flex-wrap gap-x-16 gap-y-6">
      <h2 id="faq-h" className="lp-h1 max-w-[12ch] flex-[1_1_280px]">{t.faq.h}</h2>
      <div className="min-w-0 flex-[999_1_520px] border-b border-lp-line">
        {t.faq.items.map((f, i) => {
          const on = open === i;
          return (
            <div key={f.q} className={`lp-faq border-t border-lp-line ${on ? "on" : ""}`}>
              <h3>
                <button
                  type="button"
                  id={`faq-q${i}`}
                  aria-expanded={on}
                  aria-controls={`faq-a${i}`}
                  onClick={() => setOpen(on ? -1 : i)}
                  className="flex min-h-[68px] w-full items-center justify-between gap-6 py-[18px] text-left text-[clamp(18px,1.6vw,21px)] leading-[1.35] font-semibold"
                >
                  <span>{f.q}</span>
                  <svg className="chev flex-none text-lp-accent" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden>
                    <path d="M12 5v14M5 12h14" />
                  </svg>
                </button>
              </h3>
              <div className="ans" id={`faq-a${i}`} role="region" aria-labelledby={`faq-q${i}`}>
                <div className="min-h-0 overflow-hidden" inert={!on}>
                  <p className="max-w-[62ch] pr-12 pb-6 text-[17px] leading-[26px] text-lp-ink-2">{f.a}</p>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </Section>
  );
}

function Closing({ t, start, contactEmail, requiresCard }: { t: Copy; start: string; contactEmail: string | null; requiresCard: boolean }) {
  return (
    <section aria-labelledby="end-h" className="mx-auto max-w-[1200px] px-6 pb-[clamp(56px,7vw,96px)]">
      <Reveal className="lp-on-panel flex flex-col items-center rounded-[clamp(28px,4vw,44px)] bg-lp-panel px-[clamp(24px,6vw,80px)] py-[clamp(40px,7vw,96px)] text-center text-lp-panel-ink">
        <ClaudiaLogo height={76} reversed />
        <h2 id="end-h" className="lp-display mt-7 max-w-[14ch] text-balance text-[clamp(36px,4vw,48px)] leading-[1.167]">{t.closing.h}</h2>
        <p className="lp-lead mt-5 max-w-[40ch] !text-lp-panel-ink">{t.closing.sub}</p>
        <Link href={start} className="lp-btn lp-btn-on-panel mt-8 min-h-[60px] px-[clamp(20px,5vw,34px)] text-[clamp(16px,4.4vw,18px)]">
          {t.nav.start}
          <Arrow />
        </Link>
        <p className="mt-4 text-sm font-semibold">{trialLine(t, requiresCard)}</p>
        <p className="mt-1 text-sm text-lp-panel-ink-2">{t.closing.apps}</p>
        {contactEmail ? (
          <p className="mt-5 text-sm text-lp-panel-ink-2">
            {t.nav.contact}: <a href={`mailto:${contactEmail}`} className="select-text font-semibold text-lp-panel-ink underline-offset-4 hover:underline">{contactEmail}</a>
          </p>
        ) : null}
      </Reveal>
    </section>
  );
}

function Footer({ t, contactEmail, telegramUrl }: { t: Copy; contactEmail: string | null; telegramUrl: string | null }) {
  return (
    <footer className="mx-auto flex max-w-[1200px] flex-wrap justify-between gap-x-8 gap-y-3 border-t border-lp-line px-6 pt-7 pb-12 text-sm text-lp-ink-2">
      <span>
        {t.footer.company} · <span lang="bg">Твоят бизнес. В добри ръце.</span>
      </span>
      <span className="flex flex-wrap gap-x-6 gap-y-3">
        {contactEmail ? <a className="lp-link" href={`mailto:${contactEmail}`}>{contactEmail}</a> : null}
        <a className="lp-link" href={COFFIQUE_URL}>{t.footer.coffique}</a>
        {telegramUrl ? <a className="lp-link" href={telegramUrl}>{t.footer.telegram}</a> : null}
        <Link className="lp-link" href="/privacy">{t.footer.privacy}</Link>
        <Link className="lp-link" href="/terms">{t.footer.terms}</Link>
        <Link className="lp-link" href="/data-deletion">{t.footer.deletion}</Link>
      </span>
    </footer>
  );
}
