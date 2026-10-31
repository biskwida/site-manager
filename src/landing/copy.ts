// src/landing/copy.ts
// The getclaudia.app landing page, every string in both languages, written in each, not translated word for word.
// Ported from the claudia-landing repo (plum brand, small-business copy). The buttons are internal links into onboarding (/start);
// "Talk to us" survives as a small contact line that shows the NEXT_PUBLIC_CONTACT_EMAIL address (see Landing.tsx).
import type { PageLang } from "../auth/page-lang";

export type Lang = PageLang;
export const COFFIQUE_URL = "https://coffique.vercel.app";
export const TELEGRAM_URL = "https://t.me/restaurant_site_manager_bot";

export const copy = {
  en: {
    nav: { how: "Features", pricing: "Pricing", start: "Start free", login: "Log in", dashboard: "Dashboard", contact: "Talk to us", lang: "BG", langLabel: "Switch to Bulgarian" },
    hero: {
      badge: "Winner of the Crossroads 2026 hackathon",
      h1: "Your website and social media, run from one chat.",
      sub: "Send a voice note or a photo. Claudia updates your website, turns your photo into a picture worth posting, writes the caption and hashtags, and posts it after you approve.",
      note: "No tech or social media skills needed.",
      watch: "Play with sound",
      playing: "Playing",
      demo: "Watch the demo",
      trial: "2 weeks free · 20 changes",
      noCard: "no card",
    },
    proof: { live: "Live at Coffique, Sofia" },
    compare: {
      quoted: "What small businesses get quoted",
      rows: [
        { t: "Website admin", q: "200 €" },
        { t: "Social media agency", q: "1,000 €" },
      ],
      together: "Together, a month",
      total: "1,200 €",
      unit: "a month",
      h: "Claudia does both, from one chat.",
      ours: "49 €",
      note: "Claudia’s price for both plans together, excl. VAT.",
    },
    chat: {
      eyebrow: "Everything happens in the chat",
      h: "One conversation runs your business online.",
      lead: "No dashboard to learn. You write or speak as you would to a colleague; Claudia does the work and shows you before it goes live.",
      items: [
        { t: "Website updated", d: "Prices, products, hours: one voice note, one tap." },
        { t: "Google listing updated", d: "“Closed today” reaches your Google hours too." },
        { t: "Posted", d: "Your photo, restyled, with caption and hashtags, on Instagram and Facebook." },
        { t: "Comments answered", d: "She drafts, you tick." },
        { t: "Week planned", d: "What to post, every Monday." },
      ],
      phone: "Claudia’s chat: a voice note becomes a website change, a photo becomes a post",
      frames: [
        { key: "voice", alt: "The website, updated from a voice note" },
        { key: "posted", alt: "The post on Instagram and Facebook" },
        { key: "plan", alt: "The plan for the week" },
      ],
    },
    channels: {
      h: "In the app you already use",
      sub: "Telegram, WhatsApp or Messenger. Posts go to Instagram and Facebook. Google Business is next.",
    },
    trust: {
      h: "Nothing goes live without you.",
      items: [
        { t: "Preview", d: "Every change is shown first, with Apply, Change and Cancel buttons." },
        { t: "Undo", d: "Changed your mind? Write “undo the last change”." },
        { t: "Price guard", d: "A price that looks wrong (4.50 to 14.50) gets a second question before it goes out." },
      ],
    },
    pricing: {
      h: "Claudia helps your business grow.",
      setup: { t: "Website", d: "No website yet? We build one: your own site, domain and hosting, free for the first year.", price: "199 €", unit: "once" },
      keep: "Already have a website? We plug right into yours, with no setup fee.",
      plans: [
        { id: "admin" as const, t: "Admin", price: "19 €", unit: "a month", d: "Your website kept up to date: prices, products or menu, hours, offers and what's sold out. By text and voice." },
        { id: "social" as const, t: "Social media manager", price: "39 €", unit: "a month", d: "Pictures worth posting from your photos, captions and hashtags, posts and stories, comment replies and a plan for every week." },
        { id: "both" as const, t: "Both", price: "49 €", unit: "a month", d: "Admin and Social media manager together. You save 9 € a month.", featured: true, save: "Save 9 €" },
      ],
      vat: "Prices exclude VAT.",
    },
    closing: { h: "Start small. Grow with Claudia.", sub: "Your website and social media, handled from one chat. No tech or social media skills needed." },
    footer: { place: "Claudia, Sofia", telegram: "Telegram bot", coffique: "See it live at Coffique", privacy: "Privacy", deletion: "Data deletion" },
  },
  bg: {
    nav: { how: "Възможности", pricing: "Цени", start: "Започни безплатно", login: "Вход", dashboard: "Табло", contact: "Пишете ни", lang: "EN", langLabel: "Switch to English" },
    hero: {
      badge: "Победител в хакатона Crossroads 2026",
      h1: "Сайтът и социалните ти мрежи, управлявани от един чат.",
      sub: "Пращаш гласово съобщение или снимка. Клаудия обновява сайта ти, превръща снимката в кадър, който си струва да публикуваш, пише текста и хаштаговете и публикува, след като одобриш.",
      note: "Без технически познания и опит със социални мрежи.",
      watch: "Пусни със звук",
      playing: "Върви",
      demo: "Виж демото",
      trial: "2 седмици безплатно · 20 промени",
      noCard: "без карта",
    },
    proof: { live: "Работи в Coffique, София" },
    compare: {
      quoted: "Какви оферти получава малкият бизнес",
      rows: [
        { t: "Администратор на сайт", q: "200 €" },
        { t: "Агенция за социални мрежи", q: "1000 €" },
      ],
      together: "Общо, на месец",
      total: "1200 €",
      unit: "на месец",
      h: "Клаудия прави и двете, от един чат.",
      ours: "49 €",
      note: "Цената на Клаудия за двата плана заедно, без ДДС.",
    },
    chat: {
      eyebrow: "Всичко става в чата",
      h: "Един разговор движи бизнеса ти онлайн.",
      lead: "Без табла, които да учиш. Пишеш или говориш, както би го казал на колега; Клаудия върши работата и ти я показва, преди да излезе онлайн.",
      items: [
        { t: "Сайтът е обновен", d: "Цени, продукти, работно време: едно гласово съобщение, едно натискане." },
        { t: "Профилът в Google е обновен", d: "„Днес сме затворени“ стига и до работното ти време в Google." },
        { t: "Публикувано", d: "Твоята снимка, в нов вид, с текст и хаштагове, в Instagram и Facebook." },
        { t: "Коментарите са с отговор", d: "Тя пише отговора, ти го одобряваш." },
        { t: "Седмицата е планирана", d: "Какво да публикуваш, всеки понеделник." },
      ],
      phone: "Чатът с Клаудия: гласово съобщение става промяна в сайта, снимка става публикация",
      frames: [
        { key: "voice", alt: "Сайтът, обновен от гласово съобщение" },
        { key: "posted", alt: "Публикацията в Instagram и Facebook" },
        { key: "plan", alt: "Планът за седмицата" },
      ],
    },
    channels: {
      h: "В приложението, което вече ползваш",
      sub: "Telegram, WhatsApp или Messenger. Публикациите отиват в Instagram и Facebook. Следва Google Business.",
    },
    trust: {
      h: "Нищо не излиза онлайн без теб.",
      items: [
        { t: "Преглед", d: "Всяка промяна първо се показва, с бутони Приложи, Промени и Откажи." },
        { t: "Връщане", d: "Размисли? Напиши „върни последната промяна“." },
        { t: "Пазач на цените", d: "Цена, която изглежда грешна (4,50 към 14,50), получава втори въпрос, преди да излезе." },
      ],
    },
    pricing: {
      h: "Клаудия помага на бизнеса ти да расте.",
      setup: { t: "Сайт", d: "Нямаш сайт? Правим ти: твой сайт, домейн и хостинг, първата година без доплащане.", price: "199 €", unit: "еднократно" },
      keep: "Имаш ли вече сайт? Свързваме се директно с него, без такса за изработка.",
      plans: [
        { id: "admin" as const, t: "Администратор", price: "19 €", unit: "на месец", d: "Сайтът ти винаги актуален: цени, продукти или меню, работно време, оферти и какво е изчерпано. С текст и глас." },
        { id: "social" as const, t: "Мениджър социални мрежи", price: "39 €", unit: "на месец", d: "Кадри за публикуване от твоите снимки, текстове и хаштагове, постове и истории, отговори на коментари и план за всяка седмица." },
        { id: "both" as const, t: "Двата заедно", price: "49 €", unit: "на месец", d: "Администратор и Мениджър социални мрежи заедно. Спестяваш 9 € на месец.", featured: true, save: "Спестяваш 9 €" },
      ],
      vat: "Цените са без ДДС.",
    },
    closing: { h: "Започни малко. Расти с Клаудия.", sub: "Сайтът и социалните ти мрежи, от един чат. Без технически познания и опит със социални мрежи." },
    footer: { place: "Клаудия, София", telegram: "Telegram бот", coffique: "Виж го на живо в Coffique", privacy: "Поверителност", deletion: "Изтриване на данни" },
  },
};

export type Copy = (typeof copy)["en"];

/** "2 weeks free · 20 changes · no card": "no card" only while TRIAL_REQUIRES_CARD is off. */
export function trialLine(t: Copy, requiresCard: boolean): string {
  return requiresCard ? t.hero.trial : `${t.hero.trial} · ${t.hero.noCard}`;
}
