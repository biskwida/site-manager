// src/email/layout.ts
// Pure. The one look of every email Claudia sends (H1 brand: Warm Ivory page, white card, Velvet Plum pill button, Geologica with
// safe fallbacks, the colour logo as a PNG because mail clients do not show SVG). Used by the Supabase Auth templates
// (src/email/auth-templates.ts) and by the mails the app sends itself (account:invite). Table layout and inline styles only: that
// is what Gmail, Outlook and Apple Mail all render the same.
import { COMPANY } from "../legal/company";

export type EmailLang = "bg" | "en";

export const BRAND = {
  plum: "#684479",
  orchid: "#D9C5E2",
  ivory: "#F7F2E9",
  charcoal: "#352C3A",
  muted: "#6A5E70",
  border: "#E6DDE8",
} as const;

/** Served from public/email/ on the app host. The logo is never retyped as text, only this image (alt text "Claudia"). */
export const LOGO_PATH = "/email/claudia-logo.png";
export const LOGO_WIDTH = 132; // px shown; the file is 4x for sharp screens
export const LOGO_HEIGHT = Math.round((LOGO_WIDTH * 179) / 448.321);

const FONT = "Geologica, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

/** One language block of an email. Every string is inserted as is: callers escape what they did not write themselves. */
export interface EmailSection {
  lang: EmailLang;
  title: string;
  /** Paragraphs above the button. */
  intro: string[];
  button: { label: string; href: string };
  /** Small print under the button (how long the link works, what to do if it fails). */
  note: string[];
  /** "Or copy this link:" — shown with the raw link under it, for clients that break buttons. */
  copyLabel: string;
}

const FOOTER: Record<EmailLang, { tagline: string; ignore: string; company: string }> = {
  bg: {
    tagline: "Claudia · Всичко от един чат.",
    ignore: "Не сте го заявили вие? Просто игнорирайте този имейл, нищо няма да се промени.",
    company: `${COMPANY.name.bg}, ЕИК ${COMPANY.eik}`,
  },
  en: {
    tagline: "Claudia · Run it all from one chat.",
    ignore: "Didn't ask for this? Just ignore this email, nothing will change.",
    company: `${COMPANY.name.en}, UIC ${COMPANY.eik}`,
  },
};

function sectionHtml(s: EmailSection): string {
  const p = (t: string) => `<p style="margin:0 0 16px;font-size:16px;line-height:24px;color:${BRAND.charcoal}">${t}</p>`;
  const small = (t: string) => `<p style="margin:0 0 8px;font-size:14px;line-height:20px;color:${BRAND.muted}">${t}</p>`;
  return `<div lang="${s.lang}">
<h1 style="margin:0 0 16px;font-family:${FONT};font-size:24px;line-height:32px;font-weight:600;color:${BRAND.charcoal}">${s.title}</h1>
${s.intro.map(p).join("\n")}
<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 24px"><tr><td style="border-radius:999px;background:${BRAND.plum}">
<a href="${s.button.href}" style="display:inline-block;padding:14px 28px;border-radius:999px;background:${BRAND.plum};color:#ffffff;font-family:${FONT};font-size:16px;line-height:20px;font-weight:600;text-decoration:none">${s.button.label}</a>
</td></tr></table>
${s.note.map(small).join("\n")}
<p style="margin:16px 0 4px;font-size:13px;line-height:18px;color:${BRAND.muted}">${s.copyLabel}</p>
<p style="margin:0;font-size:13px;line-height:18px;word-break:break-all"><a href="${s.button.href}" style="color:${BRAND.plum}">${s.button.href}</a></p>
</div>`;
}

function footerHtml(langs: EmailLang[], siteUrl: string): string {
  const lines = langs.flatMap((l) => [FOOTER[l].tagline, FOOTER[l].ignore]);
  const company = FOOTER[langs[0]].company;
  return `<p style="margin:0 0 6px;font-size:12px;line-height:18px;color:${BRAND.muted}">${lines.join("<br>")}</p>
<p style="margin:0;font-size:12px;line-height:18px;color:${BRAND.muted}">${company} · <a href="${siteUrl}" style="color:${BRAND.muted}">getclaudia.app</a></p>`;
}

/**
 * The full HTML document. `sections` is one language, or two (Bulgarian first, then English, with a thin rule between) when the
 * reader's language is not known. `assetBase` is where the logo lives (https://getclaudia.app, or a Supabase template variable).
 */
export function emailHtml(o: { sections: EmailSection[]; assetBase: string; siteUrl?: string; preheader?: string }): string {
  const siteUrl = o.siteUrl ?? "https://getclaudia.app";
  const langs = o.sections.map((s) => s.lang);
  const body = o.sections.map(sectionHtml).join(`\n<hr style="border:none;border-top:1px solid ${BRAND.border};margin:32px 0">\n`);
  const pre = o.preheader
    ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent">${o.preheader}</div>\n`
    : "";
  return `<!DOCTYPE html>
<html lang="${langs[0]}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<link href="https://fonts.googleapis.com/css2?family=Geologica:wght@400;600&amp;display=swap" rel="stylesheet">
<title>Claudia</title>
</head>
<body style="margin:0;padding:0;background:${BRAND.ivory};font-family:${FONT};color:${BRAND.charcoal}">
${pre}<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${BRAND.ivory}">
<tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px">
<tr><td style="padding:0 8px 20px"><img src="${o.assetBase}${LOGO_PATH}" width="${LOGO_WIDTH}" height="${LOGO_HEIGHT}" alt="Claudia" style="display:block;border:0;width:${LOGO_WIDTH}px;height:${LOGO_HEIGHT}px"></td></tr>
<tr><td style="background:#ffffff;border:1px solid ${BRAND.border};border-radius:16px;padding:32px 28px;font-family:${FONT}">
${body}
</td></tr>
<tr><td style="padding:20px 8px 0;font-family:${FONT}">
${footerHtml(langs, siteUrl)}
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>
`;
}
