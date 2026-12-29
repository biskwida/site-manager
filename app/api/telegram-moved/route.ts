// app/api/telegram-moved/route.ts: webhook of the OLD Telegram bot after the move to the Claudia bot. It only points people to the
// new bot (src/server/telegram-moved.ts); it never reads or changes a venue.
import { loadConfig } from "@/src/config";
import { handleMovedTelegramRequest } from "@/src/server/telegram-moved";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const config = loadConfig(process.env, { lenient: true });
  return handleMovedTelegramRequest(req, { secret: config.telegramWebhookSecret, oldToken: config.telegramOldBotToken, newUsername: config.telegramBotUsername });
}
