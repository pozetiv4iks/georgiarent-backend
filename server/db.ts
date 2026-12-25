import { createHash, randomUUID } from "node:crypto";
import type {
  Currency, Delivery, Intent, Listing, ListingDetail, ListingStatus, Member, Parsed, Platform, Post, Settings, Sighting, Source, Target, TargetKind,
} from "../shared/types.ts";
import { INTENTS } from "../shared/types.ts";
import { sleep } from "./background.ts";
import { query, tx, type Query, type Row } from "./sql.ts";

const one = async (sql: string, params?: unknown[]): Promise<Row | undefined> => (await query(sql, params))[0];
export const sha = (s: string) => createHash("sha256").update(s).digest("hex");

// ── Служебные значения ───────────────────────────────────────
export const getKv = async <T>(key: string): Promise<T | null> => ((await one("SELECT value FROM kv WHERE key = $1", [key]))?.value as T) ?? null;
export const setKv = (key: string, value: unknown) =>
  query("INSERT INTO kv VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = excluded.value", [key, JSON.stringify(value)]);
/** Увеличивает счётчик, если он ещё ниже предела. */
export const takeQuota = async (key: string, limit: number) => (await query(
  "INSERT INTO kv VALUES ($1, '1'::jsonb) ON CONFLICT (key) DO UPDATE SET value = to_jsonb((kv.value #>> '{}')::int + 1) WHERE (kv.value #>> '{}')::int < $2::int RETURNING key", [key, limit])).length > 0;

/** Выполняет работу, только если её не делает другой экземпляр. null — занято. */
export async function withLease<T>(name: string, ttl: number, wait: number, fn: () => Promise<T>): Promise<T | null> {
  const owner = randomUUID();
  const giveUp = Date.now() + wait;
  for (;;) {
    const now = Date.now();
    const got = await query("INSERT INTO leases VALUES ($1,$2,$3) ON CONFLICT (name) DO UPDATE SET owner = excluded.owner, until = excluded.until WHERE leases.until < $4 RETURNING name", [name, owner, now + ttl, now]);
    if (got.length) break;
    if (now >= giveUp) return null;
    await sleep(1500);
  }
  try { return await fn(); } finally { await query("DELETE FROM leases WHERE name = $1 AND owner = $2", [name, owner]); }
}

// ── Настройки ────────────────────────────────────────────────
const DEFAULTS: Settings = { notify: true, notifyIntents: [...INTENTS], notifyCity: "", notifyMaxUsd: null, gelRate: 2.7, eurRate: 1.1 };
export const getSettings = async (): Promise<Settings> => ({ ...DEFAULTS, ...(await getKv<Partial<Settings>>("app")) });
export const saveSettings = (s: Settings) => setKv("app", s);
export function toUsd(price: number, currency: Currency | null, s: Settings) {
  return currency === "GEL" ? price / s.gelRate : currency === "EUR" ? price * s.eurRate : price;
}

// ── Объявления ───────────────────────────────────────────────
const toListing = (r: Row): Listing => ({
  id: r.id, platform: r.platform, source: r.source, author: r.author, authorUrl: r.author_url, url: r.url, text: r.text,
  photos: r.photos, status: r.status, fav: r.fav, postedAt: r.posted_at, repeats: r.repeats ?? 0,
  intent: r.intent, property: r.property, city: r.city, district: r.district, rooms: r.rooms, area: r.area, floor: r.floor,
  price: r.price, currency: r.currency, contact: r.contact,
});
const SELECT = "SELECT l.*, (SELECT count(*)::int - 1 FROM sightings s WHERE s.listing_id = l.id) AS repeats FROM listings l";

export interface Incoming {
  platform: Platform; source: string; author?: string | null; authorUrl?: string | null; url?: string | null; text: string; postedAt?: number;
}
export const textHash = (text: string) => sha(text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ""));
const REPEAT_WINDOW = 14 * 86400_000;

/** Уже встречалось? Тогда отмечает новое место публикации и возвращает id. */
export async function noteRepeat(m: Incoming, q: Query = query): Promise<number | null> {
  if (m.url) {
    const [seen] = await q("SELECT listing_id FROM sightings WHERE url = $1 LIMIT 1", [m.url]);
    if (seen) return seen.listing_id;
  }
  const at = m.postedAt ?? Date.now();
  const [dup] = await q("SELECT id FROM listings WHERE hash = $1 AND posted_at > $2 ORDER BY id DESC LIMIT 1", [textHash(m.text), at - REPEAT_WINDOW]);
  if (!dup) return null;
  await q("INSERT INTO sightings (listing_id, platform, source, url, at) VALUES ($1,$2,$3,$4,$5)", [dup.id, m.platform, m.source, m.url ?? null, at]);
  return dup.id;
}

/** Сохраняет объявление. Если такое же успел записать параллельный запрос, отмечает повтор. */
export function addListing(m: Incoming, p: Parsed, photos: string[]): Promise<{ id: number; repeat: boolean }> {
  const at = m.postedAt ?? Date.now();
  const hash = textHash(m.text);
  const search = [m.text, m.source, m.author, p.city, p.district].filter(Boolean).join(" ").toLowerCase();
  return tx(async (q) => {
    await q("SELECT pg_advisory_xact_lock(hashtext($1))", [hash]);
    const dup = await noteRepeat(m, q);
    if (dup) return { id: dup, repeat: true };
    const [row] = await q(
      `INSERT INTO listings (platform, source, author, author_url, url, text, hash, search, intent, property, city, district, rooms, area, floor, price, currency, contact, photos, posted_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19::jsonb,$20) RETURNING id`,
      [m.platform, m.source, m.author ?? null, m.authorUrl ?? null, m.url ?? null, m.text, hash, search,
        p.intent, p.property, p.city, p.district, p.rooms, p.area, p.floor, p.price, p.currency, p.contact, JSON.stringify(photos), at]);
    await q("INSERT INTO sightings (listing_id, platform, source, url, at) VALUES ($1,$2,$3,$4,$5)", [row!.id, m.platform, m.source, m.url ?? null, at]);
    return { id: row!.id as number, repeat: false };
  });
}
export async function getListing(id: number): Promise<Listing | null> {
  const r = await one(`${SELECT} WHERE l.id = $1`, [id]);
  return r ? toListing(r) : null;
}

export interface ListingQuery {
  intent?: string; platform?: string; city?: string; q?: string; status?: string; fav?: boolean;
  minUsd?: number; maxUsd?: number; rooms?: number; photos?: boolean; before?: number; limit?: number;
}
export async function findListings(f: ListingQuery): Promise<Listing[]> {
  const where: string[] = [], params: unknown[] = [];
  const bind = (v: unknown) => `$${params.push(v)}`;
  for (const col of ["intent", "platform", "city", "status"] as const) if (f[col]) where.push(`l.${col} = ${bind(f[col])}`);
  if (f.fav) where.push("l.fav");
  if (f.photos) where.push("l.photos <> '[]'::jsonb");
  if (f.rooms !== undefined) where.push(`l.rooms ${f.rooms >= 4 ? ">=" : "="} ${bind(f.rooms)}`);
  if (f.q) where.push(`position(${bind(f.q.toLowerCase())}::text in l.search) > 0`);
  if (f.before) where.push(`l.id < ${bind(f.before)}`);
  if (f.minUsd !== undefined || f.maxUsd !== undefined) {
    const s = await getSettings();
    const usd = `(CASE l.currency WHEN 'GEL' THEN l.price / ${bind(s.gelRate)}::float8 WHEN 'EUR' THEN l.price * ${bind(s.eurRate)}::float8 ELSE l.price END)`;
    if (f.minUsd !== undefined) where.push(`${usd} >= ${bind(f.minUsd)}::float8`);
    if (f.maxUsd !== undefined) where.push(`${usd} <= ${bind(f.maxUsd)}::float8`);
  }
  const limit = bind(Math.min(Math.max(f.limit ?? 30, 1), 60));
  return (await query(`${SELECT} ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY l.id DESC LIMIT ${limit}::int`, params)).map(toListing);
}

const OPPOSITE: Record<Intent, Intent> = { rent_out: "rent_want", rent_want: "rent_out", sell: "buy", buy: "sell" };

/** Кому это подходит: встречные объявления с тем же городом, типом, комнатами и ценой в пределах бюджета +10%. */
export async function findMatches(l: Listing, limit = 6): Promise<Listing[]> {
  if (!l.city) return [];
  const s = await getSettings();
  const wants = l.intent === "rent_want" || l.intent === "buy";
  const usd = l.price === null ? null : toUsd(l.price, l.currency, s);
  const rows = await query(`${SELECT} WHERE l.intent = $1 AND l.city = $2 AND l.property = $3 AND l.status <> 'closed' ORDER BY l.id DESC LIMIT 300`, [OPPOSITE[l.intent], l.city, l.property]);
  return rows.map(toListing).filter((o) => {
    if (l.rooms !== null && o.rooms !== null && l.rooms !== o.rooms) return false;
    if (l.district && o.district && l.district !== o.district) return false;
    if (usd === null || o.price === null) return true;
    const other = toUsd(o.price, o.currency, s);
    const [budget, price] = wants ? [usd, other] : [other, usd];
    return price <= budget * 1.1;
  }).slice(0, limit);
}
export async function getDetail(id: number): Promise<ListingDetail | null> {
  const l = await getListing(id);
  if (!l) return null;
  const [sightings, matches] = await Promise.all([query("SELECT platform, source, url, at FROM sightings WHERE listing_id = $1 ORDER BY at, id", [id]), findMatches(l)]);
  return { ...l, sightings: sightings as Sighting[], matches };
}
export const updateListing = (id: number, p: { status?: ListingStatus; fav?: boolean }) =>
  query("UPDATE listings SET status = coalesce($2, status), fav = coalesce($3, fav) WHERE id = $1", [id, p.status ?? null, p.fav ?? null]);
export async function setPlatform(id: number, platform: Platform) {
  await query("UPDATE listings SET platform = $2 WHERE id = $1", [id, platform]);
  await query("UPDATE sightings SET platform = $2 WHERE id = (SELECT min(id) FROM sightings WHERE listing_id = $1)", [id, platform]);
}
export const deleteListing = async (id: number): Promise<string[]> => (await one("DELETE FROM listings WHERE id = $1 RETURNING photos", [id]))?.photos ?? [];

const TBILISI = 4 * 3600_000; // UTC+4, перевода часов нет
export async function stats() {
  const midnight = Math.floor((Date.now() + TBILISI) / 86400_000) * 86400_000 - TBILISI;
  const [groups, totals] = await Promise.all([
    query("SELECT intent, count(*)::int n FROM listings WHERE status <> 'closed' GROUP BY intent"),
    one("SELECT (SELECT count(*)::int FROM listings WHERE posted_at >= $1) today, (SELECT count(*)::int FROM listings) total, (SELECT count(*)::int FROM sources WHERE enabled) sources", [midnight]),
  ]);
  const byIntent = Object.fromEntries(INTENTS.map((i) => [i, 0])) as Record<Intent, number>;
  for (const r of groups) byIntent[r.intent as Intent] = r.n;
  return { today: totals!.today as number, total: totals!.total as number, sources: totals!.sources as number, byIntent };
}
export const cities = async () => (await query("SELECT city FROM listings WHERE city IS NOT NULL GROUP BY city ORDER BY count(*) DESC, city")).map((r) => r.city as string);

// ── Источники ────────────────────────────────────────────────
export interface SourceRow extends Source { lastMsg: number | null }
const toSource = (r: Row): SourceRow => ({
  id: r.id, platform: r.platform, extId: r.ext_id, title: r.title, enabled: r.enabled, lastAt: r.last_at, count: r.count ?? 0, lastMsg: r.last_msg,
});
export const listSources = async () => (await query(`SELECT s.*, (SELECT count(*)::int FROM sightings g WHERE g.platform = s.platform AND g.source = s.title) AS count
  FROM sources s ORDER BY s.enabled DESC, lower(s.title)`)).map(toSource);
export const enabledSources = async (platform: Platform) => (await query("SELECT * FROM sources WHERE platform = $1 AND enabled ORDER BY last_at NULLS FIRST", [platform])).map(toSource);
export async function enabledSource(platform: Platform, extId: string) {
  const r = await one("SELECT * FROM sources WHERE platform = $1 AND ext_id = $2 AND enabled", [platform, extId]);
  return r ? toSource(r) : null;
}
export const upsertSource = (platform: Platform, extId: string, title: string, enabled = false) =>
  query(`INSERT INTO sources (platform, ext_id, title, enabled) VALUES ($1,$2,$3,$4)
    ON CONFLICT (platform, ext_id) DO UPDATE SET title = excluded.title, enabled = sources.enabled OR excluded.enabled`, [platform, extId, title, enabled]);
export const upsertTelegramGroups = (groups: { id: string; title: string }[]) =>
  query(`INSERT INTO sources (platform, ext_id, title) SELECT 'telegram', g.id, g.title FROM unnest($1::text[], $2::text[]) AS g(id, title)
    ON CONFLICT (platform, ext_id) DO UPDATE SET title = excluded.title`, [groups.map((g) => g.id), groups.map((g) => g.title)]);
export const touchSource = (id: number, lastMsg: number | null = null) => query("UPDATE sources SET last_at = $2, last_msg = greatest(last_msg, $3::int) WHERE id = $1", [id, Date.now(), lastMsg]);
export const setSource = async (id: number, enabled: boolean): Promise<Platform | null> =>
  (await one("UPDATE sources SET enabled = $2 WHERE id = $1 RETURNING platform", [id, enabled]))?.platform ?? null;
export const deleteSource = (id: number) => query("DELETE FROM sources WHERE id = $1", [id]);

// ── Куда публикуем ───────────────────────────────────────────
const toTarget = (r: Row): Target => ({ id: r.id, kind: r.kind, platform: r.platform, address: r.address, title: r.title, enabled: r.enabled });
export const listTargets = async () => (await query("SELECT * FROM targets ORDER BY id")).map(toTarget);
export const addTarget = (t: { kind: TargetKind; platform: Platform; address: string; title: string }) =>
  query("INSERT INTO targets (kind, platform, address, title) VALUES ($1,$2,$3,$4)", [t.kind, t.platform, t.address, t.title]);
export const setTarget = (id: number, enabled: boolean) => query("UPDATE targets SET enabled = $2 WHERE id = $1", [id, enabled]);
export const deleteTarget = (id: number) => query("DELETE FROM targets WHERE id = $1", [id]);

// ── Публикации ───────────────────────────────────────────────
const DELIVERY = "SELECT d.*, t.title, t.platform, t.kind, t.address FROM deliveries d JOIN targets t ON t.id = d.target_id";
const toDelivery = (r: Row): Delivery => ({
  id: r.id, targetId: r.target_id, title: r.title, platform: r.platform, kind: r.kind, address: r.address, status: r.status, error: r.error, url: r.url,
});
export async function listPosts(): Promise<Post[]> {
  const posts = await query("SELECT * FROM posts ORDER BY id DESC LIMIT 100");
  const deliveries = await query(`${DELIVERY} WHERE d.post_id = ANY($1::int[]) ORDER BY d.id`, [posts.map((p) => p.id)]);
  return posts.map((r) => ({ id: r.id, text: r.text, photos: r.photos, scheduledAt: r.scheduled_at, createdAt: r.created_at, deliveries: deliveries.filter((d) => d.post_id === r.id).map(toDelivery) }));
}
export const addPost = (text: string, photos: string[], scheduledAt: number, targetIds: number[]): Promise<number> => tx(async (q) => {
  const [r] = await q("INSERT INTO posts (text, photos, scheduled_at, created_at) VALUES ($1,$2::jsonb,$3,$4) RETURNING id", [text, JSON.stringify(photos), scheduledAt, Date.now()]);
  await q("INSERT INTO deliveries (post_id, target_id) SELECT $1::int, unnest($2::int[])", [r!.id, targetIds]);
  return r!.id as number;
});
export const deletePost = async (id: number): Promise<string[]> => (await one("DELETE FROM posts WHERE id = $1 RETURNING photos", [id]))?.photos ?? [];

/** Забирает следующую отправку, срок которой наступил. Два экземпляра одну и ту же не возьмут. */
export async function claimDelivery(account: boolean): Promise<(Delivery & { text: string; photos: string[] }) | null> {
  const now = Date.now();
  const r = await one(`UPDATE deliveries d SET status = 'sending', claimed_at = $1 FROM posts p, targets t
    WHERE p.id = d.post_id AND t.id = d.target_id AND d.id = (
      SELECT d2.id FROM deliveries d2 JOIN posts p2 ON p2.id = d2.post_id JOIN targets t2 ON t2.id = d2.target_id
      WHERE d2.status = 'pending' AND p2.scheduled_at <= $1 AND (t2.kind = 'telegram_account') = $2
      ORDER BY p2.scheduled_at, d2.id LIMIT 1 FOR UPDATE OF d2 SKIP LOCKED)
    RETURNING d.*, t.title, t.platform, t.kind, t.address, p.text, p.photos`, [now, account]);
  return r ? { ...toDelivery(r), text: r.text, photos: r.photos } : null;
}
export const hasDueAccountPosts = async () => !!(await one(`SELECT 1 FROM deliveries d JOIN posts p ON p.id = d.post_id JOIN targets t ON t.id = d.target_id
  WHERE d.status = 'pending' AND t.kind = 'telegram_account' AND p.scheduled_at <= $1 LIMIT 1`, [Date.now()]));
export const finishDelivery = (id: number, status: "done" | "error" | "manual", extra: { error?: string; url?: string | null } = {}) =>
  query("UPDATE deliveries SET status = $2, error = $3, url = $4 WHERE id = $1", [id, status, extra.error ?? null, extra.url ?? null]);
export const retryDelivery = (id: number) => query("UPDATE deliveries SET status = 'pending', error = NULL WHERE id = $1 AND status = 'error'", [id]);
export const confirmManual = (id: number) => query("UPDATE deliveries SET status = 'done' WHERE id = $1 AND status = 'manual'", [id]);
/** Если отправка оборвалась, неизвестно, ушёл ли пост: повторять сам нельзя, иначе будет дубль. */
export const failInterrupted = (olderThan = 10 * 60_000) =>
  query("UPDATE deliveries SET status = 'error', error = 'Отправка прервалась. Проверьте, вышел ли пост, прежде чем повторять.' WHERE status = 'sending' AND claimed_at < $1", [Date.now() - olderThan]);

// ── Альбомы, которые Telegram присылает отдельными сообщениями ──
export const stashAlbumItem = (album: string, body: unknown) => query("INSERT INTO album_items (album, body, at) VALUES ($1,$2::jsonb,$3)", [album, JSON.stringify(body), Date.now()]);
export const takeAlbum = async <T>(album: string) => (await query("DELETE FROM album_items WHERE album = $1 RETURNING body", [album])).map((r) => r.body as T);

// ── Люди с доступом ──────────────────────────────────────────
const toMember = (r: Row): Member => ({ id: r.id, userId: r.user_id, username: r.username, name: r.name });
export const listMembers = async () => (await query("SELECT * FROM members ORDER BY id")).map(toMember);
/** false — такой уже есть */
export const addMember = async (m: { userId: number | null; username: string | null }) =>
  (await query("INSERT INTO members (user_id, username, added_at) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING id", [m.userId, m.username, Date.now()])).length > 0;
export async function removeMember(id: number) {
  const r = await one("DELETE FROM members WHERE id = $1 RETURNING user_id", [id]);
  if (r?.user_id) for (const t of ["sessions", "logins"]) await query(`DELETE FROM ${t} WHERE user_id = $1`, [r.user_id]);
}
/** Telegram не сообщает ID по имени, поэтому добавленный по @имени закрепляется за своим ID при первом входе. Дальше имя роли не играет. */
export async function knownMember(u: { id: number; name: string; username?: string }): Promise<boolean> {
  const seen = () => one("SELECT name FROM members WHERE user_id = $1", [u.id]);
  let r = await seen();
  if (!r && u.username) {
    await query("UPDATE members SET user_id = $1, name = $3 WHERE user_id IS NULL AND username = $2", [u.id, u.username.toLowerCase(), u.name]);
    r = await seen();
  }
  if (r && !r.name) await query("UPDATE members SET name = $2 WHERE user_id = $1", [u.id, u.name]);
  return !!r;
}

// ── Вход ─────────────────────────────────────────────────────
type TokenTable = "sessions" | "logins";
export const saveToken = (table: TokenTable, token: string, userId: number, name: string, ttl: number) =>
  query(`INSERT INTO ${table} VALUES ($1,$2,$3,$4)`, [sha(token), userId, name, Date.now() + ttl]);
const toUser = (r: Row | undefined) => (r ? { id: r.user_id as number, name: r.name as string } : null);
export const getSession = async (token: string) => toUser(await one("SELECT * FROM sessions WHERE hash = $1 AND expires > $2", [sha(token), Date.now()]));
export const dropSession = (token: string) => query("DELETE FROM sessions WHERE hash = $1", [sha(token)]);
/** Одноразово: удаление и проверка в одном запросе. */
export const useLogin = async (token: string) => toUser((await query("DELETE FROM logins WHERE hash = $1 RETURNING *", [sha(token)])).find((r) => r.expires > Date.now()));

export async function cleanup() {
  const now = Date.now();
  await Promise.all([query("DELETE FROM sessions WHERE expires < $1", [now]), query("DELETE FROM logins WHERE expires < $1", [now]), query("DELETE FROM album_items WHERE at < $1", [now - 3600_000])]);
}
