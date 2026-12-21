// scripts/set-webhook.mts
// npm run telegram:set-webhook -- https://your-deployment.vercel.app   |   npm run telegram:set-webhook -- --delete
// The old bot after the move to the Claudia bot (TELEGRAM_OLD_BOT_TOKEN): npm run telegram:set-webhook -- --old https://your-deployment.vercel.app
// points it at /api/telegram-moved, which answers every message with a button to the new bot (src/server/telegram-moved.ts).
import { Api } from "grammy";

const args = process.argv.slice(2).map((a) => a.trim());
const old = args.includes("--old");
const rest = args.filter((a) => a !== "--old");
const token = (old ? process.env.TELEGRAM_OLD_BOT_TOKEN : process.env.TELEGRAM_BOT_TOKEN)?.trim();
const secret = process.env.TELEGRAM_WEBHOOK_SECRET?.trim();
if (!token || !secret) throw new Error(`Missing ${old ? "TELEGRAM_OLD_BOT_TOKEN" : "TELEGRAM_BOT_TOKEN"} or TELEGRAM_WEBHOOK_SECRET in .env.local`);
const api = new Api(token);
const me = await api.getMe();
console.log(`bot: @${me.username}${old ? " (old bot)" : ""}`);
const arg = rest[0];
if (arg === "--delete") {
  await api.deleteWebhook({ drop_pending_updates: true });
  console.log("webhook deleted; bot:dev (long polling) can run now");
} else {
  const base = (arg || process.env.PUBLIC_BASE_URL || "").replace(/\/+$/, "");
  if (!/^https:\/\//.test(base)) throw new Error("Give the https deployment URL: npm run telegram:set-webhook -- https://<deployment>");
  const path = old ? "/api/telegram-moved" : "/api/telegram";
  // The old bot keeps pending updates: they are people writing to it, and each gets the pointer to the new bot.
  await api.setWebhook(`${base}${path}`, { secret_token: secret, drop_pending_updates: !old, allowed_updates: ["message", "callback_query"] });
  console.log(`webhook set to ${base}${path}`);
}
const info = await api.getWebhookInfo();
console.log(`url=${info.url || "(none)"} pending=${info.pending_update_count}${info.last_error_message ? ` last_error=${info.last_error_message}` : ""}`);
