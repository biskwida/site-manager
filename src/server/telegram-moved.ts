// src/server/telegram-moved.ts
// The old Telegram bot (@restaurant_site_manager_bot) after Claudia moved to a new bot with a Claudia @handle. A bot's username can't
// be changed, so the new name meant a new bot and a new token. The old bot keeps its webhook, pointed at /api/telegram-moved, and
// answers every message with one line in Bulgarian and English and a button that opens the new bot. A /start <code> link (a wizard
// QR printed or sent before the switch) is carried over to the new bot, so the code still links the chat there.
// Owners keep their venues: a private chat's id is the person's Telegram user id, the same with every bot, so "tg:<id>" in the
// members table already matches the chat with the new bot once they press Start there.

export interface MovedDeps {
  /** TELEGRAM_WEBHOOK_SECRET: the old bot's webhook is set with the same secret as the new one. */
  secret: string;
  /** TELEGRAM_OLD_BOT_TOKEN: the old bot's token; null turns the route off (404). */
  oldToken: string | null;
  /** TELEGRAM_BOT_USERNAME: the new bot, without @. */
  newUsername: string | null;
  fetch?: typeof fetch;
}

/** The start payloads t.me links may carry: letters, digits, _ and -, up to 64. Anything else is dropped. */
const PAYLOAD = /^[A-Za-z0-9_-]{1,64}$/;

/** The link that opens the new bot, keeping a /start payload when there was one. */
export function movedLink(newUsername: string, text: string | undefined): string {
  const m = /^\/start(?:@\w+)?\s+(\S+)/.exec(text ?? "");
  const payload = m && PAYLOAD.test(m[1]) ? m[1] : null;
  return `https://t.me/${newUsername}${payload ? `?start=${payload}` : ""}`;
}

export function movedText(newUsername: string): string {
  return [
    `Клаудия се премести в нов чат: @${newUsername}`,
    "Натиснете бутона и после Start. Сайтът и всичко останало са си същите.",
    "",
    `Claudia has moved to a new chat: @${newUsername}`,
    "Tap the button, then Start. Your site and everything else stay the same.",
  ].join("\n");
}

/** The note the old bot sends once to every linked owner (scripts/telegram-announce-move.mts). */
export function announceText(newUsername: string): string {
  return [
    `Здравейте! Клаудия вече е тук: @${newUsername}`,
    "Натиснете бутона и после Start, за да продължим там. Сайтът ви и всичко останало са си същите. Този чат скоро ще спре да отговаря.",
    "",
    `Hello! Claudia now lives here: @${newUsername}`,
    "Tap the button, then Start, and we carry on there. Your site and everything else stay the same. This chat will stop answering soon.",
  ].join("\n");
}

interface TgUpdate {
  message?: { chat?: { id?: number; type?: string }; text?: string };
  callback_query?: { id?: string; message?: { chat?: { id?: number; type?: string } } };
}

/** Webhook for the old bot. Always answers 200 to Telegram after the secret check, so nothing is retried. */
export async function handleMovedTelegramRequest(req: Request, deps: MovedDeps): Promise<Response> {
  if (!deps.oldToken || !deps.newUsername) return new Response("not found", { status: 404 });
  if (!deps.secret || req.headers.get("x-telegram-bot-api-secret-token") !== deps.secret) return new Response("unauthorized", { status: 401 });
  const f = deps.fetch ?? fetch;
  let update: TgUpdate;
  try {
    update = (await req.json()) as TgUpdate;
  } catch {
    return new Response("ok", { status: 200 });
  }
  const call = (method: string, body: unknown) =>
    f(`https://api.telegram.org/bot${deps.oldToken}/${method}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  try {
    if (update.callback_query?.id) await call("answerCallbackQuery", { callback_query_id: update.callback_query.id });
    const chat = update.message?.chat ?? update.callback_query?.message?.chat;
    // Only private chats: a group the old bot sat in gets no message.
    if (chat?.id && chat.type === "private") {
      const url = movedLink(deps.newUsername, update.message?.text);
      await call("sendMessage", {
        chat_id: chat.id,
        text: movedText(deps.newUsername),
        reply_markup: { inline_keyboard: [[{ text: `Open @${deps.newUsername}`, url }]] },
        link_preview_options: { is_disabled: true },
      });
      console.log(`[telegram-moved] pointed tg:${chat.id} to @${deps.newUsername}`);
    }
  } catch (e) {
    console.error("[telegram-moved] reply failed:", e instanceof Error ? e.message : e);
  }
  return new Response("ok", { status: 200 });
}
