import { ensureWebhook } from "./bot.ts";
import { config } from "./config.ts";
import { cleanup, failInterrupted } from "./db.ts";
import { collectInstagram } from "./graph.ts";
import { deliverDue } from "./publish.ts";
import { accountWork } from "./telegram.ts";

/** Регулярный обход. На Vercel его раз в 15 минут вызывает расписание, на компьютере — таймер. */
export async function tick() {
  // Функция Vercel живёт не больше 300 секунд, оставляем запас
  const deadline = Date.now() + 230_000;
  const jobs: [string, Promise<unknown>][] = [
    ["Уборка", Promise.all([cleanup(), failInterrupted()])],
    ["Вебхук", config.live ? ensureWebhook(true) : Promise.resolve()],
    ["Публикация", deliverDue(deadline)],
    ["Telegram", accountWork(deadline)],
    ["Instagram", collectInstagram(deadline)],
  ];
  const results = await Promise.allSettled(jobs.map(([, p]) => p));
  const errors = results.flatMap((r, i) => (r.status === "rejected" ? [`${jobs[i]![0]}: ${(r.reason as Error).message}`] : []));
  for (const e of errors) console.error(e);
  return errors;
}
