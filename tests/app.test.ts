import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";

process.env.DB_MEMORY = "1";
process.env.BOT_TOKEN = "1:test";
process.env.ADMIN_IDS = "42";
process.env.INGEST_TOKEN = "ingest-test";
process.env.CRON_SECRET = "cron-test";
for (const k of ["DATABASE_URL", "VERCEL", "TG_SESSION", "TG_API_ID", "ANTHROPIC_API_KEY", "VIBER_TOKEN", "FB_PAGE_TOKEN", "IG_TOKEN", "PUBLIC_URL", "DEMO"]) process.env[k] = "";
const { app } = await import("../server/app.ts");
const { createLogin } = await import("../server/auth.ts");
const db = await import("../server/db.ts");
const { webhookSecret } = await import("../server/bot.ts");
const { groupAlbums } = await import("../server/telegram.ts");

function initData(id: number, date = Math.floor(Date.now() / 1000), username?: string) {
  const p: Record<string, string> = { auth_date: String(date), user: JSON.stringify({ id, first_name: "Тест", username }) };
  const secret = createHmac("sha256", "WebAppData").update("1:test").digest();
  const hash = createHmac("sha256", secret).update(Object.entries(p).map(([k, v]) => `${k}=${v}`).sort().join("\n")).digest("hex");
  return new URLSearchParams({ ...p, hash }).toString();
}
const call = async (path: string, method = "GET", body?: unknown, auth = `tma ${initData(42)}`) => {
  const res = await app.request(path, { method, headers: { Authorization: auth, "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, json: (await res.json()) as any, headers: res.headers };
};
const send = (text: string, extra = {}) => call("/api/ingest", "POST", { platform: "whatsapp", source: "Группа", text, ...extra }, "Bearer ingest-test");

test("вход: только управляющий с верной и свежей подписью", async () => {
  assert.equal((await call("/api/me")).status, 200);
  assert.equal((await call("/api/me", "GET", undefined, `tma ${initData(7)}`)).status, 401);
  assert.equal((await call("/api/me", "GET", undefined, `tma ${initData(42, 1000)}`)).status, 401);
  assert.equal((await call("/api/me", "GET", undefined, `tma ${initData(42).replace("hash=", "hash=0")}`)).status, 401);
  assert.equal((await call("/api/listings", "GET", undefined, "")).status, 401);
});
test("вход на сайт по одноразовой ссылке", async () => {
  const token = await createLogin({ id: 42, name: "Тест" });
  const ok = await call("/api/login", "POST", { token }, "");
  assert.equal(ok.status, 200);
  const cookie = ok.headers.get("set-cookie")!.split(";")[0]!;
  assert.equal((await app.request("/api/me", { headers: { Cookie: cookie } })).status, 200);
  assert.equal((await call("/api/login", "POST", { token }, "")).status, 401);
});
test("приём, повторы, подбор и фильтры", async () => {
  assert.equal((await call("/api/ingest", "POST", {}, "Bearer nope")).status, 401);
  const a = await send("Сдаю 2-комнатную квартиру в Ваке, Тбилиси, 700$", { url: "https://example.com/1" });
  assert.equal(a.json.status, "added");
  assert.equal((await send("Сдаю 2-комнатную квартиру в Ваке, Тбилиси, 700$!!!", { url: "https://example.com/2" })).json.status, "repeat");
  assert.equal((await send("Продаю диван почти новый, 100$")).json.status, "ignored");
  const b = await send("Сниму 2-комнатную квартиру в Тбилиси до 2000 лари");
  await send("Сниму 2-комнатную квартиру в Тбилиси до 400$");
  const d = (await call(`/api/listings/${a.json.id}`)).json;
  assert.equal(d.repeats, 1);
  assert.equal(d.sightings.length, 2);
  assert.deepEqual(d.matches.map((m: any) => m.id), [b.json.id]);
  assert.equal((await call("/api/listings?max=720")).json.length, 2);
  assert.equal((await call("/api/listings?min=600&intent=rent_out")).json.length, 1);
  assert.equal((await call(`/api/listings?q=${encodeURIComponent("ВАКЕ")}`)).json.length, 1);
  await call(`/api/listings/${a.json.id}`, "PATCH", { fav: true });
  assert.equal((await call("/api/listings?fav=1")).json.length, 1);
});
test("публикация: ручная, с ошибкой, отложенная и прерванная", async () => {
  await call("/api/targets", "POST", { kind: "manual", platform: "facebook", title: "FB", address: "https://example.com/g" });
  const t = (await call("/api/targets", "POST", { kind: "viber_channel", platform: "viber", title: "Viber", address: "" })).json;
  assert.equal((await call("/api/targets", "POST", { kind: "manual", platform: "facebook", title: "x", address: "javascript:alert(1)" })).status, 400);
  await call("/api/posts", "POST", { text: "Сдам", photos: [], scheduledAt: null, targetIds: t.map((x: any) => x.id) });
  await call("/api/posts", "POST", { text: "Потом", photos: [], scheduledAt: Date.now() + 3600_000, targetIds: [t[0].id] });
  let later: any, now: any;
  const settled = async () => {
    for (let i = 0; i < 100; i++) {
      [later, now] = (await call("/api/posts")).json;
      if (now.deliveries.every((d: any) => d.status !== "pending" && d.status !== "sending")) return;
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.fail("публикация не завершилась");
  };
  await settled();
  assert.equal(later.deliveries[0].status, "pending");
  assert.deepEqual(now.deliveries.map((x: any) => x.status), ["manual", "error"]);
  await db.retryDelivery(now.deliveries[1].id);
  // Два экземпляра одновременно: отправку берёт только один
  const claims = await Promise.all([db.claimDelivery(false), db.claimDelivery(false)]);
  assert.equal(claims.filter(Boolean).length, 1);
  await db.failInterrupted();
  assert.equal((await call("/api/posts")).json[1].deliveries[1].status, "sending");
  await db.failInterrupted(-1000);
  [later, now] = (await call("/api/posts")).json;
  assert.equal(now.deliveries[1].status, "error");
});
test("фото: чужие имена файлов не проходят", async () => {
  assert.equal((await app.request("/media/..%2Frealt.db")).status, 404);
  assert.equal((await call("/api/posts", "POST", { text: "x", photos: ["../../.env"], scheduledAt: null, targetIds: [1] })).status, 400);
});
test("одинаковые объявления одновременно сохраняются один раз", async () => {
  const text = "Продаю 3-комнатную квартиру в Батуми, 90 м², 120 000$";
  const r = await Promise.all([1, 2, 3].map((n) => send(text, { url: `https://example.com/same/${n}` })));
  assert.equal(new Set(r.map((x) => x.json.id)).size, 1);
  assert.deepEqual(r.map((x) => x.json.status).sort(), ["added", "repeat", "repeat"]);
});
test("вебхук и расписание закрыты секретами", async () => {
  const hook = (secret: string) => app.request("/api/telegram", { method: "POST", headers: { "X-Telegram-Bot-Api-Secret-Token": secret, "Content-Type": "application/json" }, body: "{}" });
  assert.equal((await hook("")).status, 401);
  assert.equal((await hook(webhookSecret())).status === 401, false);
  assert.equal((await call("/api/cron/tick", "GET", undefined, "")).status, 401);
  assert.deepEqual((await call("/api/cron/tick", "GET", undefined, "Bearer cron-test")).json, { errors: [] });
});
test("блокировка, счётчик и альбомы", async () => {
  let release = () => {};
  const held = db.withLease("t", 60_000, 0, () => new Promise<string>((r) => { release = () => r("готово"); }));
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(await db.withLease("t", 60_000, 0, async () => "второй"), null);
  release();
  assert.equal(await held, "готово");
  assert.equal(await db.withLease("t", 60_000, 0, async () => "второй"), "второй");
  assert.deepEqual([await db.takeQuota("q", 2), await db.takeQuota("q", 2), await db.takeQuota("q", 2)], [true, true, false]);
  const m = (id: number, date: number, g?: string) => ({ id, date, groupedId: g ?? null });
  assert.deepEqual(groupAlbums([m(3, 1, "a"), m(1, 1), m(2, 1, "a"), m(4, 99, "b")], 100_000).map((x) => x.map((y) => y.id)), [[1], [2, 3]]);
});
test("доступ: по имени и ID, только владелец управляет, удаление действует сразу", async () => {
  const as = (id: number, name?: string) => (path: string, method = "GET", body?: unknown) => call(path, method, body, `tma ${initData(id, undefined, name)}`);
  const add = (who: string) => call("/api/members", "POST", { who });
  assert.equal((await as(501, "Nino_R")("/api/me")).status, 401);
  assert.equal((await add("https://t.me/nino_r")).status, 200);
  assert.equal((await add("@NINO_R")).status, 409);
  assert.equal((await add("60001")).status, 200);
  for (const bad of ["ab", "@a b c d", "42x", ""]) assert.equal((await add(bad)).status, 400);
  assert.equal((await as(501, "Nino_R")("/api/me")).json.owner, false);
  // Имя освободилось и досталось другому: доступ остаётся за первым ID
  assert.equal((await as(502, "nino_r")("/api/me")).status, 401);
  assert.equal((await as(501, "new_name")("/api/me")).status, 200);
  assert.equal((await as(60001)("/api/listings")).status, 200);
  assert.equal((await as(501)("/api/members")).status, 403);
  assert.equal((await as(501)("/api/members", "POST", { who: "@friend" })).status, 403);
  const token = await createLogin({ id: 501, name: "Нино" });
  const cookie = (await call("/api/login", "POST", { token }, "")).headers.get("set-cookie")!.split(";")[0]!;
  const site = () => app.request("/api/me", { headers: { Cookie: cookie } });
  assert.equal((await site()).status, 200);
  const list = (await call("/api/members")).json;
  assert.deepEqual(list.map((m: any) => [m.userId, m.username, m.name]), [[501, "nino_r", "Тест"], [60001, null, "Тест"]]);
  assert.equal((await call(`/api/members/${list[0].id}`, "DELETE")).json.length, 1);
  assert.equal((await as(501, "nino_r")("/api/me")).status, 401);
  assert.equal((await site()).status, 401);
});
