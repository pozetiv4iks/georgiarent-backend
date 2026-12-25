// Одинаковый доступ к Postgres: в облаке через DATABASE_URL, на компьютере встроенный PGlite в папке data.
import { resolve } from "node:path";
import { attachDatabasePool } from "@vercel/functions";
import pg from "pg";
import { config } from "./config.ts";

export type Row = Record<string, any>;
export interface Query { (sql: string, params?: unknown[]): Promise<Row[]> }
interface Driver { query: Query; exec(sql: string): Promise<unknown>; tx<T>(fn: (q: Query) => Promise<T>): Promise<T> }

const SCHEMA = `
SELECT pg_advisory_xact_lock(727001);
CREATE TABLE IF NOT EXISTS listings (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY, platform text NOT NULL, source text NOT NULL, author text, author_url text, url text,
  text text NOT NULL, hash text NOT NULL, search text NOT NULL,
  intent text NOT NULL, property text NOT NULL, city text, district text, rooms integer, area float8, floor text,
  price float8, currency text, contact text, photos jsonb NOT NULL DEFAULT '[]',
  status text NOT NULL DEFAULT 'new', fav boolean NOT NULL DEFAULT false, posted_at float8 NOT NULL
);
CREATE INDEX IF NOT EXISTS listings_hash ON listings(hash);
CREATE INDEX IF NOT EXISTS listings_posted ON listings(posted_at DESC);
CREATE TABLE IF NOT EXISTS sightings (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY, listing_id integer NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  platform text NOT NULL, source text NOT NULL, url text, at float8 NOT NULL
);
CREATE INDEX IF NOT EXISTS sightings_listing ON sightings(listing_id);
CREATE INDEX IF NOT EXISTS sightings_url ON sightings(url);
CREATE TABLE IF NOT EXISTS sources (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY, platform text NOT NULL, ext_id text NOT NULL, title text NOT NULL,
  enabled boolean NOT NULL DEFAULT false, last_at float8, last_msg integer, UNIQUE(platform, ext_id)
);
CREATE TABLE IF NOT EXISTS targets (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY, kind text NOT NULL, platform text NOT NULL, address text NOT NULL, title text NOT NULL,
  enabled boolean NOT NULL DEFAULT true
);
CREATE TABLE IF NOT EXISTS posts (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY, text text NOT NULL, photos jsonb NOT NULL, scheduled_at float8 NOT NULL, created_at float8 NOT NULL
);
CREATE TABLE IF NOT EXISTS deliveries (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY, post_id integer NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  target_id integer NOT NULL REFERENCES targets(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'pending', error text, url text, claimed_at float8
);
CREATE TABLE IF NOT EXISTS kv (key text PRIMARY KEY, value jsonb NOT NULL);
CREATE TABLE IF NOT EXISTS sessions (hash text PRIMARY KEY, user_id float8 NOT NULL, name text NOT NULL, expires float8 NOT NULL);
CREATE TABLE IF NOT EXISTS logins (hash text PRIMARY KEY, user_id float8 NOT NULL, name text NOT NULL, expires float8 NOT NULL);
CREATE TABLE IF NOT EXISTS members (id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY, user_id float8 UNIQUE, username text UNIQUE, name text, added_at float8 NOT NULL);
CREATE TABLE IF NOT EXISTS album_items (id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY, album text NOT NULL, body jsonb NOT NULL, at float8 NOT NULL);
CREATE TABLE IF NOT EXISTS leases (name text PRIMARY KEY, owner text NOT NULL, until float8 NOT NULL);
`;

function cloudDriver(): Driver {
  const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 4 });
  pool.on("error", (e) => console.error("Postgres:", e.message));
  if (config.cloud) attachDatabasePool(pool);
  return {
    query: async (sql, params) => (await pool.query(sql, params)).rows,
    exec: (sql) => pool.query(sql),
    async tx(fn) {
      const c = await pool.connect();
      try {
        await c.query("BEGIN");
        const r = await fn(async (sql, params) => (await c.query(sql, params)).rows);
        await c.query("COMMIT");
        return r;
      } catch (e) { await c.query("ROLLBACK").catch(() => {}); throw e; } finally { c.release(); }
    },
  };
}
async function localDriver(): Promise<Driver> {
  const { PGlite } = await import("@electric-sql/pglite");
  const lite = new PGlite(process.env.DB_MEMORY ? undefined : resolve(config.dataDir, "pg"));
  return {
    query: async (sql, params) => (await lite.query<Row>(sql, params as any[])).rows,
    exec: (sql) => lite.transaction((t) => t.exec(sql)),
    tx: (fn) => lite.transaction((t) => fn(async (sql, params) => (await t.query<Row>(sql, params as any[])).rows)),
  };
}

let ready: Promise<Driver> | null = null;
function driver(): Promise<Driver> {
  ready ??= (async () => {
    if (config.cloud && !config.databaseUrl) throw new Error("Не задана переменная DATABASE_URL: подключите базу Neon к проекту бэка");
    const d = config.databaseUrl ? cloudDriver() : await localDriver();
    await d.exec(SCHEMA);
    return d;
  })().catch((e) => { ready = null; throw e; });
  return ready;
}
export const query: Query = async (sql, params) => (await driver()).query(sql, params);
export const tx = async <T>(fn: (q: Query) => Promise<T>): Promise<T> => (await driver()).tx(fn);
