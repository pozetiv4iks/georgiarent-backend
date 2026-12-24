import { randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import { readFile, rm, writeFile } from "node:fs/promises";
import { BlockList, isIPv4 } from "node:net";
import { resolve } from "node:path";
import { del, put } from "@vercel/blob";
import { config } from "./config.ts";
import { getKv, setKv, takeQuota } from "./db.ts";

const MAX = 10 * 1024 * 1024;

function extension(b: Buffer): string | null {
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpeg";
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (b.subarray(0, 4).toString() === "RIFF" && b.subarray(8, 12).toString() === "WEBP") return "webp";
  return null;
}

// Бесплатный Vercel Blob закрывается на 30 дней после 2000 загрузок за месяц, поэтому останавливаемся раньше.
// Собранные фото уступают место фото для ваших собственных публикаций.
const LIMIT = { collected: 1500, own: 1900 };
/** Сколько фото брать из чужого объявления */
export const PHOTOS_PER_LISTING = config.cloud ? 3 : 10;

let base = "";
const blobBase = async () => (base ||= (await getKv<string>("blob_base")) ?? "");

/** Имя файла случайное и неугадываемое: фото открыты без входа, потому что их забирают Instagram и Viber. */
export async function savePhoto(b: Buffer, kind: keyof typeof LIMIT = "collected"): Promise<string | null> {
  const ext = b.length <= MAX ? extension(b) : null;
  if (!ext) return null;
  const name = `${randomUUID()}.${ext}`;
  if (!config.cloud) { await writeFile(resolve(config.mediaDir, name), b); return name; }
  if (!(await takeQuota(`blob_${new Date().toISOString().slice(0, 7)}`, LIMIT[kind]))) {
    if (kind === "own") throw new Error("Закончился месячный лимит фото в хранилище Vercel");
    return null;
  }
  const { url } = await put(name, b, { access: "public", contentType: `image/${ext}` });
  if (!(await blobBase())) { base = url.slice(0, -name.length); await setKv("blob_base", base); }
  return name;
}
export const isPhotoName = (n: string) => /^[0-9a-f-]{36}\.(?:jpeg|png|webp)$/.test(n);
/** Прямая ссылка на фото для площадок, которые скачивают его сами */
export async function photoUrl(name: string) {
  if (config.cloud) return `${await blobBase()}${name}`;
  if (!config.publicUrl.startsWith("https://")) throw new Error("Нужен PUBLIC_URL с https: площадка забирает фото по ссылке");
  return `${config.publicUrl}/media/${name}`;
}
export async function readPhoto(name: string): Promise<Buffer> {
  if (!isPhotoName(name)) throw new Error("Неверное имя фото");
  if (!config.cloud) return readFile(resolve(config.mediaDir, name));
  const res = await fetch(await photoUrl(name));
  if (!res.ok) throw new Error("Фото не найдено в хранилище");
  return Buffer.from(await res.arrayBuffer());
}
export async function removePhotos(names: string[]) {
  const own = names.filter(isPhotoName);
  if (!own.length) return;
  if (config.cloud) await del(await Promise.all(own.map(photoUrl)));
  else await Promise.all(own.map((n) => rm(resolve(config.mediaDir, n), { force: true })));
}

const privateNets = new BlockList();
for (const [net, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.168.0.0", 16], ["224.0.0.0", 3]] as const) privateNets.addSubnet(net, bits);

export async function downloadPhoto(url: string): Promise<string | null> {
  try {
    const u = new URL(url);
    if (u.protocol !== "https:") return null;
    const { address } = await lookup(u.hostname, { family: 4 });
    if (!isIPv4(address) || privateNets.check(address)) return null;
    const res = await fetch(u, { redirect: "error", signal: AbortSignal.timeout(20_000) });
    if (!res.ok || !res.body) return null;
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of res.body) {
      size += chunk.length;
      if (size > MAX) return null;
      chunks.push(chunk);
    }
    return await savePhoto(Buffer.concat(chunks));
  } catch (e) {
    console.warn("Не удалось скачать фото:", (e as Error).message);
    return null;
  }
}
