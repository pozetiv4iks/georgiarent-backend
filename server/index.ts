// Запуск на своём компьютере или сервере. На Vercel точка входа — api/index.ts.
import { serve } from "@hono/node-server";
import { app } from "./app.ts";
import { startPolling, stopPolling } from "./bot.ts";
import { config } from "./config.ts";
import { failInterrupted } from "./db.ts";
import { tick } from "./tick.ts";

if (config.demo) await (await import("./demo.ts")).seedDemo();
else if (!config.adminIds.size) console.warn("ADMIN_IDS пуст: войти не сможет никто. Напишите боту /start, он покажет ваш ID.");

serve({ fetch: app.fetch, port: config.port, hostname: config.demo ? "127.0.0.1" : "0.0.0.0" }, () => console.log(`Бэк: http://localhost:${config.port}${config.demo ? " (демо, данные вымышлены)" : ""}`));

if (!config.databaseUrl) await failInterrupted(0);
startPolling().catch((e) => console.error("Бот не запустился:", e.message));

let running = false;
const run = async () => { if (running) return; running = true; try { await tick(); } finally { running = false; } };
run();
setInterval(run, 120_000);

for (const sig of ["SIGINT", "SIGTERM"] as const) process.once(sig, async () => { await stopPolling()?.catch(() => {}); process.exit(0); });
