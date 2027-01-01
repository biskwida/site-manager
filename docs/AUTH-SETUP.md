# Accounts (Supabase Auth): owner setup

Claudia owners sign in with an email link or Google (`/login`). This is what the owner configures once, in the Supabase and Google dashboards and in Vercel. Code: `src/server/session.ts`, `src/server/auth-callback.ts`, `app/login`, `app/auth`, `scripts/account-invite.mts`.

## 1. Database

Follow the "Database first" list in [DOMAIN-SWITCH.md](DOMAIN-SWITCH.md#a-database-first-before-deploying-this-branch) (all five migrations, then `policies.sql`). For the accounts alone it is:

```
npm run db:apply -- supabase/migrations/2026-10-19-venue-users.sql
npm run db:apply -- supabase/migrations/2026-10-19-billing.sql
npm run db:apply -- supabase/policies.sql
```

`policies.sql` also covers `billing_events`; it skips that table when the billing migration has not been applied, so the order is forgiving, but apply the billing migration first so the table gets its protection in the same run.

`venue_users` and `account_invites` are server-only (RLS on, nothing granted to anon or authenticated). `npm run check:rls` proves it.

## 2. Supabase dashboard

**Authentication, Providers, Email: keep "Confirm email" ON.** This is a security setting, not a preference. An account invite (`account:invite`) is a promise of a venue to whoever owns an email address, and `/auth/callback` claims it right after a sign-in. With "Confirm email" off, someone could register with an address they do not own and be handed that venue. The callback also refuses to claim unless Supabase reports the email as confirmed, but that check only protects you while this switch stays on. Invites are claimed in `/auth/callback` and nowhere else.

**Authentication, Providers, Google:** enable it and paste the Google OAuth client ID and secret. In the Google Cloud console the authorised redirect URI is the one Supabase shows on that page (`https://<project>.supabase.co/auth/v1/callback`).

**Authentication, URL Configuration:**
- Site URL: `https://getclaudia.app`
- Redirect URLs: `https://getclaudia.app/auth/callback`, `http://localhost:3000/auth/callback` and, for the testing window before the domain moves, `https://site-manager-lovat.vercel.app/auth/callback` (remove it once the app is only used on getclaudia.app)

**Authentication, SMTP Settings and Email Templates: one command.** The sign-in emails must come from Claudia, not from Supabase's
shared mailer (which sends 2 emails an hour, from a Supabase address, with Supabase's plain text). With `RESEND_API_KEY` and
`SUPABASE_ACCESS_TOKEN` (a personal access token from supabase.com/dashboard/account/tokens) in `.env.local`:

```
npm run auth:emails -- --apply     # Resend SMTP sender Claudia <hello@getclaudia.app>, 30 emails/hour, links valid 1 hour, the 3 templates
npm run auth:emails -- --check     # what the project uses now; prints no secret
```

The templates (sign-in link, first sign-in confirmation, invite) are made in `src/email/auth-templates.ts` in the Claudia look
(`src/email/layout.ts`, logo from `public/email/` on the Site URL, so deploy before applying). Each picks its language from the
account's `user_metadata.lang` (set by `/login` on sign-up, kept current by `/auth/callback`): English, Bulgarian, or both
(Bulgarian first) when unknown. `npm run auth:emails` alone writes them to `supabase/templates/` for review or pasting by hand
(Authentication, Email Templates; subjects in `subjects.json`). Delete the access token in Supabase afterwards.

Done in production on 2027-01-01 without keys: Resend, Settings, Integrations, Connect to Supabase (makes the key and the SMTP
settings), then the three templates and subjects pasted in Authentication, Emails. After changing a template here, set it in Supabase
again: a deploy does not do it. Supabase refuses a subject template over 255 characters.

By hand instead: Authentication, SMTP Settings: host `smtp.resend.com`, port 465, user `resend`, password = the Resend API key,
sender `hello@getclaudia.app`, name `Claudia`; then Rate Limits, emails per hour 30.

## 3. Resend and Vercel env

- Resend: verify the sending domain getclaudia.app (the DNS records Resend lists).
- Vercel env: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `RESEND_API_KEY`, `EMAIL_FROM` (optional, default `Claudia <hello@getclaudia.app>`) and `APP_HOST=getclaudia.app`.
- `npm run account:invite -- --slug <s> --email <e>` stores the invite and emails the sign-in link only when `RESEND_API_KEY` is set AND `APP_HOST` is set explicitly in the env (the link must point at the real host). Otherwise it stores the invite and says so; the owner signs in at `/login` with that email and the first sign-in claims it.
- **Once any account is linked to a venue, every chat owner of that venue gets the dashboard link (`/dashboard/<slug>`, "log in with your email") instead of the key link, and only linked accounts can open it. Link each owner's email with `account:invite` before (or right after) the first one, or the other owners lose their way into the dashboard.**

## 4. Known caveat: email scanners and one-time links

Some mail providers and corporate scanners open every link in an email before the person does. A sign-in link is single-use, so a scanner can use it up and the owner sees "The link did not work or has expired". Nothing is lost: the owner asks for a new link at `/login` with the same email, and the invite is claimed on that first successful sign-in. If an owner reports this twice, send them to the Google button instead.
