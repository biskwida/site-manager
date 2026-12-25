// src/menu-import/reader.ts
// Server-only. "Copy the menu we already have": a link, a photo of the QR code on the tables, a PDF or photos of the menu become one
// structured menu for the owner to check. Used by the chat agent (src/agent/menu-import-tools.ts), the chat builder
// (src/builder/menu-read.ts) and the web wizard (src/server/wizard-ai.ts). Nothing is stored or proposed here.
import type Anthropic from "@anthropic-ai/sdk";
import type { Lang } from "../domain/types";
import { PRICE_MIN } from "../domain/pricing";
import { EXTRACT_MAX_FILES, EXTRACT_MAX_TEXT, extractMenuFiles, extractMenuText, type ExtractFailure, type ExtractFile, type ExtractResult } from "../wizard/extract";
import { collectMenu, isSocialLink, MAX_MENU_TEXT, type CollectProblem, type RawFile } from "./collect";
import { qrLink } from "./qr";
import type { OpenLink } from "./safe-open";

export type { RawFile } from "./collect";
export { sniffFile } from "./collect";

export type ReadProblem = CollectProblem | "unreadable" | "too_long" | "busy";
export type MenuRead =
  | {
      ok: true;
      /** Both names filled, within the site's lengths, every dish with a price. */
      menu: ExtractResult;
      from: "link" | "qr" | "files";
      /** Dishes left out because no price could be read, by name. */
      unpriced: string[];
      /** Part of the menu could not be read, or it was longer than one import takes. */
      partial: boolean;
    }
  | { ok: false; code: ReadProblem; from: "link" | "qr" | "files" };

export interface MenuInput {
  link?: string;
  files?: RawFile[];
}
export interface MenuReader {
  /** `quota` is asked before every paid model call; false = no more today. */
  read(input: MenuInput, quota: () => Promise<boolean>): Promise<MenuRead>;
  /** The menu link in the QR code of a photo, or null (no code, or one that leads to a social network). Free. */
  findLink(files: readonly RawFile[]): Promise<string | null>;
}

export const IMPORT_MAX_ITEMS = 200;
export const IMPORT_MAX_CATEGORIES = 40;

type Category = ExtractResult["categories"][number];
export const normName = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** Pieces of at most `max` characters, cut between lines. */
export function pieces(text: string, max = EXTRACT_MAX_TEXT): string[] {
  const out: string[] = [];
  let cur = "";
  for (const whole of text.split("\n")) {
    for (let line = whole; line; line = line.slice(max)) {
      const part = line.slice(0, max);
      if (cur && cur.length + part.length + 1 > max) {
        out.push(cur);
        cur = "";
      }
      cur = cur ? `${cur}\n${part}` : part;
    }
  }
  if (cur) out.push(cur);
  return out;
}

/** The parts of one menu in order: a section that goes on in the next part stays one, and a dish read twice is kept once. */
export function joinParts(parts: readonly ExtractResult[]): ExtractResult {
  const categories: Category[] = [];
  for (const p of parts) for (const c of p.categories) {
    const bg = normName(c.name_bg);
    const en = normName(c.name_en);
    const known = !bg && !en ? categories.at(-1) : categories.find((k) => (bg && normName(k.name_bg) === bg) || (en && normName(k.name_en) === en));
    const into = known ?? { name_bg: c.name_bg, name_en: c.name_en, items: [] };
    if (!known) categories.push(into);
    for (const it of c.items) if (!into.items.some((x) => x.price_eur === it.price_eur && normName(x.name_bg) === normName(it.name_bg) && normName(x.name_en) === normName(it.name_en))) into.items.push(it);
  }
  const notes = (l: Lang) => [...new Set(parts.map((p) => p[`notes_${l}`]).filter(Boolean))].join(" ").slice(0, 1000);
  return { categories, notes_bg: notes("bg"), notes_en: notes("en") };
}

/** Names in both languages and within the site's lengths; dishes without a price are taken out and named; at most what one site takes. */
export function tidyImport(r: ExtractResult): { menu: ExtractResult; unpriced: string[]; cut: boolean } {
  const unpriced: string[] = [];
  let left = IMPORT_MAX_ITEMS;
  let cut = false;
  const categories = r.categories.flatMap((c): Category[] => {
    const items = c.items.flatMap((it) => {
      const name_bg = (it.name_bg || it.name_en).trim().slice(0, 120);
      const name_en = (it.name_en || it.name_bg).trim().slice(0, 120);
      if (!name_bg) return [];
      // A price the model could not read comes as 0, which postProcessExtract lifts to the smallest price there is.
      if (!(it.price_eur > PRICE_MIN)) {
        unpriced.push(name_bg);
        return [];
      }
      if (left <= 0) {
        cut = true;
        return [];
      }
      left--;
      return [{ ...it, name_bg, name_en, desc_bg: it.desc_bg.trim().slice(0, 400), desc_en: it.desc_en.trim().slice(0, 400) }];
    });
    return items.length ? [{ name_bg: (c.name_bg || c.name_en || "Меню").trim().slice(0, 80), name_en: (c.name_en || c.name_bg || "Menu").trim().slice(0, 80), items }] : [];
  });
  return { menu: { ...r, categories: categories.slice(0, IMPORT_MAX_CATEGORIES) }, unpriced, cut: cut || categories.length > IMPORT_MAX_CATEGORIES };
}

export function makeMenuReader(d: { client: Anthropic; model: string; open: OpenLink }): MenuReader {
  const cfg = { model: d.model };

  /** Runs the calls side by side; one that fails leaves a gap (partial), all of them failing is a failure. */
  const readAll = async (calls: (() => Promise<ExtractResult | ExtractFailure>)[], quota: () => Promise<boolean>, from: "link" | "qr" | "files"): Promise<MenuRead> => {
    const allowed: typeof calls = [];
    for (const c of calls) {
      if (!(await quota())) break;
      allowed.push(c);
    }
    if (allowed.length === 0) return { ok: false, code: "busy", from };
    const results = await Promise.all(allowed.map((c) => c()));
    const good = results.filter((r): r is ExtractResult => typeof r !== "string");
    if (good.length === 0) return { ok: false, code: results.includes("too_long") ? "too_long" : "unreadable", from };
    const { menu, unpriced, cut } = tidyImport(joinParts(good));
    if (menu.categories.length === 0 && unpriced.length === 0) return { ok: false, code: "no_menu", from };
    return { ok: true, menu, from, unpriced, partial: cut || good.length < calls.length };
  };

  const readFiles = (files: readonly RawFile[], quota: () => Promise<boolean>, from: "link" | "qr" | "files") =>
    // One call per file: six pages of a long menu do not fit in one reply.
    readAll(files.slice(0, EXTRACT_MAX_FILES).map((f) => () => extractMenuFiles(d.client, cfg, [{ media_type: f.type, data: Buffer.from(f.bytes).toString("base64") } satisfies ExtractFile])), quota, from);

  const readLink = async (link: string, quota: () => Promise<boolean>, from: "link" | "qr"): Promise<MenuRead> => {
    const got = await collectMenu(d.open, link);
    if (!got.ok) return { ...got, from };
    if ("files" in got) return readFiles(got.files, quota, from);
    const parts = pieces(got.text.slice(0, MAX_MENU_TEXT));
    const r = await readAll(parts.map((p, i) => () => extractMenuText(d.client, cfg, p, i + 1, parts.length)), quota, from);
    return r.ok && got.text.length > MAX_MENU_TEXT ? { ...r, partial: true } : r;
  };

  const findLink: MenuReader["findLink"] = async (files) => {
    for (const f of files) {
      if (f.type === "application/pdf") continue;
      const link = await qrLink(f.bytes);
      if (link && !isSocialLink(link)) return link;
    }
    return null;
  };

  return {
    findLink,
    async read(input, quota) {
      if (input.link) return readLink(input.link, quota, "link");
      const files = input.files ?? [];
      const link = await findLink(files);
      const viaLink = link ? await readLink(link, quota, "qr") : null;
      if (viaLink?.ok || files.length === 0) return viaLink ?? { ok: false, code: "no_menu", from: "files" };
      // The code led nowhere, but the photo itself may be the printed menu it stands on.
      const viaPhoto = await readFiles(files, quota, "files");
      return viaPhoto.ok || !viaLink ? viaPhoto : viaLink;
    },
  };
}

/** What went wrong, for the owner. `social`: the code is an Instagram or a map; `no_menu`: a page that fills itself with scripts, or no menu at all. */
const PROBLEMS: Record<ReadProblem, Record<Lang, string>> = {
  bad_link: { bg: "Това не прилича на линк към меню. Пратете линка, който се отваря от QR кода, например https://menu.bg/vasheto-kafene.", en: "That doesn't look like a link to a menu. Send the link the QR code opens, for example https://menu.com/your-cafe." },
  blocked: { bg: "Този линк не мога да отворя: не води към публичен сайт. Пратете снимки или PDF на менюто.", en: "I can't open that link: it doesn't lead to a public website. Send photos or a PDF of the menu." },
  unreachable: { bg: "Линкът не се отвори. Проверете дали работи на телефона ви, или пратете снимки на екрана с менюто.", en: "The link didn't open. Check that it works on your phone, or send screenshots of the menu." },
  too_big: { bg: "Файлът е твърде голям. Пратете снимки на страниците на менюто.", en: "The file is too big. Send photos of the menu's pages." },
  social: { bg: "Този линк води към социална мрежа или карта, не към меню. Пратете линка към самото меню или снимки.", en: "That link leads to a social network or a map, not to a menu. Send the link to the menu itself, or photos." },
  no_menu: { bg: "Не открих ястия с цени там. Някои менюта се виждат само в телефона. Отворете го и ми пратете снимки на екрана.", en: "I found no dishes with prices there. Some menus only show up on a phone. Open it and send me screenshots." },
  unreadable: { bg: "Не успях да прочета менюто. Опитайте отново след малко или пратете по-ясни снимки.", en: "I couldn't read the menu. Try again in a moment, or send clearer photos." },
  too_long: { bg: "Менюто е твърде дълго, за да го прочета наведнъж. Пратете снимки на отделните страници.", en: "The menu is too long to read in one go. Send photos of the separate pages." },
  busy: { bg: "Днес прочетох много менюта и трябва да спра. Опитайте пак утре.", en: "I've read a lot of menus today and have to stop. Please try again tomorrow." },
};
export function problemText(code: ReadProblem, lang: Lang): string {
  return PROBLEMS[code][lang];
}
