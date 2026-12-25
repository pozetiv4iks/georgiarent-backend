import { serveStatic } from "@hono/node-server/serve-static";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { HTTPException } from "hono/http-exception";
import { secureHeaders } from "hono/secure-headers";
import { z } from "zod";
import { INTENTS, PLATFORMS, TARGET_KINDS, type Me, type Platform, type TargetKind } from "../shared/types.ts";
import type { Update } from "grammy/types";
import { hasAccess, isOwner, newToken, safeEqual, verifyInitData, type User } from "./auth.ts";
import { background } from "./background.ts";
import { ensureWebhook, handleUpdate, webhookSecret } from "./bot.ts";
import { config } from "./config.ts";
import * as db from "./db.ts";
import { ingest } from "./ingest.ts";
import { downloadPhoto, isPhotoName, PHOTOS_PER_LISTING, photoUrl, removePhotos, savePhoto } from "./media.ts";
import { publishNow } from "./publish.ts";
import { accountReady, accountWork, syncGroups } from "./telegram.ts";
import { tick } from "./tick.ts";

type Env = { Variables: { user: User } };
const COOKIE = "realt_session";
const TTL = 30 * 86400_000;

async function body<T>(c: Context, schema: z.ZodType<T>): Promise<T> {
  const r = schema.safeParse(await c.req.json().catch(() => null));
  if (!r.success) throw new HTTPException(400, { message: r.error.issues[0]?.message ?? "Неверные данные" });
  return r.data;
}
const idOf = (c: Context) => {
  const id = Number(c.req.param("id"));
  if (!Number.isSafeInteger(id)) throw new HTTPException(404, { message: "Не найдено" });
  return id;
};
const num = (s: string | undefined) => (s && Number.isFinite(Number(s)) ? Number(s) : undefined);
const webUrl = z.url({ protocol: /^https?$/, error: "Ссылка должна начинаться с http:// или https://" });
const photoNames = z.array(z.string().refine(isPhotoName, "Неверное фото")).max(10, "Не больше 10 фото");

export const app = new Hono<Env>();
app.onError((e, c) => {
  if (e instanceof HTTPException) return c.json({ error: e.message }, e.status);
  console.error(e);
  return c.json({ error: /DATABASE_URL/.test(e.message) ? e.message : "Ошибка сервера" }, 500);
});
app.use(secureHeaders({ referrerPolicy: "no-referrer", crossOriginResourcePolicy: "cross-origin" }));
if (config.live) app.use(async (_, next) => { background("Вебхук", () => ensureWebhook()); await next(); });

// ── Без входа ────────────────────────────────────────────────
app.get("/", (c) => c.json({ ok: true, service: "georgiarent-backend" }));
const localMedia = config.cloud ? null : serveStatic({ root: config.mediaDir, rewriteRequestPath: (p) => p.replace("/media", "") });
app.get("/media/:name", async (c, next) => {
  const name = c.req.param("name");
  if (!isPhotoName(name)) return c.notFound();
  c.header("Cache-Control", "public, max-age=31536000, s-maxage=31536000, immutable");
  if (localMedia) return localMedia(c, next);
  const url = await photoUrl(name);
  return url === name ? c.notFound() : c.redirect(url, 302);
});
const bearer = (c: Context, secret: string) => !!secret && safeEqual(c.req.header("Authorization") ?? "", `Bearer ${secret}`);
app.on(["GET", "POST"], "/api/cron/tick", async (c) => {
  if (!bearer(c, config.cronSecret)) throw new HTTPException(401, { message: "Неверный CRON_SECRET" });
  if (config.cloud && !config.live) return c.json({ skipped: "Не боевой деплой" });
  return c.json({ errors: await tick() });
});
app.post("/api/telegram", async (c) => {
  if (!config.botToken || !safeEqual(c.req.header("X-Telegram-Bot-Api-Secret-Token") ?? "", webhookSecret())) throw new HTTPException(401, { message: "Неверная подпись" });
  const update = await c.req.json<Update>();
  background("Бот", () => handleUpdate(update));
  return c.json({ ok: true });
});
app.post("/api/viber/webhook", (c) => c.json({ status: 0 }));

app.post("/api/ingest", bodyLimit({ maxSize: 256 * 1024 }), async (c) => {
  if (!bearer(c, config.ingestToken)) throw new HTTPException(401, { message: "Неверный токен" });
  const m = await body(c, z.object({
    platform: z.enum(PLATFORMS), source: z.string().min(1).max(200), text: z.string().min(1).max(20_000),
    url: webUrl.nullish(), author: z.string().max(200).nullish(), authorUrl: webUrl.nullish(), photos: z.array(webUrl).max(10).default([]),
  }));
  const r = await ingest(m, async () => (await Promise.all(m.photos.slice(0, PHOTOS_PER_LISTING).map(downloadPhoto))).filter((x) => x !== null));
  return c.json({ status: r.status, id: r.status === "ignored" ? null : r.listing.id });
});

app.post("/api/login", async (c) => {
  const { token } = await body(c, z.object({ token: z.string().max(100) }));
  const user = await db.useLogin(token);
  if (!user || !(await hasAccess(user))) throw new HTTPException(401, { message: "Ссылка уже использована или истекла. Отправьте боту /login ещё раз." });
  const session = newToken();
  await db.saveToken("sessions", session, user.id, user.name, TTL);
  setCookie(c, COOKIE, session, { httpOnly: true, sameSite: "Lax", secure: config.publicUrl.startsWith("https://"), path: "/", maxAge: TTL / 1000 });
  return c.json({ ok: true });
});

// ── Только управляющие ───────────────────────────────────────
async function currentUser(c: Context): Promise<User | null> {
  if (config.demo) return { id: 0, name: "Арина" };
  const auth = c.req.header("Authorization");
  let user: User | null = null;
  if (auth?.startsWith("tma ")) user = verifyInitData(auth.slice(4));
  else {
    const token = getCookie(c, COOKIE);
    if (token) user = await db.getSession(token);
  }
  // Проверяем список при каждом запросе: убранный из списка теряет доступ сразу.
  return user && (await hasAccess(user)) ? user : null;
}
const api = new Hono<Env>();
api.use(async (c, next) => {
  const user = await currentUser(c);
  if (!user) throw new HTTPException(401, { message: "Нужен вход" });
  c.set("user", user);
  await next();
});

api.get("/me", async (c) => {
  const [settings, stats, cities] = await Promise.all([db.getSettings(), db.stats(), db.cities()]);
  return c.json({
    name: c.get("user").name, owner: config.demo || isOwner(c.get("user").id), demo: config.demo, settings, stats, cities,
    connections: {
      bot: !!config.botToken, telegramAccount: accountReady(), viber: !!config.viberToken, facebook: !!(config.fbPageId && config.fbPageToken),
      instagram: !!(config.igUserId && config.igToken), ai: !!config.aiKey, ingest: !!config.ingestToken, publicUrl: config.publicUrl.startsWith("https://"),
    },
  } satisfies Me);
});
api.post("/logout", async (c) => {
  const token = getCookie(c, COOKIE);
  if (token) await db.dropSession(token);
  deleteCookie(c, COOKIE, { path: "/" });
  return c.json({ ok: true });
});
api.put("/settings", async (c) => {
  await db.saveSettings(await body(c, z.object({
    notify: z.boolean(), notifyIntents: z.array(z.enum(INTENTS)), notifyCity: z.string().max(60),
    notifyMaxUsd: z.number().positive().nullable(), gelRate: z.number().positive("Курс должен быть больше нуля"), eurRate: z.number().positive("Курс должен быть больше нуля"),
  })));
  return c.json({ ok: true });
});

api.get("/listings", async (c) => {
  const q = c.req.query();
  return c.json(await db.findListings({
    intent: q.intent, platform: q.platform, city: q.city, q: q.q, status: q.status, fav: q.fav === "1", photos: q.photos === "1",
    minUsd: num(q.min), maxUsd: num(q.max), rooms: num(q.rooms), before: num(q.before), limit: num(q.limit),
  }));
});
api.get("/listings/:id", async (c) => {
  const l = await db.getDetail(idOf(c));
  if (!l) throw new HTTPException(404, { message: "Объявление удалено" });
  return c.json(l);
});
api.post("/listings", async (c) => {
  const m = await body(c, z.object({ platform: z.enum(PLATFORMS), source: z.string().max(200), text: z.string().min(12, "Вставьте текст объявления").max(8000), url: webUrl.nullable(), photos: photoNames }));
  const r = await ingest({ ...m, source: m.source || "Добавлено вручную" }, async () => m.photos, { silent: true });
  if (r.status === "ignored") throw new HTTPException(422, { message: "Не удалось понять, что сдают, снимают, продают или покупают. Допишите это в тексте." });
  if (r.status === "repeat") await removePhotos(m.photos);
  return c.json({ status: r.status, id: r.listing.id });
});
api.patch("/listings/:id", async (c) => {
  await db.updateListing(idOf(c), await body(c, z.object({ status: z.enum(["new", "work", "closed"]).optional(), fav: z.boolean().optional() })));
  return c.json({ ok: true });
});
api.delete("/listings/:id", async (c) => { await removePhotos(await db.deleteListing(idOf(c))); return c.json({ ok: true }); });

api.get("/sources", async (c) => c.json(await db.listSources()));
api.post("/sources/sync", async (c) => {
  await syncGroups().catch((e: Error) => { throw new HTTPException(409, { message: e.message }); });
  return c.json(await db.listSources());
});
api.post("/sources", async (c) => {
  const { hashtag } = await body(c, z.object({ hashtag: z.string().trim().transform((s) => s.replace(/^#/, "").toLowerCase()).pipe(z.string().regex(/^[\p{L}\p{N}_]{2,60}$/u, "Хэштег: только буквы, цифры и _")) }));
  await db.upsertSource("instagram", hashtag, `#${hashtag}`, true);
  return c.json(await db.listSources());
});
api.patch("/sources/:id", async (c) => {
  const { enabled } = await body(c, z.object({ enabled: z.boolean() }));
  const platform = await db.setSource(idOf(c), enabled);
  // Сразу подтягиваем историю новой группы; если обход уже идёт, её заберёт следующий
  if (enabled && platform === "telegram") background("История группы", () => accountWork(Date.now() + 200_000, 10_000));
  return c.json({ ok: true });
});
api.delete("/sources/:id", async (c) => { await db.deleteSource(idOf(c)); return c.json({ ok: true }); });

const members = new Hono<Env>();
members.use(async (c, next) => {
  if (!config.demo && !isOwner(c.get("user").id)) throw new HTTPException(403, { message: "Доступом управляет только владелец" });
  await next();
});
members.get("/", async (c) => c.json(await db.listMembers()));
members.post("/", async (c) => {
  const { who } = await body(c, z.object({ who: z.string().trim().max(100) }));
  const s = who.replace(/^(?:https?:\/\/)?t\.me\//i, "").replace(/^@/, "").replace(/\/$/, "");
  const userId = /^[1-9]\d{4,14}$/.test(s) ? Number(s) : null;
  if (!userId && !/^[a-z]\w{3,31}$/i.test(s)) throw new HTTPException(400, { message: "Введите @username или числовой ID" });
  if (userId && isOwner(userId)) throw new HTTPException(409, { message: "Это владелец, у него уже есть доступ" });
  if (!(await db.addMember({ userId, username: userId ? null : s.toLowerCase() }))) throw new HTTPException(409, { message: "Этот человек уже в списке" });
  return c.json(await db.listMembers());
});
members.delete("/:id", async (c) => { await db.removeMember(idOf(c)); return c.json(await db.listMembers()); });
api.route("/members", members);

const KIND_PLATFORM: Partial<Record<TargetKind, Platform>> = {
  telegram_bot: "telegram", telegram_account: "telegram", viber_channel: "viber", facebook_page: "facebook", instagram: "instagram",
};
api.get("/targets", async (c) => c.json(await db.listTargets()));
api.post("/targets", async (c) => {
  const t = await body(c, z.object({ kind: z.enum(TARGET_KINDS), platform: z.enum(PLATFORMS), title: z.string().trim().min(1, "Введите название").max(100), address: z.string().trim().max(300) }));
  let { address } = t;
  if (t.kind.startsWith("telegram")) {
    address = address.replace(/^https?:\/\/t\.me\//, "@").replace(/^(?=[a-z])/i, "@");
    if (!/^(?:@\w{4,32}|-\d{5,20})$/.test(address)) throw new HTTPException(400, { message: "Укажите @группу или числовой ID, например -1001234567890" });
  } else if (t.kind === "manual") {
    if (!webUrl.safeParse(address).success) throw new HTTPException(400, { message: "Вставьте ссылку на группу, она начинается с https://" });
  } else address = "";
  await db.addTarget({ kind: t.kind, title: t.title, address, platform: KIND_PLATFORM[t.kind] ?? t.platform });
  return c.json(await db.listTargets());
});
api.patch("/targets/:id", async (c) => {
  await db.setTarget(idOf(c), (await body(c, z.object({ enabled: z.boolean() }))).enabled);
  return c.json({ ok: true });
});
api.delete("/targets/:id", async (c) => { await db.deleteTarget(idOf(c)); return c.json({ ok: true }); });

api.post("/photos", bodyLimit({ maxSize: 3 * 1024 * 1024, onError: (c) => c.json({ error: "Фото слишком большое" }, 413) }), async (c) => {
  const b = Buffer.from(await c.req.arrayBuffer());
  // Instagram и Viber принимают только JPEG; приложение перекодирует фото перед отправкой.
  const name = b[0] === 0xff && b[1] === 0xd8 ? await savePhoto(b, "own").catch((e: Error) => { throw new HTTPException(507, { message: e.message }); }) : null;
  if (!name) throw new HTTPException(400, { message: "Это не фото JPEG" });
  return c.json({ name });
});
api.get("/posts", async (c) => c.json(await db.listPosts()));
api.post("/posts", async (c) => {
  const p = await body(c, z.object({
    text: z.string().trim().min(1, "Напишите текст объявления").max(4000, "Не больше 4000 символов"), photos: photoNames,
    scheduledAt: z.number().int().nullable(), targetIds: z.array(z.number().int()).min(1, "Выберите, куда публиковать"),
  }));
  const known = new Set((await db.listTargets()).map((t) => t.id));
  if (p.targetIds.some((t) => !known.has(t))) throw new HTTPException(400, { message: "Одна из площадок удалена. Обновите страницу." });
  const id = await db.addPost(p.text, p.photos, p.scheduledAt ?? Date.now(), [...new Set(p.targetIds)]);
  background("Публикация", publishNow);
  return c.json({ id });
});
api.delete("/posts/:id", async (c) => { await removePhotos(await db.deletePost(idOf(c))); return c.json({ ok: true }); });
api.post("/deliveries/:id/retry", async (c) => { await db.retryDelivery(idOf(c)); background("Публикация", publishNow); return c.json({ ok: true }); });
api.post("/deliveries/:id/confirm", async (c) => { await db.confirmManual(idOf(c)); return c.json({ ok: true }); });
api.all("*", (c) => c.json({ error: "Не найдено" }, 404));

app.route("/api", api);
