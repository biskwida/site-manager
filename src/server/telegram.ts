// src/server/telegram.ts
import { BotError, webhookCallback, type Bot } from "grammy";

const handlers = new WeakMap<Bot, (req: Request) => Promise<Response>>();

/** Verifies Telegram's secret header, then hands the update to grammY. The bot's handlers only schedule work, so this returns fast. */
export async function handleTelegramRequest(req: Request, deps: { config: { telegramWebhookSecret: string }; bot: Bot }): Promise<Response> {
  const secret = deps.config.telegramWebhookSecret;
  if (!secret || req.headers.get("x-telegram-bot-api-secret-token") !== secret) return new Response("unauthorized", { status: 401 });
  let handler = handlers.get(deps.bot);
  if (!handler) {
    handler = webhookCallback(deps.bot, "std/http", { timeoutMilliseconds: 25_000, onTimeout: "return" }) as unknown as (req: Request) => Promise<Response>;
    handlers.set(deps.bot, handler);
  }
  try {
    return await handler(req);
  } catch (e) {
    console.error("[telegram] webhook failed:", e instanceof Error ? e.message : e);
    // grammY runs the bot's own error handler (bot.catch in src/bot/bot.ts, which tells the sender that something went wrong) only
    // when it polls. On a webhook a failed handler arrives here, and without this call the sender would get no answer at all.
    if (e instanceof BotError) {
      try {
        await deps.bot.errorHandler(e);
      } catch {
        // the apology could not be sent either: the log line above is all there is
      }
    }
    return new Response("ok", { status: 200 }); // never make Telegram retry
  }
}
