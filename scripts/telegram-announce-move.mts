// scripts/telegram-announce-move.mts
// npm run telegram:announce-move            (dry run: lists who would get the note, sends nothing)
// npm run telegram:announce-move -- --send  (the OLD bot sends each linked Telegram chat one note with a button to the new bot)
// After the move to the Claudia bot, the new bot cannot write to an owner until they press Start there, so reminders and approvals
// would not reach them. This note asks them to. Needs TELEGRAM_OLD_BOT_TOKEN, TELEGRAM_BOT_USERNAME and the Supabase keys.
import { Api, GrammyError } from "grammy";
import { makeServerDeps } from "../src/server/deps";
import { announceText } from "../src/server/telegram-moved";

const send = process.argv.includes("--send");
const oldToken = process.env.TELEGRAM_OLD_BOT_TOKEN?.trim();
const newUsername = process.env.TELEGRAM_BOT_USERNAME?.trim().replace(/^@/, "");
if (!oldToken || !newUsername) throw new Error("Set TELEGRAM_OLD_BOT_TOKEN and TELEGRAM_BOT_USERNAME (the new bot) in .env.local");
const deps = await makeServerDeps({ defer: (fn) => void fn(), log: (line) => void (line.includes("key=") || console.log(line)) });
if (deps.isMemory) throw new Error("MEMORY store: set the Supabase keys to reach the real owners");
const api = new Api(oldToken);
const oldName = (await api.getMe()).username;
if (oldName.toLowerCase() === newUsername.toLowerCase()) throw new Error("TELEGRAM_OLD_BOT_TOKEN is the new bot's token");

const chats = new Map<string, string[]>(); // telegram chat id -> venue slugs
for (const venue of await deps.store.listVenues()) {
  for (const m of await deps.store.listMembers(venue.id)) {
    const id = /^tg:(-?\d+)$/.exec(m.chat_ref)?.[1];
    if (id && !id.startsWith("-")) chats.set(id, [...(chats.get(id) ?? []), venue.slug]);
  }
}
console.log(`${chats.size} Telegram chat(s) linked to a venue; note from @${oldName} pointing to @${newUsername}${send ? "" : " (dry run, add --send)"}`);
let sent = 0;
for (const [id, slugs] of chats) {
  if (!send) {
    console.log(`  would send to tg:${id} (${slugs.join(", ")})`);
    continue;
  }
  try {
    await api.sendMessage(Number(id), announceText(newUsername), {
      reply_markup: { inline_keyboard: [[{ text: `Open @${newUsername}`, url: `https://t.me/${newUsername}` }]] },
      link_preview_options: { is_disabled: true },
    });
    sent++;
    console.log(`  sent tg:${id} (${slugs.join(", ")})`);
  } catch (e) {
    console.log(`  FAILED tg:${id} (${slugs.join(", ")}): ${e instanceof GrammyError ? e.description : String(e)}`);
  }
  await new Promise((r) => setTimeout(r, 100));
}
if (send) console.log(`sent ${sent} of ${chats.size}`);
