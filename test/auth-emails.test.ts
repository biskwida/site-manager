// test/auth-emails.test.ts — the Supabase Auth email templates (src/email/auth-templates.ts) and the config the script sends.
import { describe, expect, it } from "vitest";
import { authConfigPatch, describeAuthConfig, parseFrom, projectRefFromUrl } from "@/src/email/auth-config";
import { AUTH_EMAIL_KINDS, authEmailTemplate, authTemplateConfig, SUBJECT_MAX } from "@/src/email/auth-templates";

const branches = (s: string) => {
  const m = /^\{\{ \$l := "" \}\}\{\{ with \.Data \}\}\{\{ with \.lang \}\}\{\{ \$l = \. \}\}\{\{ end \}\}\{\{ end \}\}\{\{ if eq \$l "en" \}\}([\s\S]*)\{\{ else if eq \$l "bg" \}\}([\s\S]*)\{\{ else \}\}([\s\S]*)\{\{ end \}\}$/.exec(s);
  if (!m) throw new Error("not a language switch");
  return { en: m[1], bg: m[2], both: m[3] };
};

describe("auth email templates", () => {
  it.each(AUTH_EMAIL_KINDS)("%s: English, Bulgarian, and both when the language is unknown", (kind) => {
    const t = authEmailTemplate(kind);
    const c = branches(t.content);
    expect(c.en).toContain('lang="en"');
    expect(c.en).not.toContain('lang="bg"');
    expect(c.bg).toContain('lang="bg"');
    expect(c.bg).not.toContain('lang="en"');
    expect(c.both.indexOf('lang="bg"')).toBeLessThan(c.both.indexOf('<div lang="en"'));
    for (const part of [c.en, c.bg, c.both]) {
      expect(part).toContain('href="{{ .ConfirmationURL }}"');
      expect(part).toContain('src="{{ .SiteURL }}/email/claudia-logo.png"');
      expect(part).toContain("#684479");
      expect(part).not.toContain(">{{ .ConfirmationURL }}<"); // the long supabase.co address is only behind the button
      expect(part).not.toMatch(/\{\{(?! \.ConfirmationURL \}\}| \.SiteURL \}\})/); // no other template action inside a branch
    }
    expect(t.subject.length).toBeLessThanOrEqual(SUBJECT_MAX);
    expect(t.subject).not.toContain("\n");
  });

  it("writes each subject once per language, with a separator only when both are shown", () => {
    expect(authEmailTemplate("magic_link").subject).toMatch(
      /\{\{ if ne \$l "en" \}\}Вашият линк за вход в Claudia\{\{ if ne \$l "bg" \}\} · \{\{ end \}\}\{\{ end \}\}\{\{ if ne \$l "bg" \}\}Your Claudia sign-in link\{\{ end \}\}$/,
    );
  });

  it("maps every kind to the Management API field names", () => {
    expect(Object.keys(authTemplateConfig()).sort()).toEqual(
      AUTH_EMAIL_KINDS.flatMap((k) => [`mailer_subjects_${k}`, `mailer_templates_${k}_content`]).sort(),
    );
  });
});

describe("auth config", () => {
  it("parses the sender", () => {
    expect(parseFrom("Claudia <hello@getclaudia.app>")).toEqual({ name: "Claudia", email: "hello@getclaudia.app" });
    expect(parseFrom('"Claudia" <hello@getclaudia.app>')).toEqual({ name: "Claudia", email: "hello@getclaudia.app" });
    expect(parseFrom("hello@getclaudia.app")).toEqual({ name: "Claudia", email: "hello@getclaudia.app" });
    expect(parseFrom("Claudia")).toBeNull();
  });

  it("reads the project ref from the Supabase URL only", () => {
    expect(projectRefFromUrl("https://gugzunosubqvakybelpr.supabase.co")).toBe("gugzunosubqvakybelpr");
    expect(projectRefFromUrl("http://127.0.0.1:54321")).toBeNull();
    expect(projectRefFromUrl(undefined)).toBeNull();
  });

  it("sends Resend SMTP and a real rate limit only with a key", () => {
    const from = { name: "Claudia", email: "hello@getclaudia.app" };
    const withKey = authConfigPatch({ resendApiKey: "re_x", from });
    expect(withKey).toMatchObject({ smtp_host: "smtp.resend.com", smtp_port: "465", smtp_user: "resend", smtp_pass: "re_x", smtp_admin_email: "hello@getclaudia.app", smtp_sender_name: "Claudia", rate_limit_email_sent: 30, mailer_otp_exp: 3600 });
    const without = authConfigPatch({ resendApiKey: null, from });
    expect(Object.keys(without).some((k) => k.startsWith("smtp_"))).toBe(false);
    expect(without.mailer_templates_magic_link_content).toBe(withKey.mailer_templates_magic_link_content);
  });

  it("never prints the SMTP password", () => {
    const lines = describeAuthConfig({ smtp_host: "smtp.resend.com", smtp_port: "465", smtp_pass: "re_secret", smtp_admin_email: "hello@getclaudia.app", smtp_sender_name: "Claudia", ...authTemplateConfig() }).join("\n");
    expect(lines).not.toContain("re_secret");
    expect(lines).toContain("Claudia <hello@getclaudia.app> via smtp.resend.com:465");
    expect(lines).toContain("Template magic_link: Claudia's (up to date)");
    expect(describeAuthConfig({}).join("\n")).toContain("not Claudia");
  });
});
