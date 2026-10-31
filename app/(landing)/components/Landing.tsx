"use client";

import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { motion, useReducedMotion } from "motion/react";
import { ArrowRight, SpeakerHigh, Trophy, Storefront, Check } from "@phosphor-icons/react";
import { siTelegram, siMessenger, siWhatsapp, siInstagram, siFacebook } from "simple-icons";
import { startPath } from "@/src/auth/start-links";
import { copy, COFFIQUE_URL, TELEGRAM_URL, trialLine, type Copy, type Lang } from "@/src/landing/copy";
import { LANG_STORAGE_KEY, persistLang, resolveClientLang } from "@/src/landing/lang";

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
}

export function Landing({ initialLang, signedIn, contactEmail, requiresCard }: LandingProps) {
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
  return (
    // `lang` here (not only on <html>) so the server's HTML already announces the right language before hydration.
    <div lang={lang} className="contents">
      <Nav t={t} lang={lang} signedIn={signedIn} onToggle={() => setLang(lang === "en" ? "bg" : "en")} />
      <main>
        <Hero t={t} lang={lang} requiresCard={requiresCard} />
        <Proof t={t} />
        <Compare t={t} />
        <ChatPanel t={t} lang={lang} />
        <Channels t={t} />
        <Trust t={t} />
        <Pricing t={t} lang={lang} />
        <Closing t={t} lang={lang} contactEmail={contactEmail} requiresCard={requiresCard} />
      </main>
      <Footer t={t} />
    </div>
  );
}

const Container = ({ children, className = "" }: { children: React.ReactNode; className?: string }) => (
  <div className={`mx-auto w-full max-w-[1240px] px-5 sm:px-8 ${className}`}>{children}</div>
);

/** Fade-up on first view; static under reduced motion. */
function Reveal({ children, delay = 0, className = "" }: { children: React.ReactNode; delay?: number; className?: string }) {
  const reduce = useReducedMotion();
  return (
    <motion.div
      className={className}
      initial={reduce ? false : { opacity: 0, y: 18 }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, amount: 0.3 }}
      transition={{ duration: 0.6, delay, ease: EASE }}
    >
      {children}
    </motion.div>
  );
}

/** The Claudia mark: a chat bubble with the tick owners press to approve. Follows the accent tokens, so it switches with the theme. */
const Mark = ({ size }: { size: number }) => (
  <svg viewBox="0 0 100 100" width={size} height={size} aria-hidden="true" className="shrink-0">
    <path d="M24 8h52a18 18 0 0 1 18 18v36a18 18 0 0 1-18 18H44L24 95V80a18 18 0 0 1-18-18V26A18 18 0 0 1 24 8z" fill="var(--lp-accent)" />
    <path d="M30 45l13 13 27-27" fill="none" stroke="var(--lp-accent-ink)" strokeWidth="10" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

function Nav({ t, lang, signedIn, onToggle }: { t: Copy; lang: Lang; signedIn: boolean; onToggle: () => void }) {
  return (
    <header className="lp-nav-glass sticky top-0 z-20 border-b border-lp-line">
      <Container className="flex h-16 items-center justify-between gap-4">
        <a href="#top" className="lp-display flex items-center gap-2 text-[28px] leading-none text-lp-accent">
          <Mark size={30} />
          Claudia
        </a>
        <nav className="hidden items-center gap-7 text-[15px] font-medium text-lp-ink-2 md:flex">
          <a href="#how" className="transition-colors hover:text-lp-ink">{t.nav.how}</a>
          <a href="#pricing" className="transition-colors hover:text-lp-ink">{t.nav.pricing}</a>
        </nav>
        <div className="flex items-center gap-2">
          <button type="button" onClick={onToggle} aria-label={t.nav.langLabel} className="lp-btn lp-btn-ghost min-h-10 px-3.5 text-sm">
            {t.nav.lang}
          </button>
          {signedIn ? (
            <Link href="/dashboard" className="lp-btn lp-btn-ghost min-h-10 px-3.5 text-sm">
              {t.nav.dashboard}
            </Link>
          ) : (
            <Link href="/login" className="lp-btn lp-btn-ghost min-h-10 px-3.5 text-sm">
              {t.nav.login}
            </Link>
          )}
          {/* Phones: the hero's own button is on screen right below, and the bar has no room for a third pill. */}
          <span className="hidden sm:contents">
            <Link href={startPath("/start", { lang })} className="lp-btn lp-btn-primary min-h-10 px-4 text-sm">
              {t.nav.start}
            </Link>
          </span>
        </div>
      </Container>
    </header>
  );
}

function Hero({ t, lang, requiresCard }: { t: Copy; lang: Lang; requiresCard: boolean }) {
  const reduce = useReducedMotion();
  const rise = (i: number) => (reduce ? {} : { initial: { opacity: 0, y: 22 }, animate: { opacity: 1, y: 0 }, transition: { duration: 0.7, delay: 0.08 * i, ease: EASE } });
  return (
    <section id="top" className="pt-10 pb-14 sm:pt-16 md:pt-20 md:pb-20">
      <Container>
        <div className="grid items-center gap-10 lg:grid-cols-2 lg:gap-12">
          <div>
            <motion.p {...rise(0)} className="mb-6 inline-flex items-center gap-2 rounded-full bg-lp-accent-soft px-4 py-2 text-[15px] font-semibold text-lp-ink">
              <Trophy size={18} weight="duotone" className="text-lp-accent" />
              {t.hero.badge}
            </motion.p>
            <motion.h1 {...rise(0)} className="lp-display text-balance text-[46px] sm:text-[60px] lg:text-[62px] xl:text-[70px]">
              {t.hero.h1}
            </motion.h1>
            <motion.p {...rise(1)} className="mt-6 max-w-[42ch] text-lg leading-relaxed text-lp-ink-2 sm:text-xl">
              {t.hero.sub}
            </motion.p>
            <motion.p {...rise(1)} className="mt-4 text-lg font-semibold text-lp-accent sm:text-xl">
              {t.hero.note}
            </motion.p>
            <motion.div {...rise(2)} className="mt-8 flex flex-wrap gap-3">
              <Link href={startPath("/start", { lang })} className="lp-btn lp-btn-primary">
                {t.nav.start}
                <ArrowRight size={18} weight="bold" />
              </Link>
              <a href="#demo" className="lp-btn lp-btn-ghost">
                {t.hero.demo}
              </a>
            </motion.div>
            <motion.p {...rise(3)} className="mt-4 text-[15px] font-medium text-lp-ink-2">
              {trialLine(t, requiresCard)}
            </motion.p>
          </div>
          <motion.div {...rise(1)}>
            <Demo t={t} lang={lang} />
          </motion.div>
        </div>
      </Container>
    </section>
  );
}

/** The real product video. Starts muted and looping; one tap plays it from the start with sound. */
function Demo({ t, lang }: { t: Copy; lang: Lang }) {
  const ref = useRef<HTMLVideoElement>(null);
  const reduce = useReducedMotion();
  const [sound, setSound] = useState(false);
  useEffect(() => {
    const v = ref.current;
    if (!v || reduce) return;
    v.muted = true;
    v.play().catch(() => undefined);
  }, [reduce]);
  const playWithSound = () => {
    const v = ref.current;
    if (!v) return;
    v.muted = false;
    v.loop = false;
    v.currentTime = 0;
    v.controls = true;
    setSound(true);
    v.play().catch(() => undefined);
  };
  return (
    <div id="demo" className="relative overflow-hidden rounded-[var(--radius-media)] bg-lp-bg-2 lp-media-shadow">
      <video
        key={lang}
        ref={ref}
        className="block aspect-video w-full"
        src={lang === "bg" ? "/landing/claudia-demo-bg.mp4" : "/landing/claudia-demo.mp4"}
        poster={lang === "bg" ? "/landing/poster-bg.jpg" : "/landing/poster.jpg"}
        playsInline
        loop
        muted
        preload="metadata"
        onEnded={() => setSound(false)}
      />
      {!sound ? (
        <button
          type="button"
          onClick={playWithSound}
          className="lp-btn lp-btn-primary absolute bottom-4 left-4 min-h-11 px-4 text-sm"
        >
          <SpeakerHigh size={18} weight="bold" />
          {t.hero.watch}
        </button>
      ) : null}
    </div>
  );
}

function Proof({ t }: { t: Copy }) {
  return (
    <section className="border-y border-lp-line bg-lp-bg-2">
      <Container className="flex flex-col gap-3 py-5 text-[15px] font-medium text-lp-ink-2 sm:flex-row sm:items-center sm:justify-center sm:gap-10">
        <a href={COFFIQUE_URL} className="inline-flex items-center gap-2 transition-colors hover:text-lp-ink">
          <Storefront size={20} weight="duotone" className="text-lp-accent" />
          {t.proof.live}
          <ArrowRight size={14} />
        </a>
      </Container>
    </section>
  );
}

/** The key number: what the two jobs get quoted, against Claudia's price for both. */
function Compare({ t }: { t: Copy }) {
  const c = t.compare;
  return (
    <section className="py-20 md:py-24">
      <Container>
        <div className="grid gap-12 md:grid-cols-2 md:items-end">
          <Reveal>
            <p className="text-[15px] font-semibold text-lp-ink-3">{c.quoted}</p>
            <dl className="mt-5 border-t border-lp-line">
              {c.rows.map((r) => (
                <div key={r.t} className="flex items-baseline justify-between gap-6 border-b border-lp-line py-4">
                  <dt className="text-lg text-lp-ink-2 sm:text-xl">{r.t}</dt>
                  <dd className="lp-display text-[36px] leading-none sm:text-[44px]">{r.q}</dd>
                </div>
              ))}
              <div className="flex items-baseline justify-between gap-6 py-4">
                <dt className="text-lg font-semibold sm:text-xl">{c.together}</dt>
                <dd className="lp-display text-[44px] leading-none text-lp-ink-3 line-through decoration-lp-accent decoration-[3px] sm:text-[56px]">{c.total}</dd>
              </div>
            </dl>
          </Reveal>
          <Reveal delay={0.08}>
            <h2 className="lp-display max-w-[16ch] text-balance text-[36px] sm:text-[48px]">{c.h}</h2>
            <p className="mt-6">
              <span className="lp-display text-[96px] leading-none text-lp-accent sm:text-[128px]">{c.ours}</span>
              <span className="ml-3 text-xl text-lp-ink-2">{c.unit}</span>
            </p>
            <p className="mt-3 text-sm text-lp-ink-3">{c.note}</p>
          </Reveal>
        </div>
      </Container>
    </section>
  );
}

/**
 * "Everything happens in the chat": the five jobs on the left, the chat itself in a phone in the middle (a muted loop, delivered
 * separately as /landing/chat-loop.mp4 and chat-loop-bg.mp4 with chat-loop-poster.jpg) and three real result frames on the right.
 * Under 1024px it stacks: text, phone, frames.
 */
function ChatPanel({ t, lang }: { t: Copy; lang: Lang }) {
  const c = t.chat;
  return (
    <section id="how" className="py-12 md:py-20">
      <Container>
        <div className="grid items-center gap-12 rounded-[36px] bg-lp-accent-soft px-5 py-12 sm:px-10 md:py-16 lg:grid-cols-[minmax(0,1fr)_340px_260px] lg:gap-10 lg:px-12 xl:gap-14 xl:px-16">
          <div>
            <Reveal>
              <p className="text-[13px] font-bold uppercase tracking-[0.12em] text-lp-accent">{c.eyebrow}</p>
              <h2 className="lp-display mt-4 max-w-[14ch] text-balance text-[40px] sm:text-[52px] lg:text-[48px] xl:text-[56px]">{c.h}</h2>
              <p className="mt-5 max-w-[44ch] text-lg leading-relaxed text-lp-ink-2">{c.lead}</p>
            </Reveal>
            <ol className="mt-9 grid gap-5">
              {c.items.map((it, i) => (
                <Reveal key={it.t} delay={0.04 * i}>
                  <li className="flex gap-4">
                    <span aria-hidden="true" className="lp-display grid size-9 shrink-0 place-items-center rounded-[10px] bg-lp-accent text-[20px] leading-none text-lp-accent-ink">{i + 1}</span>
                    <div className="pt-0.5">
                      <h3 className="text-lg font-semibold leading-snug">{it.t}</h3>
                      <p className="mt-0.5 max-w-[40ch] text-[16px] leading-relaxed text-lp-ink-2">{it.d}</p>
                    </div>
                  </li>
                </Reveal>
              ))}
            </ol>
          </div>
          <Reveal delay={0.08} className="justify-self-center">
            <ChatPhone lang={lang} label={c.phone} />
          </Reveal>
          <div className="grid gap-4 sm:grid-cols-3 lg:grid-cols-1">
            {c.frames.map((f, i) => (
              <Reveal key={f.key} delay={0.12 + i * 0.06}>
                <Image
                  src={`/landing/frames/${lang}/${f.key}.jpg`}
                  alt={f.alt}
                  width={1600}
                  height={900}
                  sizes="(min-width: 1024px) 260px, (min-width: 640px) 33vw, 100vw"
                  className="w-full rounded-[var(--radius-media)] border border-lp-line bg-lp-bg"
                />
              </Reveal>
            ))}
          </div>
        </div>
      </Container>
    </section>
  );
}

/** The phone: a muted, looping chat recording. Paused (poster only) under reduced motion. */
function ChatPhone({ lang, label }: { lang: Lang; label: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  const reduce = useReducedMotion();
  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    v.muted = true;
    if (reduce) v.pause();
    else v.play().catch(() => undefined);
  }, [reduce, lang]);
  return (
    <div className="aspect-[340/690] w-[min(340px,100%)] rounded-[52px] bg-[#101214] p-3 lp-media-shadow">
      <video
        key={lang}
        ref={ref}
        className="block size-full rounded-[40px] bg-[#101214] object-cover"
        src={lang === "bg" ? "/landing/chat-loop-bg.mp4" : "/landing/chat-loop.mp4"}
        poster="/landing/chat-loop-poster.jpg"
        aria-label={label}
        autoPlay
        playsInline
        loop
        muted
        preload="metadata"
      />
    </div>
  );
}

const Brand = ({ icon, size = 44 }: { icon: { path: string; hex: string; title: string }; size?: number }) => (
  <svg viewBox="0 0 24 24" width={size} height={size} role="img" aria-label={icon.title}>
    <path d={icon.path} fill={`#${icon.hex}`} />
  </svg>
);

function Channels({ t }: { t: Copy }) {
  const apps = [siTelegram, siMessenger, siWhatsapp];
  return (
    <section className="py-16 md:py-20">
      <Container className="text-center">
        <Reveal>
          <h2 className="lp-display mx-auto max-w-[18ch] text-balance text-[36px] sm:text-[48px]">{t.channels.h}</h2>
        </Reveal>
        <Reveal delay={0.08}>
          <div className="mt-10 flex items-center justify-center gap-8 sm:gap-12">
            {apps.map((a) => (
              <Brand key={a.title} icon={a} size={52} />
            ))}
            <span className="h-10 w-px bg-lp-line" aria-hidden />
            <Brand icon={siInstagram} size={52} />
            <Brand icon={siFacebook} size={52} />
          </div>
        </Reveal>
        <Reveal delay={0.14}>
          <p className="mx-auto mt-8 max-w-[52ch] text-lg leading-relaxed text-lp-ink-2">{t.channels.sub}</p>
        </Reveal>
      </Container>
    </section>
  );
}

function Trust({ t }: { t: Copy }) {
  return (
    <section className="bg-lp-accent-soft py-20 md:py-24">
      <Container>
        <Reveal>
          <h2 className="lp-display text-[40px] sm:text-[52px] md:text-[60px]">{t.trust.h}</h2>
        </Reveal>
        <dl className="mt-12 grid gap-8 sm:grid-cols-2 lg:grid-cols-[1.2fr_1fr_1.4fr] lg:gap-12">
          {t.trust.items.map((it, i) => (
            <Reveal key={it.t} delay={i * 0.08}>
              <dt className="flex items-center gap-2 text-xl font-semibold">
                <Check size={20} weight="bold" className="text-lp-accent" />
                {it.t}
              </dt>
              <dd className="mt-2 max-w-[40ch] text-[17px] leading-relaxed text-lp-ink-2">{it.d}</dd>
            </Reveal>
          ))}
        </dl>
      </Container>
    </section>
  );
}

function Pricing({ t, lang }: { t: Copy; lang: Lang }) {
  return (
    <section id="pricing" className="py-20 md:py-28">
      <Container>
        <Reveal>
          <h2 className="lp-display max-w-[18ch] text-[40px] sm:text-[52px] md:text-[60px]">{t.pricing.h}</h2>
        </Reveal>
        <Reveal delay={0.06}>
          <div className="mt-12 flex flex-col gap-6 border-t border-lp-line pt-8 md:flex-row md:items-end md:justify-between">
            <div>
              <h3 className="text-2xl font-semibold">{t.pricing.setup.t}</h3>
              <p className="mt-1 max-w-[48ch] text-[17px] text-lp-ink-2">{t.pricing.setup.d}</p>
              <p className="mt-2 max-w-[48ch] text-[15px] text-lp-ink-3">{t.pricing.keep}</p>
            </div>
            <p className="shrink-0">
              <span className="lp-display text-[56px] leading-none">{t.pricing.setup.price}</span>
              <span className="ml-2 text-lp-ink-2">{t.pricing.setup.unit}</span>
            </p>
          </div>
        </Reveal>
        <div className="mt-10 grid gap-5 md:grid-cols-3">
          {t.pricing.plans.map((p, i) => (
            <Reveal key={p.t} delay={0.1 + i * 0.08}>
              <div className={`flex h-full flex-col rounded-[var(--radius-media)] p-7 sm:p-9 ${p.featured ? "bg-lp-ink text-lp-bg" : "bg-lp-bg-2"}`}>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <h3 className="text-2xl font-semibold">{p.t}</h3>
                  {p.save ? <span className="rounded-full bg-lp-accent px-3 py-1 text-sm font-semibold text-lp-accent-ink">{p.save}</span> : null}
                </div>
                <p className="mt-4">
                  <span className="lp-display text-[64px] leading-none">{p.price}</span>
                  <span className={`ml-2 ${p.featured ? "text-lp-bg/70" : "text-lp-ink-2"}`}>{p.unit}</span>
                </p>
                <p className={`mt-5 max-w-[40ch] text-[17px] leading-relaxed ${p.featured ? "text-lp-bg/80" : "text-lp-ink-2"}`}>{p.d}</p>
                <Link href={startPath("/start", { plan: p.id, lang })} className={`lp-btn mt-8 self-start ${p.featured ? "lp-btn-primary" : "lp-btn-ghost"}`}>
                  {t.nav.start}
                </Link>
              </div>
            </Reveal>
          ))}
        </div>
        <p className="mt-5 text-sm text-lp-ink-3">{t.pricing.vat}</p>
      </Container>
    </section>
  );
}

function Closing({ t, lang, contactEmail, requiresCard }: { t: Copy; lang: Lang; contactEmail: string | null; requiresCard: boolean }) {
  return (
    <section className="border-t border-lp-line py-24 text-center md:py-32">
      <Container>
        <Reveal>
          <h2 className="lp-display mx-auto max-w-[14ch] text-[48px] sm:text-[64px] md:text-[84px]">{t.closing.h}</h2>
        </Reveal>
        <Reveal delay={0.08}>
          <p className="mx-auto mt-5 max-w-[44ch] text-balance text-lg text-lp-ink-2 sm:text-xl">{t.closing.sub}</p>
        </Reveal>
        <Reveal delay={0.14}>
          <Link href={startPath("/start", { lang })} className="lp-btn lp-btn-primary mt-9 min-h-14 px-7 text-lg">
            {t.nav.start}
            <ArrowRight size={20} weight="bold" />
          </Link>
          <p className="mt-4 text-[15px] font-medium text-lp-ink-2">{trialLine(t, requiresCard)}</p>
          {contactEmail ? (
            <p className="mt-6 text-[15px] text-lp-ink-3">
              {t.nav.contact}: <a href={`mailto:${contactEmail}`} className="select-text font-medium text-lp-ink-2 underline-offset-4 hover:underline">{contactEmail}</a>
            </p>
          ) : null}
        </Reveal>
      </Container>
    </section>
  );
}

function Footer({ t }: { t: Copy }) {
  return (
    <footer className="border-t border-lp-line py-8 text-sm text-lp-ink-3">
      <Container className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <span>{t.footer.place}</span>
        <div className="flex flex-wrap gap-x-6 gap-y-2">
          <a href={COFFIQUE_URL} className="transition-colors hover:text-lp-ink">{t.footer.coffique}</a>
          <a href={TELEGRAM_URL} className="transition-colors hover:text-lp-ink">{t.footer.telegram}</a>
          <Link href="/privacy" className="transition-colors hover:text-lp-ink">{t.footer.privacy}</Link>
          <Link href="/data-deletion" className="transition-colors hover:text-lp-ink">{t.footer.deletion}</Link>
        </div>
      </Container>
    </footer>
  );
}
