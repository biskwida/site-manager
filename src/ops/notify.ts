// src/ops/notify.ts
// Server-only. Short notes to the operator (the people who run Claudia): every new site, every site the moderation refused
// (src/server/moderation.ts) and every "Report this site" from a visitor. Each note carries the link and the command that deletes the
// site, so a bad one is gone in a minute.
//   - Telegram: OPS_TELEGRAM_CHATS (comma separated Telegram chat ids), through the bot. Works without any other setup: the operator
//     writes to the bot once, so it may write back.
//   - Email: OPS_EMAILS, only when RESEND_API_KEY is set.
// Never throws and never blocks the caller for long: a note that cannot be sent is logged and dropped.
import type { Messenger } from "../bot/messenger";
import { sendEmail, type EmailConfig } from "../server/email";

export interface OpsNote {
  /** One line: "New site: Café Mila". */
  subject: string;
  /** The rest, line by line: link, how it was built, the delete command. */
  lines: string[];
}

export type NotifyOps = (note: OpsNote) => Promise<void>;

export interface NotifyDeps {
  messenger: Messenger;
  /** Telegram chat ids (digits, a group's id may start with "-"). */
  telegramChats: string[];
  emails: string[];
  email: EmailConfig;
  fetch?: typeof fetch;
  log?: (line: string) => void;
}

/** The command that deletes a site with everything in it (scripts/site-delete.mts asks for the address once more before it does). */
export function deleteCommand(slug: string): string {
  return `npm run site:delete -- --slug ${slug}`;
}

/** Turns OPS_TELEGRAM_CHATS into chat ids; anything that is not a Telegram id is dropped. */
export function parseOpsChats(raw: string | null | undefined): string[] {
  return (raw ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => /^-?\d{3,20}$/.test(s));
}

const esc = (x: string) => x.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function makeNotifyOps(d: NotifyDeps): NotifyOps {
  const log = d.log ?? console.error;
  return async (note) => {
    const text = [note.subject, "", ...note.lines].join("\n");
    const sends: Promise<unknown>[] = d.telegramChats.map(async (id) => {
      // verbatim: the note is in English and must not be translated for the operator's chat.
      const ref = await d.messenger.send(`tg:${id}`, text, { verbatim: true }).catch(() => null);
      if (!ref) log(`[ops] Telegram note to ${id} was not sent: ${note.subject}`);
    });
    if (d.email.apiKey)
      for (const to of d.emails)
        sends.push(
          sendEmail({ to, subject: `Claudia: ${note.subject}`, text, html: `<p><b>${esc(note.subject)}</b></p><pre>${esc(note.lines.join("\n"))}</pre>` }, d.email, d.fetch).then(
            (r) => r.status !== "sent" && log(`[ops] email note: ${r.status}`),
            () => log("[ops] email note failed"),
          ),
        );
    if (sends.length === 0) log(`[ops] nobody to tell (set OPS_TELEGRAM_CHATS): ${note.subject}`);
    await Promise.all(sends);
  };
}
