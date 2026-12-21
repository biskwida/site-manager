// src/email/auth-config.ts
// Pure. What `npm run auth:emails -- --apply` sends to Supabase (PATCH /v1/projects/{ref}/config/auth) and how `--check` reads the
// answer back. Field names: https://supabase.com/docs/guides/auth/auth-smtp and .../auth-email-templates (Management API sections).
import { authEmailTemplate, authTemplateConfig, AUTH_EMAIL_KINDS } from "./auth-templates";

/** Resend's SMTP relay (https://resend.com/docs/send-with-supabase-smtp): user "resend", password = an API key. */
export const RESEND_SMTP = { host: "smtp.resend.com", port: "465", user: "resend" } as const;

/** Sign-in emails an hour, project-wide. Supabase keeps 2 an hour when SMTP is set through the API unless this is sent too. */
export const EMAIL_RATE_PER_HOUR = 30;
/** How long a sign-in link works, in seconds. The templates say "one hour". */
export const LINK_LIFETIME_S = 3600;

/** "Claudia <hello@getclaudia.app>" → { name: "Claudia", email: "hello@getclaudia.app" }; a bare address gets the name Claudia. */
export function parseFrom(from: string): { name: string; email: string } | null {
  const m = /^\s*(?:"?([^"<]*?)"?\s*<([^<>\s]+@[^<>\s]+)>|([^<>\s]+@[^<>\s]+))\s*$/.exec(from);
  if (!m) return null;
  const email = m[2] ?? m[3];
  return { name: (m[1] ?? "").trim() || "Claudia", email };
}

/** https://<ref>.supabase.co → <ref>; null for anything else (a local or custom URL). */
export function projectRefFromUrl(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const m = /^([a-z0-9]{20})\.supabase\.co$/.exec(new URL(url).hostname);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

/** The PATCH body: templates and link lifetime always; Resend SMTP and the email rate limit only with a key. */
export function authConfigPatch(o: { resendApiKey: string | null; from: { name: string; email: string } }): Record<string, unknown> {
  const body: Record<string, unknown> = { ...authTemplateConfig(), mailer_otp_exp: LINK_LIFETIME_S };
  if (o.resendApiKey) {
    Object.assign(body, {
      smtp_host: RESEND_SMTP.host,
      smtp_port: RESEND_SMTP.port,
      smtp_user: RESEND_SMTP.user,
      smtp_pass: o.resendApiKey,
      smtp_admin_email: o.from.email,
      smtp_sender_name: o.from.name,
      rate_limit_email_sent: EMAIL_RATE_PER_HOUR,
    });
  }
  return body;
}

/** Lines for --check, from GET config/auth. Never prints smtp_pass or any other secret. */
export function describeAuthConfig(cfg: Record<string, unknown>): string[] {
  const s = (k: string) => (typeof cfg[k] === "string" || typeof cfg[k] === "number" ? String(cfg[k]) : "(not set)");
  const lines = [
    `Sender: ${cfg.smtp_host ? `${s("smtp_sender_name")} <${s("smtp_admin_email")}> via ${s("smtp_host")}:${s("smtp_port")}` : "Supabase's own mailer (noreply@mail.app.supabase.io), not Claudia"}`,
    `Emails per hour: ${s("rate_limit_email_sent")}`,
    `Link lifetime: ${s("mailer_otp_exp")} s`,
    `Confirm email: ${cfg.mailer_autoconfirm === true ? "OFF (should be ON, see docs/AUTH-SETUP.md)" : "on"}`,
    `Site URL: ${s("site_url")}`,
  ];
  for (const kind of AUTH_EMAIL_KINDS) {
    const t = authEmailTemplate(kind);
    const same = cfg[`mailer_templates_${kind}_content`] === t.content && cfg[`mailer_subjects_${kind}`] === t.subject;
    lines.push(`Template ${kind}: ${same ? "Claudia's (up to date)" : "NOT Claudia's current one"}`);
  }
  return lines;
}
