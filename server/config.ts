import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

if (existsSync(".env")) process.loadEnvFile(".env");

const env = (k: string) => process.env[k]?.trim() || "";
const url = (s: string) => (s && !/^https?:/.test(s) ? `https://${s}` : s).replace(/\/+$/, "");

const cloud = !!env("VERCEL");
// Демо открыто без входа, поэтому в облаке не включается никогда
const demo = env("DEMO") === "1" && !cloud;
const secret = (k: string) => (demo ? "" : env(k));

const dataDir = resolve(demo ? "data/demo" : "data");
const mediaDir = resolve(dataDir, "media");
if (!cloud) mkdirSync(mediaDir, { recursive: true });
const sessionFile = resolve(dataDir, "telegram.session");

export const config = {
  cloud,
  /** Боевой деплой. Превью-сборки не должны перехватывать вебхук и рассылать посты. */
  live: cloud && env("VERCEL_ENV") === "production",
  demo,
  dataDir,
  mediaDir,
  sessionFile,
  port: Number(env("PORT")) || 3000,
  databaseUrl: demo ? "" : env("DATABASE_URL"),
  /** Адрес фронта: его открывают люди и мини-апп */
  publicUrl: url(env("PUBLIC_URL")),
  /** Адрес самого бэка: сюда приходят вебхуки */
  backendUrl: url(env("BACKEND_URL") || env("VERCEL_PROJECT_PRODUCTION_URL")),
  cronSecret: env("CRON_SECRET"),
  botToken: secret("BOT_TOKEN"),
  adminIds: new Set(env("ADMIN_IDS").split(",").map((s) => Number(s.trim())).filter(Boolean)),
  tgApiId: Number(secret("TG_API_ID")) || 0,
  tgApiHash: secret("TG_API_HASH"),
  tgSession: secret("TG_SESSION") || (!demo && !cloud && existsSync(sessionFile) ? readFileSync(sessionFile, "utf8").trim() : ""),
  aiKey: secret("ANTHROPIC_API_KEY"),
  aiModel: env("AI_MODEL") || "claude-opus-5-6",
  viberToken: secret("VIBER_TOKEN"),
  fbPageId: secret("FB_PAGE_ID"),
  fbPageToken: secret("FB_PAGE_TOKEN"),
  igUserId: secret("IG_USER_ID"),
  igToken: secret("IG_TOKEN"),
  ingestToken: secret("INGEST_TOKEN"),
};
