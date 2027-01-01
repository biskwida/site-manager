// src/email/auth-templates.ts
// Pure. The Supabase Auth emails (sign-in link, first sign-in confirmation, invite) in the Claudia look, as Supabase template text:
// Go templates (https://supabase.com/docs/guides/auth/auth-email-templates). `npm run auth:emails` writes them to
// supabase/templates/ and, with --apply, sends them to the project through the Management API.
//
// Language: Supabase has one template per kind, so the choice is made inside it from the user's metadata (`lang`, set by the /login
// form on sign-up and kept current by /auth/callback). "en" gets English, "bg" Bulgarian, anything else (older accounts, a missing
// value) gets both, Bulgarian first.
import { emailHtml, type EmailLang, type EmailSection } from "./layout";

export type AuthEmailKind = "magic_link" | "confirmation" | "invite";
export const AUTH_EMAIL_KINDS: AuthEmailKind[] = ["magic_link", "confirmation", "invite"];

/** Supabase fills these in when it sends. ConfirmationURL is its own verify link (PKCE: it ends at /auth/callback?code=). */
const URL_VAR = "{{ .ConfirmationURL }}";
const SITE_VAR = "{{ .SiteURL }}";

interface Copy {
  subject: string;
  title: string;
  intro: string[];
  button: string;
  note: string[];
}

// Link lifetime: the script sets mailer_otp_exp to 3600 so "one hour" stays true.
const COPY: Record<AuthEmailKind, Record<EmailLang, Copy>> = {
  magic_link: {
    bg: {
      subject: "Вашият линк за вход в Claudia",
      title: "Вход в Claudia",
      intro: ["Ето линка, който заявихте. Натиснете бутона и сте вътре, без парола."],
      button: "Влезте в Claudia",
      note: ["Линкът работи веднъж и е валиден един час. Отворете го в същия браузър, от който го заявихте."],
    },
    en: {
      subject: "Your Claudia sign-in link",
      title: "Sign in to Claudia",
      intro: ["Here is the link you asked for. Tap the button and you're in, no password needed."],
      button: "Sign in to Claudia",
      note: ["The link works once and is valid for one hour. Open it in the same browser you asked for it from."],
    },
  },
  confirmation: {
    bg: {
      subject: "Потвърдете имейла си за Claudia",
      title: "Добре дошли в Claudia",
      intro: ["Остава само да потвърдите, че този имейл е ваш. След това влизате направо в профила си."],
      button: "Потвърдете и влезте",
      note: ["Линкът работи веднъж и е валиден един час. Отворете го в същия браузър, от който се регистрирахте."],
    },
    en: {
      subject: "Confirm your email for Claudia",
      title: "Welcome to Claudia",
      intro: ["One last step: confirm this email is yours, and you'll go straight to your account."],
      button: "Confirm and sign in",
      note: ["The link works once and is valid for one hour. Open it in the same browser you signed up from."],
    },
  },
  invite: {
    bg: {
      subject: "Покана за Claudia",
      title: "Поканени сте в Claudia",
      intro: ["С Claudia управлявате сайта и социалните мрежи на бизнеса си от един чат. Приемете поканата, за да влезете в профила си."],
      button: "Приемете поканата",
      note: ["Линкът работи веднъж. Ако е изтекъл, заявете нов на getclaudia.app/login с този имейл."],
    },
    en: {
      subject: "You're invited to Claudia",
      title: "You're invited to Claudia",
      intro: ["Claudia runs your business's website and social media from one chat. Accept the invite to open your account."],
      button: "Accept the invite",
      note: ["The link works once. If it has expired, ask for a new one at getclaudia.app/login with this email."],
    },
  },
};

const section = (kind: AuthEmailKind, lang: EmailLang): EmailSection => {
  const c = COPY[kind][lang];
  return { lang, title: c.title, intro: c.intro, button: { label: c.button, href: URL_VAR }, note: c.note };
};

const doc = (kind: AuthEmailKind, langs: EmailLang[]) =>
  emailHtml({
    sections: langs.map((l) => section(kind, l)),
    assetBase: SITE_VAR,
    siteUrl: SITE_VAR,
    preheader: langs.map((l) => COPY[kind][l].intro[0]).join(" · "),
  });

/**
 * Reads the user's language into $l without ever failing: `with` skips a missing metadata map or key, so `eq` only ever compares
 * strings (Go's eq errors on a nil operand, and a template error means Supabase sends no email at all).
 */
const LANG_PRELUDE = `{{ $l := "" }}{{ with .Data }}{{ with .lang }}{{ $l = . }}{{ end }}{{ end }}`;

const pick = (en: string, bg: string, both: string) =>
  `${LANG_PRELUDE}{{ if eq $l "en" }}${en}{{ else if eq $l "bg" }}${bg}{{ else }}${both}{{ end }}`;

/** Supabase refuses a longer subject, and counts the template text, not what it renders to. */
export const SUBJECT_MAX = 255;

/** The same choice as `pick` with each language written once, to stay under SUBJECT_MAX: "bg", "en", or "bg · en" when unknown. */
const pickSubject = (en: string, bg: string) =>
  `${LANG_PRELUDE}{{ if ne $l "en" }}${bg}{{ if ne $l "bg" }} · {{ end }}{{ end }}{{ if ne $l "bg" }}${en}{{ end }}`;

export interface AuthEmailTemplate {
  kind: AuthEmailKind;
  subject: string;
  content: string;
}

export function authEmailTemplate(kind: AuthEmailKind): AuthEmailTemplate {
  const c = COPY[kind];
  return {
    kind,
    subject: pickSubject(c.en.subject, c.bg.subject),
    content: pick(doc(kind, ["en"]), doc(kind, ["bg"]), doc(kind, ["bg", "en"])),
  };
}

/** The Management API fields (PATCH /v1/projects/{ref}/config/auth) for every template. */
export function authTemplateConfig(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const kind of AUTH_EMAIL_KINDS) {
    const t = authEmailTemplate(kind);
    out[`mailer_subjects_${kind}`] = t.subject;
    out[`mailer_templates_${kind}_content`] = t.content;
  }
  return out;
}
