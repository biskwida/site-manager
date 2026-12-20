"use client";
// The "How Claudia works. Try it yourself." chat: a pretend Claudia beside a pretend website. The rules are in src/landing/chat-demo.ts.
import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import { applyChange, BIZ, BIZ_KEYS, fill, flashKey, fmt, parseMsg, SAY, startSite, type BizKey, type Change, type Site } from "@/src/landing/chat-demo";
import type { Copy, Lang } from "@/src/landing/copy";

type Status = "open" | "applied" | "changed" | "cancelled" | "replaced";
type Msg = { id: number; who: "me" | "c"; text: string } | { id: number; who: "card"; ch: Change; status: Status };

const COVERS: Record<BizKey, { src: string; w: number; h: number; pos: string }> = {
  cafe: { src: "/landing/photos/cafe.jpg", w: 1400, h: 933, pos: "50% 85%" },
  salon: { src: "/landing/photos/salon.jpg", w: 1400, h: 933, pos: "50% 64%" },
  shop: { src: "/landing/photos/shop.jpg", w: 900, h: 1200, pos: "50% 45%" },
};

const narrow = () => typeof window !== "undefined" && window.innerWidth <= 760;
const calm = () => typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

export function ChatDemo({ t, lang }: { t: Copy; lang: Lang }) {
  const say = SAY[lang];
  const [biz, setBiz] = useState<BizKey>("cafe");
  const [site, setSite] = useState<Site>(() => startSite("cafe", lang));
  const [msgs, setMsgs] = useState<Msg[]>([{ id: 0, who: "c", text: say.hello }]);
  const [typing, setTyping] = useState(false);
  const [pend, setPend] = useState<Change | null>(null);
  const [hist, setHist] = useState<{ site: Site; flash: string }[]>([]);
  const [flash, setFlash] = useState({ key: "", n: 0 });
  const [step, setStep] = useState(1);
  const [sent, setSent] = useState(0);
  const mid = useRef(1);
  const topic = useRef<Change | null>(null);
  const replyT = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const logRef = useRef<HTMLDivElement>(null);
  const siteRef = useRef<HTMLDivElement>(null);
  const inRef = useRef<HTMLInputElement>(null);

  const reset = (k: BizKey) => {
    clearTimeout(replyT.current);
    topic.current = null;
    setBiz(k);
    setSite(startSite(k, lang));
    setMsgs([{ id: mid.current++, who: "c", text: SAY[lang].hello }]);
    setTyping(false);
    setPend(null);
    setHist([]);
    setFlash({ key: "", n: 0 });
    setStep(1);
    setSent(0);
  };
  // A new language starts the demo again in that language.
  const shownLang = useRef(lang);
  useEffect(() => {
    if (shownLang.current === lang) return;
    shownLang.current = lang;
    reset(biz);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lang]);
  useEffect(() => () => clearTimeout(replyT.current), []);

  // Keep the newest message in view inside the chat box (never the page).
  useEffect(() => {
    const log = logRef.current;
    if (!log) return;
    const go = () => (narrow() || calm() ? (log.scrollTop = log.scrollHeight) : log.scrollTo({ top: log.scrollHeight, behavior: "smooth" }));
    const a = setTimeout(go, 30);
    return () => clearTimeout(a);
  }, [msgs, typing]);

  /** On a phone the website sits under the chat: bring it into view when it changes. */
  const showSite = () => {
    if (!narrow()) return;
    setTimeout(() => {
      const s = siteRef.current;
      const log = logRef.current;
      if (!s || !log) return;
      const bubs = log.querySelectorAll(".lp-bub");
      const last = bubs.length ? bubs[bubs.length - 1] : log;
      const top = Math.max(last.getBoundingClientRect().top, log.getBoundingClientRect().top);
      let d = 0;
      if (top < 84) d = top - 84;
      else {
        const need = s.getBoundingClientRect().bottom - (window.innerHeight - 12);
        if (need > 0) d = Math.min(need, top - 84);
      }
      if (Math.abs(d) > 24) window.scrollBy({ top: d, behavior: calm() ? "auto" : "smooth" });
    }, 180);
  };

  const reply = (text: string, cur: { site: Site; hist: typeof hist; msgs: Msg[] }) => {
    const out = cur.msgs.slice();
    const c = (s: string) => out.push({ id: mid.current++, who: "c", text: s });
    const b = BIZ[lang][biz];
    const ch = parseMsg(text, cur.site, { biz, lang, topic: topic.current, uid: String(mid.current) });
    setTyping(false);
    if (!ch) c(fill(say.help, { thing: b.thing, try: b.tries[0] }));
    else if (ch.type === "undo") {
      if (cur.hist.length) {
        const h = cur.hist.slice();
        const prev = h.pop()!;
        setSite(prev.site);
        setHist(h);
        setFlash((f) => ({ key: prev.flash, n: f.n + 1 }));
        setStep(3);
        c(say.undone);
        showSite();
      } else c(say.nothingToUndo);
    } else if (ch.type === "full") c(say.full);
    else if (ch.type === "same") c(say.same);
    else {
      out.push({ id: mid.current++, who: "card", ch, status: "open" });
      setPend(ch);
      setStep(2);
      topic.current = ch;
      showSite();
    }
    setMsgs(out);
  };

  const send = (raw: string) => {
    const text = raw.replace(/\s+/g, " ").trim().slice(0, 80);
    if (!text || typing) return;
    const next: Msg[] = msgs.map((m) => (m.who === "card" && m.status === "open" ? { ...m, status: "replaced" } : m));
    next.push({ id: mid.current++, who: "me", text });
    setMsgs(next);
    setTyping(true);
    setPend(null);
    setSent((n) => n + 1);
    setStep(1);
    clearTimeout(replyT.current);
    const snap = { site, hist, msgs: next };
    replyT.current = setTimeout(() => reply(text, snap), 850);
  };

  const act = (id: number, what: "applied" | "changed" | "cancelled") => {
    const ch = pend;
    if (!ch) return;
    const next: Msg[] = msgs.map((m) => (m.id === id && m.who === "card" ? { ...m, status: what } : m));
    setPend(null);
    setStep(1);
    if (what === "applied") {
      setHist(hist.concat([{ site, flash: flashKey(ch) }]));
      setSite(applyChange(site, ch));
      setFlash((f) => ({ key: flashKey(ch), n: f.n + 1 }));
      setStep(3);
      next.push({ id: mid.current++, who: "c", text: say.applied });
      showSite();
    } else if (what === "changed") {
      next.push({ id: mid.current++, who: "c", text: say.changed });
      inRef.current?.focus();
    } else next.push({ id: mid.current++, who: "c", text: say.cancelled });
    setMsgs(next);
  };

  const submit = () => {
    const el = inRef.current;
    if (!el) return;
    if (!el.value.trim()) return void el.focus();
    if (typing) return;
    const v = el.value;
    el.value = "";
    if (narrow()) el.blur();
    send(v);
  };

  const b = BIZ[lang][biz];
  const tries = hist.length ? [say.undoTry, b.guard, b.tries[2]] : b.tries;
  const fl = flash.n % 2 ? "lp-flA" : "lp-flB";
  const hoursPend = pend?.type === "hours";
  const stepCls = (n: number) => (step === n ? "on" : step > n || n === 1 ? "done" : "");
  const cover = COVERS[biz];

  return (
    <>
      <div className="mb-[22px] flex flex-wrap items-center gap-x-2.5 gap-y-2" role="group" aria-label={t.how.tryAsLabel}>
        <span className="mr-1 basis-full font-semibold sm:basis-auto">{t.how.tryAs}</span>
        {BIZ_KEYS.map((k) => (
          <button key={k} type="button" className="lp-biz" aria-pressed={k === biz} onClick={() => k !== biz && reset(k)}>
            {BIZ[lang][k].label}
          </button>
        ))}
      </div>
      <ol className="lp-stps mb-5 flex flex-col items-start gap-x-3.5 gap-y-2 min-[761px]:flex-row min-[761px]:flex-wrap min-[761px]:items-center min-[761px]:gap-y-2.5">
        {t.how.steps.map((s, i) => (
          <li key={s} className={`lp-stp ${i === 0 ? (step === 1 ? "on" : "done") : stepCls(i + 1)}`}>
            <span className="n" aria-hidden>
              {i + 1}
            </span>
            {s}
          </li>
        ))}
      </ol>
      <div className="flex flex-wrap items-stretch gap-x-6 gap-y-5">
        <div className="lp-card flex min-w-0 max-w-[480px] flex-[1_1_340px] flex-col overflow-hidden">
          <div className="flex items-center gap-3 border-b border-lp-line px-4 py-3.5">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/landing/claudia-avatar.svg" alt="" width={36} height={36} className="flex-none" />
            <span className="min-w-0">
              <span className="block font-semibold leading-5">Claudia</span>
              <span className="block text-sm text-lp-ink-2">{say.online}</span>
            </span>
          </div>
          <div ref={logRef} className="lp-log" role="log" aria-live="polite" aria-label={say.log}>
            {msgs.map((m) =>
              m.who === "card" ? (
                <Card key={m.id} m={m} lang={lang} onAct={(w) => act(m.id, w)} />
              ) : (
                <p key={m.id} className={`lp-bub ${m.who}`}>
                  {m.text}
                </p>
              ),
            )}
            {typing ? (
              <p className="lp-bub c lp-dots" role="status" aria-label={say.typing}>
                <i />
                <i />
                <i />
              </p>
            ) : null}
          </div>
          <div className={`lp-chips ${pend ? "off" : ""}`} aria-label={say.chips}>
            {tries.map((s, i) => (
              <button key={s} type="button" className={`lp-chip ${i === 0 && !sent ? "hint" : ""}`} onClick={() => send(s)}>
                {s}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-2 px-4 pt-3 pb-4">
            <input
              ref={inRef}
              className="lp-cin"
              type="text"
              placeholder={say.placeholder}
              aria-label={say.inputLabel}
              maxLength={120}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  submit();
                }
              }}
            />
            <button type="button" className="lp-btn lp-btn-primary w-12 flex-none px-0" aria-label={say.send} onClick={submit}>
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <path d="M12 19V5M6 11l6-6 6 6" />
              </svg>
            </button>
          </div>
        </div>

        <div ref={siteRef} className="lp-card lp-demo-site flex min-w-0 flex-[1.3_1_360px] flex-col overflow-hidden">
          <div className="flex items-center gap-3 border-b border-lp-line px-4 py-3">
            <span className="dots3 flex gap-1.5" aria-hidden>
              {[0, 1, 2].map((i) => (
                <i key={i} className="size-2.5 rounded-full bg-lp-line" />
              ))}
            </span>
            <span className={`min-w-0 flex-1 truncate rounded-full bg-lp-bg px-3.5 py-1.5 text-sm text-lp-ink-2 ${pend ? "max-sm:hidden" : ""}`}>{say.siteUrl}</span>
            {pend ? (
              <span key="p" role="status" className="lp-bub-none flex-none rounded-full bg-lp-accent-soft px-3.5 py-1.5 text-sm font-semibold">
                {say.preview}
              </span>
            ) : (
              <span key="l" role="status" className="inline-flex flex-none items-center gap-2 rounded-full px-3.5 py-1.5 text-sm font-semibold text-lp-accent shadow-[inset_0_0_0_1.5px_var(--lp-accent)]">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <path d="M5 12.5l4.5 4.5L19 7.5" />
                </svg>
                {say.live}
              </span>
            )}
          </div>
          <div className="cover relative aspect-[16/6] overflow-hidden">
            <Image key={biz} src={cover.src} alt={say.coverAlt[biz]} width={cover.w} height={cover.h} sizes="(min-width: 1200px) 640px, 60vw" className="absolute inset-0 size-full object-cover" style={{ objectPosition: cover.pos }} />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-5 pt-5 pb-2.5 max-sm:px-[18px] max-sm:pt-3.5">
            <h3 className="lp-h2 max-sm:text-xl">{b.title}</h3>
            <p key={flash.key === "hours" ? `h${flash.n}` : "h"} className={`rounded-full px-3 py-1 text-sm ${hoursPend ? "lp-pv" : flash.key === "hours" ? fl : ""}`}>
              {say.open}{" "}
              {hoursPend ? (
                <>
                  <s className="text-lp-ink-2">{site.close}</s> <b className="font-semibold">{pend.to}</b>
                </>
              ) : (
                site.close
              )}
            </p>
          </div>
          <div className="px-1.5 pb-3">
            <p className="px-3.5 pb-1 text-sm font-semibold text-lp-ink-2">{b.section}</p>
            {site.items.map((it) => {
              const pv = pend?.type === "price" && pend.key === it.k;
              const lit = !pv && flash.key === it.k;
              return (
                <div key={lit ? `${it.k}-${flash.n}` : it.k} className={`lp-row ${pv ? "lp-pv" : ""} ${lit ? fl : ""}`}>
                  <span className="min-w-0 [overflow-wrap:anywhere]">{it.name}</span>
                  <span className="whitespace-nowrap">
                    {pv ? <s className="text-lp-ink-2">{fmt(it.price, lang)}</s> : null} <b className="font-semibold">{fmt(pv ? pend.to : it.price, lang)}</b>
                  </span>
                </div>
              );
            })}
            {pend?.type === "add" ? (
              <div className="lp-row lp-pv">
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  {pend.name}
                  <span className="ml-2 rounded-full bg-[#684479] px-2.5 py-0.5 text-sm font-semibold text-white">{say.newTag}</span>
                </span>
                <b className="whitespace-nowrap font-semibold">{fmt(pend.to, lang)}</b>
              </div>
            ) : null}
          </div>
          <p className="note mt-auto border-t border-lp-line px-5 pt-3 pb-4 text-sm text-lp-ink-2">{fill(say.note, { things: b.things })}</p>
        </div>
      </div>
    </>
  );
}

function Card({ m, lang, onAct }: { m: Extract<Msg, { who: "card" }>; lang: Lang; onAct: (w: "applied" | "changed" | "cancelled") => void }) {
  const say = SAY[lang];
  const { ch } = m;
  const open = m.status === "open";
  return (
    <div className="lp-bub c w-[86%]">
      <span className="flex items-center justify-between gap-2">
        <span className="text-sm text-lp-ink-2">{say.card}</span>
        {open ? <span className="flex-none rounded-full bg-lp-accent-soft px-2.5 py-0.5 text-sm font-semibold">{say.notLive}</span> : null}
      </span>
      <span className="mt-1.5 flex justify-between gap-3 font-semibold">
        <span className="min-w-0 [overflow-wrap:anywhere]">{ch.label}</span>
        <span className="whitespace-nowrap">
          {ch.fromTxt ? <s className="font-normal text-lp-ink-2">{ch.fromTxt}</s> : null} {ch.toTxt}
        </span>
      </span>
      {ch.warn ? <span className="mt-2.5 block rounded-xl bg-lp-soft px-3 py-2 text-sm">{fill(say.warn, { from: ch.fromTxt, to: ch.toTxt })}</span> : null}
      {open ? (
        <span className="mt-3 flex gap-1.5">
          <button type="button" className="lp-btn lp-btn-primary min-h-11 min-w-0 flex-[1.35_1_0] px-1 text-sm sm:text-base" onClick={() => onAct("applied")}>
            {ch.warn ? say.yesApply : say.apply}
          </button>
          <button type="button" className="lp-btn lp-btn-ghost min-h-11 min-w-0 flex-[1_1_0] px-1 text-sm sm:text-base" onClick={() => onAct("changed")}>
            {say.change}
          </button>
          <button type="button" className="lp-btn lp-btn-ghost min-h-11 min-w-0 flex-[1_1_0] px-1 text-sm sm:text-base" onClick={() => onAct("cancelled")}>
            {say.cancel}
          </button>
        </span>
      ) : (
        <span className="mt-2.5 block text-sm font-semibold text-lp-accent">{say.status[m.status as Exclude<Status, "open">]}</span>
      )}
    </div>
  );
}
