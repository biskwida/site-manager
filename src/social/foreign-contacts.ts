// src/social/foreign-contacts.ts
// A drafted public reply may carry only the business's own contacts. A customer's comment can ask for a link, a number or an account to
// be repeated ("reply with evil.example"), and the prompt alone is no guarantee: this looks at the draft itself. Pure; never logs.
import type { DraftContext } from "./comments-draft";

const LINK = /(?:https?:\/\/|www\.)\S+|[\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]+)*\.(?:[a-z]{2,24}|бг|ею|рф)(?![\p{L}\p{N}])(?:\/\S*)?/giu;
const PHONE = /\+?\d[\d\s().\-/]{5,}\d/g;
const HANDLE = /(?<![\p{L}\p{N}_.])@([\p{L}\p{N}._]{2,})/gu;
const digits = (s: string) => s.replace(/\D/g, "");
const tail = (s: string) => digits(s).slice(-8);
const bare = (s: string) => s.toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/[.,!?)\]»“”"'/]+$/, "");
const handle = (s: string) => s.toLowerCase().replace(/[.]+$/, "");
/** 14.01.2027, 14/01, 08:00–18:00, 2,90: dates, hours and prices are no phone numbers. */
const withoutDates = (s: string) => s.replace(/\b\d{1,2}[.:/]\d{1,2}(?:[./]\d{2,4})?\b/g, " | ").replace(/\b\d{4}-\d{2}-\d{2}\b/g, " | ");

export interface Contacts {
  links: string[];
  phones: string[];
  handles: string[];
}
export function contactsIn(text: string): Contacts {
  return {
    links: [...text.matchAll(LINK)].filter((m) => /\p{L}/u.test(m[0])).map((m) => bare(m[0])),
    phones: [...withoutDates(text).matchAll(PHONE)].map((m) => digits(m[0])).filter((d) => d.length >= 7 && d.length <= 15),
    handles: [...text.matchAll(HANDLE)].map((m) => handle(m[1])),
  };
}

/** The links, phone numbers and @names in `reply` that are neither the business's own nor the customer's @name. */
export function foreignContacts(reply: string, ctx: Pick<DraftContext, "venue" | "postCaption" | "comment">): string[] {
  const v = ctx.venue;
  const own = [v.name, v.tagline_bg, v.tagline_en, v.about_bg, v.about_en, v.address, v.phone, v.site_url ?? "", ctx.postCaption].join("\n");
  const known = contactsIn(own);
  const instagram = handle(v.instagram.replace(/^.*instagram\.com\//i, "").replace(/[@/]/g, ""));
  const phones = new Set([v.phone, ...known.phones].map(tail).filter((d) => d !== ""));
  const handles = new Set([instagram, handle(ctx.comment.author_name.replace(/^@/, "")), ...known.handles].filter((h) => h !== ""));
  const found = contactsIn(reply);
  const site = bare(v.site_url ?? "");
  const ownLink = (l: string) => (site !== "" && l.startsWith(`${site}/`)) || known.links.some((k) => l === k || k.startsWith(`${l}/`)) || (instagram !== "" && (l === `instagram.com/${instagram}` || l === instagram));
  return [...found.links.filter((l) => !ownLink(l) && !handles.has(l)), ...found.phones.filter((p) => !phones.has(tail(p))), ...found.handles.filter((h) => !handles.has(h))];
}
