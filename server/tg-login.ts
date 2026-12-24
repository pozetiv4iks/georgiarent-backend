// Разовый вход в аккаунт Telegram, от имени которого бот читает группы. Код и пароль вводит владелец в терминале.
import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { TelegramClient } from "teleproto";
import { StringSession } from "teleproto/sessions";
import { config } from "./config.ts";

if (!config.tgApiId || !config.tgApiHash) {
  console.error("Сначала заполните TG_API_ID и TG_API_HASH в .env (my.telegram.org → API development tools)");
  process.exit(1);
}
const rl = createInterface({ input: process.stdin, output: process.stdout });
const session = new StringSession("");
const client = new TelegramClient(session, config.tgApiId, config.tgApiHash, { connectionRetries: 5 });
await client.start({
  phoneNumber: () => rl.question("Телефон в формате +995…: "),
  phoneCode: () => rl.question("Код из Telegram: "),
  password: () => rl.question("Пароль двухэтапной проверки (если есть): "),
  onError: (e) => { console.error(e.message); },
});
writeFileSync(config.sessionFile, session.save(), { mode: 0o600 });
console.log(`Готово. Сессия сохранена в ${config.sessionFile}. Не передавайте этот файл никому: он даёт полный доступ к аккаунту.`);
console.log("Для Vercel скопируйте её в переменную TG_SESSION: pbcopy < data/telegram.session");
rl.close();
await client.disconnect();
process.exit(0);
