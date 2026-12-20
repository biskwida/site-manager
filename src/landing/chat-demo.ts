// src/landing/chat-demo.ts
// The landing page's "try it yourself" chat: a visitor types to a pretend Claudia and a pretend website changes after Apply. Nothing
// here talks to a server or a model; it understands three kinds of message (a new price, a new item, today's closing time) plus
// "undo", in English and Bulgarian, with the same price guard the real bot has (a price more than double or under half asks twice).
// Pure functions and data, so it is tested without a browser (test/landing-chat-demo.test.ts).
import type { Lang } from "./copy";

export type BizKey = "cafe" | "salon" | "shop";
export const BIZ_KEYS: readonly BizKey[] = ["cafe", "salon", "shop"];

export interface Item {
  k: string;
  name: string;
  price: number;
}
export interface Site {
  close: string;
  items: Item[];
}

/** A change Claudia proposes: shown as a card with Apply / Change / Cancel until the visitor answers. */
export type Change =
  | { type: "price"; key: string; label: string; to: number; fromTxt: string; toTxt: string; warn: boolean }
  | { type: "add"; key: string; name: string; label: string; to: number; fromTxt: ""; toTxt: string; warn: false }
  | { type: "hours"; label: string; to: string; fromTxt: string; toTxt: string; warn: false };

export type Parsed = Change | { type: "undo" } | { type: "same" } | { type: "full" } | null;

interface Biz {
  label: string;
  title: string;
  section: string;
  /** "prices, <things>, opening hours …" in the note under the demo website. */
  things: string;
  /** "add <thing>" in the help reply. */
  thing: string;
  items: Item[];
  alias: Record<string, string[]>;
  tries: [string, string, string];
  guard: string;
}

const ALIAS: Record<BizKey, Record<string, string[]>> = {
  cafe: { esp: ["espresso", "expresso", "еспресо"], cap: ["cappuccino", "capuccino", "cappucino", "capucino", "капучино"], lat: ["latte", "late", "лате"] },
  salon: { cut: ["haircut", "hair cut", "подстригване"], col: ["colour", "color", "боядисване"], man: ["manicure", "маникюр"] },
  shop: { can: ["soy candle", "candle", "свещ"], mug: ["ceramic mug", "mug", "чаша"], bag: ["tote bag", "tote", "торба"] },
};

export const BIZ: Record<Lang, Record<BizKey, Biz>> = {
  en: {
    cafe: { label: "Café", title: "Your café", section: "Hot drinks", things: "menus", thing: "a drink", items: [{ k: "esp", name: "Espresso", price: 2.5 }, { k: "cap", name: "Cappuccino", price: 4 }, { k: "lat", name: "Latte", price: 4.9 }], alias: ALIAS.cafe, tries: ["Cappuccino is 4.20 now", "Add pumpkin spice latte, 5.00", "We close at 20:00 today"], guard: "Espresso is 25 now" },
    salon: { label: "Salon", title: "Your salon", section: "Services", things: "services", thing: "a service", items: [{ k: "cut", name: "Haircut", price: 25 }, { k: "col", name: "Colour", price: 60 }, { k: "man", name: "Manicure", price: 20 }], alias: ALIAS.salon, tries: ["Haircut is 28 now", "Add gel manicure, 30", "We close at 20:00 today"], guard: "Manicure is 200 now" },
    shop: { label: "Shop", title: "Your shop", section: "Products", things: "products", thing: "a product", items: [{ k: "can", name: "Soy candle", price: 18 }, { k: "mug", name: "Ceramic mug", price: 24 }, { k: "bag", name: "Tote bag", price: 15 }], alias: ALIAS.shop, tries: ["Soy candle is 20 now", "Add linen apron, 35", "We close at 20:00 today"], guard: "Tote bag is 150 now" },
  },
  bg: {
    cafe: { label: "Кафене", title: "Твоето кафене", section: "Топли напитки", things: "менюто", thing: "напитка", items: [{ k: "esp", name: "Еспресо", price: 2.5 }, { k: "cap", name: "Капучино", price: 4 }, { k: "lat", name: "Лате", price: 4.9 }], alias: ALIAS.cafe, tries: ["Капучиното вече е 4,20", "Добави тиквено лате, 5,00", "Днес затваряме в 20:00"], guard: "Еспресото вече е 25" },
    salon: { label: "Салон", title: "Твоят салон", section: "Услуги", things: "услугите", thing: "услуга", items: [{ k: "cut", name: "Подстригване", price: 25 }, { k: "col", name: "Боядисване", price: 60 }, { k: "man", name: "Маникюр", price: 20 }], alias: ALIAS.salon, tries: ["Подстригването вече е 28", "Добави гел маникюр, 30", "Днес затваряме в 20:00"], guard: "Маникюрът вече е 200" },
    shop: { label: "Магазин", title: "Твоят магазин", section: "Продукти", things: "продуктите", thing: "продукт", items: [{ k: "can", name: "Соева свещ", price: 18 }, { k: "mug", name: "Керамична чаша", price: 24 }, { k: "bag", name: "Платнена торба", price: 15 }], alias: ALIAS.shop, tries: ["Соевата свещ вече е 20", "Добави ленена престилка, 35", "Днес затваряме в 20:00"], guard: "Платнената торба вече е 150" },
  },
};

/** Everything Claudia and the demo website say. {x} are filled with fill(). */
export const SAY = {
  en: {
    hello: "Hi, I’m Claudia. Tell me what to change on your website.",
    help: "In this demo I can change a price, add {thing} or change the closing time. Try “{try}”.",
    undone: "Undone. The old version is back on your website.",
    nothingToUndo: "There is nothing to undo yet.",
    full: "The demo list is full. Try changing a price instead.",
    same: "That is already on your website.",
    applied: "Done. It is live on your website.",
    changed: "No problem. What should it be?",
    cancelled: "Cancelled. Nothing changed.",
    undoTry: "Undo the last change",
    newItem: "New: {name}",
    closing: "Closing time today",
    card: "Here is the change:",
    notLive: "Not live yet",
    warn: "That is a big jump from {from}. Did you mean {to}?",
    apply: "Apply",
    yesApply: "Yes, apply",
    change: "Change",
    cancel: "Cancel",
    status: { applied: "Applied", changed: "Changed", cancelled: "Cancelled", replaced: "Replaced by your next message" },
    online: "online",
    typing: "Claudia is typing",
    log: "Chat with Claudia",
    chips: "Messages to try",
    placeholder: "Write to Claudia…",
    inputLabel: "Write a message to Claudia",
    send: "Send",
    siteUrl: "Your website",
    live: "Live",
    preview: "Preview · not live yet",
    open: "Open today · until",
    newTag: "New",
    note: "A demo website. On your own site, Claudia changes prices, {things}, opening hours, offers and more.",
    coverAlt: { cafe: "A cappuccino and a croissant on a café counter", salon: "A hair salon with a plum chair, a round mirror and lavender", shop: "A small shop front with a plum awning" },
  },
  bg: {
    hello: "Здравей, аз съм Клаудия. Кажи ми какво да променя на сайта ти.",
    help: "В това демо мога да сменя цена, да добавя {thing} или да сменя часа на затваряне. Опитай „{try}“.",
    undone: "Върнах го. Старата версия отново е на сайта ти.",
    nothingToUndo: "Още няма какво да върна.",
    full: "Списъкът в демото е пълен. Опитай да смениш цена.",
    same: "Това вече е на сайта ти.",
    applied: "Готово. Вече е на сайта ти.",
    changed: "Няма проблем. Какво да бъде?",
    cancelled: "Отказано. Нищо не е променено.",
    undoTry: "Върни последната промяна",
    newItem: "Ново: {name}",
    closing: "Затваряне днес",
    card: "Ето промяната:",
    notLive: "Още не е онлайн",
    warn: "Това е голям скок от {from}. Наистина ли {to}?",
    apply: "Приложи",
    yesApply: "Да, приложи",
    change: "Промени",
    cancel: "Откажи",
    status: { applied: "Приложено", changed: "Променено", cancelled: "Отказано", replaced: "Заменено от следващото ти съобщение" },
    online: "на линия",
    typing: "Клаудия пише",
    log: "Чат с Клаудия",
    chips: "Съобщения за пробване",
    placeholder: "Пиши на Клаудия…",
    inputLabel: "Напиши съобщение на Клаудия",
    send: "Изпрати",
    siteUrl: "Твоят сайт",
    live: "Онлайн",
    preview: "Преглед · още не е онлайн",
    open: "Отворено днес · до",
    newTag: "Ново",
    note: "Демо сайт. На твоя сайт Клаудия сменя цени, {things}, работно време, оферти и още.",
    coverAlt: { cafe: "Капучино и кроасан на тезгяха в кафене", salon: "Фризьорски салон със стол в цвят слива, кръгло огледало и лавандула", shop: "Витрина на малък магазин с тента в цвят слива" },
  },
} satisfies Record<Lang, unknown>;

export function fill(s: string, v: Record<string, string>): string {
  return s.replace(/\{(\w+)\}/g, (m, k: string) => v[k] ?? m);
}

/** "4.20 €" in English, "4,20 €" in Bulgarian. */
export function fmt(n: number, lang: Lang): string {
  const s = n.toFixed(2);
  return `${lang === "bg" ? s.replace(".", ",") : s} €`;
}

export function startSite(biz: BizKey, lang: Lang): Site {
  return { close: "19:00", items: BIZ[lang][biz].items.map((it) => ({ ...it })) };
}

/** A price that more than doubles or halves gets a second question, like the real bot's price guard. */
const looksWrong = (from: number, to: number) => to > from * 2 || to < from / 2;

/**
 * What a message asks for. `topic` is the last change proposed, so a bare "4.50" after "Cappuccino is 4.20" changes that price
 * again. `uid` names a new item (callers pass something unique).
 */
export function parseMsg(text: string, site: Site, o: { biz: BizKey; lang: Lang; topic: Change | null; uid: string }): Parsed {
  const say = SAY[o.lang];
  const t = text.toLowerCase();
  if (/\bundo\b|върни|отмени/.test(t)) return { type: "undo" };
  const find = (name: string) => site.items.find((it) => it.name.toLowerCase() === name.toLowerCase()) ?? null;
  const price = (it: Item, to: number): Parsed => {
    if (!(to > 0) || to > 999) return null;
    if (Math.abs(it.price - to) < 0.005) return { type: "same" };
    return { type: "price", key: it.k, label: it.name, to, fromTxt: fmt(it.price, o.lang), toTxt: fmt(to, o.lang), warn: looksWrong(it.price, to) };
  };
  const add = text.match(/^\s*(?:add|new|добави)\s+(.+?)[\s,:-]+(\d+(?:[.,]\d{1,2})?)\s*(?:€|eur|euro|евро)?\s*\.?\s*$/i);
  if (add) {
    let name = add[1].replace(/\s+(?:for|at|за)$/i, "").trim().slice(0, 32);
    const to = parseFloat(add[2].replace(",", "."));
    if (name && to > 0 && to <= 999) {
      const ex = find(name);
      if (ex) return price(ex, to);
      if (site.items.length >= 6) return { type: "full" };
      name = name.charAt(0).toUpperCase() + name.slice(1);
      return { type: "add", key: `x${o.uid}`, name, label: fill(say.newItem, { name }), to, fromTxt: "", toTxt: fmt(to, o.lang), warn: false };
    }
  }
  const hm = t.match(/(?:clos\w*|until|till|затваря[а-я]*)\D{0,14}?(\d{1,2})(?:[:.](\d{2}))?/);
  if (hm && Number(hm[1]) <= 24 && Number(hm[2] || 0) < 60) {
    const h = `${hm[1].length < 2 ? "0" : ""}${hm[1]}:${hm[2] || "00"}`;
    if (h === site.close) return { type: "same" };
    return { type: "hours", label: say.closing, to: h, fromTxt: site.close, toTxt: h, warn: false };
  }
  const nm = t.match(/(\d+(?:[.,]\d{1,2})?)/);
  const num = nm ? parseFloat(nm[1].replace(",", ".")) : null;
  const alias = BIZ[o.lang][o.biz].alias;
  // Newest item first, so "pumpkin spice latte 5.50" finds the new item, not "latte".
  let hit: Item | null = null;
  for (let i = site.items.length - 1; i >= 0 && !hit; i--) {
    const it = site.items[i];
    const names = [...(alias[it.k] ?? []), it.name.toLowerCase()];
    if (names.some((n) => t.includes(n))) hit = it;
  }
  if (hit && num !== null) return price(hit, num);
  const topic = o.topic;
  if (!hit && num !== null && topic && /^\D{0,14}\d+(?:[.,:]\d{1,2})?\D{0,8}$/.test(t)) {
    if (topic.type === "price" || topic.type === "add") {
      const it = site.items.find((x) => x.k === topic.key);
      if (it) return price(it, num);
      if (topic.type === "add") return { ...topic, to: num, toTxt: fmt(num, o.lang) };
    }
  }
  return null;
}

/** The site after Apply. */
export function applyChange(site: Site, ch: Change): Site {
  const next: Site = { close: site.close, items: site.items.map((it) => ({ ...it })) };
  if (ch.type === "price") next.items.forEach((it) => void (it.k === ch.key && (it.price = ch.to)));
  else if (ch.type === "add") next.items.push({ k: ch.key, name: ch.name, price: ch.to });
  else next.close = ch.to;
  return next;
}

/** Which row (item key, or "hours") lights up after a change. */
export function flashKey(ch: Change): string {
  return ch.type === "hours" ? "hours" : ch.key;
}
