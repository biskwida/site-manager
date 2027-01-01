// src/server/wp-approved.ts
// GET /api/wp/approved: where WordPress sends the owner after its "Allow Claudia?" page (src/destinations/wp-approve.ts).
// Stores the connection, tells the owner in their chat, and shows a short page asking them to go back to the chat.
// The query carries the Application Password: it is never logged and the page never repeats it.
import type { Messenger } from "../bot/messenger";
import { completeWpApprove, openWpConnectTicket, type WpApproveDeps } from "../destinations/wp-approve";
import { keep } from "../domain/format";
import { esc, htmlPage } from "./social-connect";

export interface WpApprovedDeps extends WpApproveDeps {
  messenger: Messenger;
}

const PAGES = {
  ok: (name: string) => ({
    title: "Свързано · Connected",
    html: `<h1>Готово, ${esc(name)} е свързан с Claudia ✅</h1><p>Върнете се в чата с Claudia. Всяка промяна по сайта първо ще ви бъде показана за одобрение.</p><p class="en">Done: ${esc(name)} is connected to Claudia. Go back to your chat with Claudia; every change to the site is shown to you for approval first.</p>`,
  }),
  rejected: {
    title: "Не е свързано · Not connected",
    html: `<h1>Сайтът не е свързан</h1><p>Не одобрихте връзката, затова нищо не е променено. Можете да поискате нов линк от Claudia по всяко време.</p><p class="en">You did not approve the connection, so nothing changed. Ask Claudia for a new link any time.</p>`,
  },
  no_rights: {
    title: "Не е свързано · Not connected",
    html: `<h1>Нужен е администратор</h1><p>Този WordPress потребител няма право да редактира страници. Влезте като администратор и поискайте нов линк от Claudia.</p><p class="en">This WordPress user may not edit pages. Log in as an administrator and ask Claudia for a new link.</p>`,
  },
  failed: {
    title: "Не е свързано · Not connected",
    html: `<h1>Не успях да свържа сайта</h1><p>WordPress не прие връзката (понякога плъгин за сигурност я спира). Пишете на Claudia: тя ще предложи друг начин.</p><p class="en">WordPress did not accept the connection (a security plugin sometimes blocks it). Tell Claudia and she will offer another way.</p>`,
  },
  expired: {
    title: "Линкът е изтекъл · Link expired",
    html: `<h1>Линкът е изтекъл</h1><p>Поискайте нов линк от Claudia в чата.</p><p class="en">This link has expired. Ask Claudia in the chat for a new one.</p>`,
  },
};

/** GET /api/wp/connect?t=: the short link in the chat, sent on to the site's own WordPress approve page. */
export function handleWpConnect(req: Request, d: { secretKey: Buffer | null; baseUrl: string; now: () => Date }): Response {
  if (!d.secretKey) return htmlPage(PAGES.failed.title, PAGES.failed.html, 503);
  const to = openWpConnectTicket(new URL(req.url).searchParams.get("t"), { baseUrl: d.baseUrl, secretKey: d.secretKey, now: d.now() });
  if (!to) return htmlPage(PAGES.expired.title, PAGES.expired.html, 400);
  return new Response(null, { status: 302, headers: { location: to, "cache-control": "no-store", "referrer-policy": "no-referrer" } });
}

export async function handleWpApproved(req: Request, d: WpApprovedDeps): Promise<Response> {
  const q = new URL(req.url).searchParams;
  const r = await completeWpApprove(d, {
    state: q.get("state"),
    siteUrl: q.get("site_url"),
    userLogin: q.get("user_login"),
    password: q.get("password"),
    rejected: q.get("rejected") === "1" || q.get("success") === "false",
  });
  if (r.ok) {
    const member = await d.store.findMember(r.state.c);
    const bg = member?.lang === "bg";
    const line = bg
      ? `✅ Свързах сайта „${keep(r.siteName)}“ (${r.siteUrl}). Вече мога да променям текстовете и снимките му; всяка промяна първо ще ви покажа за одобрение.\n\nОпитайте: „Какво пише на началната ми страница?“`
      : `✅ Connected the site “${keep(r.siteName)}” (${r.siteUrl}). I can now change its texts and photos; every change is shown to you for approval first.\n\nTry it: “What does my home page say?”`;
    await d.messenger.send(r.state.c, line, { proactive: true }).catch((e) => console.error("[wp-approved] chat message failed:", e instanceof Error ? e.message : e));
    const p = PAGES.ok(r.siteName);
    return htmlPage(p.title, p.html);
  }
  if (r.why === "unavailable") return htmlPage(PAGES.failed.title, PAGES.failed.html, 503);
  const p = r.why === "mismatch" ? PAGES.failed : PAGES[r.why];
  return htmlPage(p.title, p.html, r.why === "expired" ? 400 : 200);
}
