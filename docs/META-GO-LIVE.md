# Meta go-live: from testers to real customers

Status 2026-12-08. The company is registered: **„ХАЛФМУН СОЛЮШЪНС“ ЕООД (HALFMOON SOLUTIONS EOOD)**, ЕИК 209052922, entered in the Commercial Register on 05.12.2026. That unblocks Meta Business Verification, the first step below.

Until these steps are done, Messenger, Instagram, Facebook posting and WhatsApp work only for people with a role on the Meta app (testers). Telegram and website edits already work for everyone.

Our app is a **Business** app. Business apps have no Development/Live switch: what matters is the **access level** of each permission. Standard access = only app roles. Advanced access = everyone, and needs Business Verification + App Review ([Meta: access levels](https://developers.facebook.com/documentation/development/graph-api/overview/access-levels), [Meta: release](https://developers.facebook.com/documentation/development/release)).

## Order of work

| # | Step | Who | Typical wait |
|---|------|-----|--------------|
| 1 | Business Verification of the portfolio | Tanya (Meta Business Settings) | 2 working days to 2 weeks |
| 2 | App settings → Basic filled in | Tanya (developers.facebook.com) | none |
| 3 | Production has the Meta keys and webhooks | Tanya + Claude (Vercel) | none |
| 4 | App Review: advanced access for the permissions below | Tanya submits, Claude writes texts and screencast scripts | ~20 days per try; plan 3 to 6 weeks |
| 5 | WhatsApp: real number + display name | Tanya | 1 to 3 days for the name |

Steps 1, 2 and 5 can run in parallel. Step 4 can be submitted only after step 1 is approved.

## 1. Business Verification

Meta Business Suite → Settings → Business info (and Security Center → Start verification).

- Legal name exactly as in the register: `ХАЛФМУН СОЛЮШЪНС ЕООД` (Latin form `HALFMOON SOLUTIONS EOOD`). If Meta asks for one script, use the Latin form and upload the Bulgarian document; it accepts both.
- Registered address and the company phone exactly as in the register.
- Website: `https://getclaudia.app`. Its privacy page and footer name the company and the ЕИК (claudia-landing, 2026-12-08), which Meta matches against the documents.
- Document: an **Удостоверение за актуално състояние** from the Commercial Register (portal.registryagency.bg → Справки), or a screenshot/PDF of the company's public register entry showing name, ЕИК and address. A utility bill or bank statement in the company's name also works for the address.
- Confirmation method: email at the domain (for example `hello@getclaudia.app`) or domain verification (DNS TXT record). Phone confirmation works too if the number is listed publicly with the company name.
- The person verifying must be an admin of the portfolio and should use the same name as on her (valid) ID; Tanya's ID card expired on 29.11.2026, so if Meta asks for ID, use the passport or the new card.

## 2. App settings → Basic

| Field | Value |
|-------|-------|
| Privacy Policy URL | `https://getclaudia.app/privacy` |
| User data deletion | Data deletion instructions URL `https://site-manager-lovat.vercel.app/data-deletion`, or the callback `https://site-manager-lovat.vercel.app/api/meta/data-deletion` (the code supports both) |
| Terms of Service URL | optional; leave empty until we have terms |
| App icon | 1024×1024 PNG, the Claudia mark |
| Category | Business and pages |
| App domains | `getclaudia.app`, `site-manager-lovat.vercel.app` |
| Contact email | a real address that Tanya reads |
| Business portfolio | the verified Halfmoon portfolio |

Also set the Deauthorize callback `https://site-manager-lovat.vercel.app/api/meta/deauthorize` under Facebook Login for Business → Settings and under Instagram → API setup with Instagram login (Data deletion request URL `…/api/meta/data-deletion` there too). After the domain switch (docs/DOMAIN-SWITCH.md) these become `https://getclaudia.app/...`.

Known issue found 2026-12-08: the claudia-landing Vercel project's `NEXT_PUBLIC_CONTACT_EMAIL` is misspelled (`topachaova`, a missing "r"), so the privacy page and every "Talk to us" button point at a wrong address. Fix the value in Vercel → claudia-landing → Settings → Environment Variables and redeploy. Better: use a company address such as `hello@getclaudia.app`.

## 3. Production ready for reviewers

Meta reviewers test the real app. Before submitting:

- The Meta keys (`META_APP_SECRET`, `META_VERIFY_TOKEN`, `META_PAGE_TOKEN`, `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `MESSENGER_PAGE_HANDLE`, `INSTAGRAM_USERNAME`, `WHATSAPP_NUMBER`, `META_APP_ID`, `INSTAGRAM_APP_ID`, `INSTAGRAM_APP_SECRET`) are on the **Production** target, and the webhooks point at `https://site-manager-lovat.vercel.app/api/meta` (CHANNELS.md "After merge", step 2). `npm run meta:setup` with the production `PUBLIC_BASE_URL` does the subscriptions.
- `PRIVACY_CONTACT_EMAIL` is set on production.
- A test venue the reviewer can use, with its owner link, and a test Facebook Page + Instagram professional account to connect in the dashboard.

## 4. App Review: permissions to request (advanced access)

Taken from the code (`src/server/social-connect.ts` `FB_SCOPES` / `IG_PUBLISH_SCOPES`, `src/channels/meta/*`, `scripts/meta-setup.mts`). Submit all in one go; Meta approves or rejects each permission on its own.

**A. The owner chats with Claudia on Messenger and Instagram** (Claudia's own Page)

| Permission | Why (text for the form) |
|------------|-------------------------|
| `pages_messaging` | Business owners write to the Claudia Page on Messenger to update their website and social accounts. Claudia replies with a preview and Approve / Edit / Cancel buttons, then confirms. Replies only; we start no conversation outside the 24-hour window. |
| `instagram_manage_messages` | Same flow when the owner writes to Claudia's Instagram account. |
| `pages_manage_metadata` | Subscribes our Page to the messaging webhooks and sets the Get Started button. |

**B. Posting to the venue's own Facebook Page** (Facebook Login for Business, the venue owner connects their Page in the dashboard)

| Permission | Why |
|------------|-----|
| `pages_show_list` | Lets the owner pick which of their Pages Claudia manages. |
| `pages_manage_posts` | Publishes the posts the owner approved in chat (for example today's menu or a new price). |
| `pages_read_engagement` | Reads the Page name and the reach and likes of posts we published, shown back to the owner. |
| `pages_read_user_content` | Reads new comments on those posts so Claudia can draft a reply for the owner to approve. |
| `pages_manage_engagement` | Posts the approved reply to a comment. |

**C. Instagram posting** (Instagram API with Instagram Login)

| Permission | Why |
|------------|-----|
| `instagram_business_basic` | Reads the connected professional account's id and username. |
| `instagram_business_content_publish` | Publishes the posts and stories the owner approved. |
| `instagram_business_manage_insights` | Shows the owner how those posts performed. |
| `instagram_business_manage_comments` | Reads comments and posts the owner-approved replies. |

**Screencast** (one per group, 1 to 3 minutes, English UI subtitles or captions if the app is in Bulgarian):

- A: open `m.me/<page>` → send the owner code → "Cappuccino is now 3.20" → preview with buttons → tap Approve → "Applied" → the website shows 3.20.
- B: dashboard → Facebook and Instagram → Connect Facebook → Meta login dialog with the permissions → pick the Page → back in chat ask "post today's menu" → approve → the post on the Page → its reach in the dashboard → a comment on it → Claudia's draft reply in chat → approve → the reply under the comment.
- C: same as B with Connect Instagram.

Reviewer notes: give the test venue's owner link and code, say that every action needs the owner's approval in chat, and that we never message anyone who did not write first.

## 5. WhatsApp

Claudia uses its **own** WhatsApp Business Account to talk to owners, so `whatsapp_business_messaging` and `whatsapp_business_management` need **no App Review** ([Meta: WhatsApp app review](https://developers.facebook.com/documentation/business-messaging/whatsapp/solution-providers/app-review)). What is needed:

1. A real number not registered on WhatsApp (a new SIM or a virtual number that receives SMS or calls). WhatsApp → API Setup → Add phone number.
2. Display name "Claudia". Meta approves it against the website, which shows the name.
3. Business Verification (step 1) lifts the new-account limits.
4. A permanent system-user token (CHANNELS.md step 3), then update `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_NUMBER`, `WHATSAPP_TOKEN` on production. No code change.

**Templates:** not needed for the current version. The router (`src/channels/router.ts`) sends proactive messages on Meta channels only within 23 hours of the owner's last message and skips them otherwise. Messages Claudia should start later (a morning brief, an order ping) would need approved Utility templates and a code change; that is a separate piece of work.
