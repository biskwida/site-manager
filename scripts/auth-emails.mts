// scripts/auth-emails.mts
// The Supabase Auth emails (sign-in link, first sign-in, invite) in the Claudia look, sent from Claudia <hello@getclaudia.app>.
//   npm run auth:emails                 writes supabase/templates/*.html + subjects.json (to review or paste by hand)
//   npm run auth:emails -- --check      shows what the project uses now (sender, rate limit, whether the templates are Claudia's)
//   npm run auth:emails -- --apply      sends the templates, and with RESEND_API_KEY also the Resend SMTP sender, to the project
// Needs SUPABASE_ACCESS_TOKEN (a personal access token: supabase.com/dashboard/account/tokens) for --check and --apply. The project
// comes from NEXT_PUBLIC_SUPABASE_URL, or --project <ref>. Fill keys with `npm run env:set -- <KEY>`. Never prints a key.
import { mkdirSync, writeFileSync } from "node:fs";
import { authConfigPatch, describeAuthConfig, parseFrom, projectRefFromUrl } from "../src/email/auth-config";
import { AUTH_EMAIL_KINDS, authEmailTemplate } from "../src/email/auth-templates";

const argv = process.argv.slice(2);
const flag = (f: string) => argv.includes(f);
const projectArg = argv.includes("--project") ? argv[argv.indexOf("--project") + 1] : undefined;

const OUT = "supabase/templates";
mkdirSync(OUT, { recursive: true });
const subjects: Record<string, string> = {};
for (const kind of AUTH_EMAIL_KINDS) {
  const t = authEmailTemplate(kind);
  writeFileSync(`${OUT}/${kind}.html`, t.content);
  subjects[kind] = t.subject;
}
writeFileSync(`${OUT}/subjects.json`, JSON.stringify(subjects, null, 2) + "\n");
console.log(`Wrote ${OUT}/{${AUTH_EMAIL_KINDS.join(",")}}.html and subjects.json`);

if (!flag("--check") && !flag("--apply")) process.exit(0);

const ref = projectArg ?? projectRefFromUrl(process.env.NEXT_PUBLIC_SUPABASE_URL);
const token = process.env.SUPABASE_ACCESS_TOKEN?.trim();
if (!ref) {
  console.error("No project: set NEXT_PUBLIC_SUPABASE_URL (https://<ref>.supabase.co) or pass --project <ref>.");
  process.exit(1);
}
if (!token) {
  console.error("SUPABASE_ACCESS_TOKEN is not set. Make one at https://supabase.com/dashboard/account/tokens, then: npm run env:set -- SUPABASE_ACCESS_TOKEN");
  process.exit(1);
}
const api = `https://api.supabase.com/v1/projects/${ref}/config/auth`;
const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
console.log(`Project: ${ref}`);

async function current(): Promise<Record<string, unknown>> {
  const res = await fetch(api, { headers });
  if (!res.ok) {
    console.error(`Supabase answered ${res.status} to reading the auth config. ${res.status === 401 ? "The access token is wrong or expired." : ""}`);
    process.exit(1);
  }
  return (await res.json()) as Record<string, unknown>;
}

if (flag("--apply")) {
  const from = parseFrom(process.env.EMAIL_FROM?.trim() || "Claudia <hello@getclaudia.app>");
  if (!from) {
    console.error("EMAIL_FROM is not an address like: Claudia <hello@getclaudia.app>");
    process.exit(1);
  }
  const resendApiKey = process.env.RESEND_API_KEY?.trim() || null;
  if (!resendApiKey) {
    const before = await current();
    if (!before.smtp_host) {
      // Projects on the Free plan cannot keep custom templates without custom SMTP, and Supabase's own mailer sends 2 an hour.
      console.error("RESEND_API_KEY is not set and the project has no SMTP sender yet. Set it first: npm run env:set -- RESEND_API_KEY");
      process.exit(1);
    }
    console.log("RESEND_API_KEY not set: keeping the SMTP sender the project already has, sending the templates only.");
  }
  const res = await fetch(api, { method: "PATCH", headers, body: JSON.stringify(authConfigPatch({ resendApiKey, from })) });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { message?: unknown } | null;
    console.error(`Supabase refused the change (${res.status})${typeof body?.message === "string" ? `: ${body.message}` : ""}. Nothing was changed.`);
    process.exit(1);
  }
  console.log(`Applied: ${AUTH_EMAIL_KINDS.length} templates${resendApiKey ? `, sender ${from.name} <${from.email}> via Resend SMTP` : ""}.`);
}

for (const line of describeAuthConfig(await current())) console.log(line);
