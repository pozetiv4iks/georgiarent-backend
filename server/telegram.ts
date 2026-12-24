// Чтение групп через обычный аккаунт Telegram. Подключаемся на время обхода и отключаемся:
// так это работает и на Vercel, где нельзя держать постоянное соединение.
import { Api, TelegramClient } from "teleproto";
import { CustomFile } from "teleproto/client/methods/uploads";
import { StringSession } from "teleproto/sessions";
import { sleep } from "./background.ts";
import { config } from "./config.ts";
import { claimDelivery, enabledSources, finishDelivery, hasDueAccountPosts, touchSource, upsertTelegramGroups, withLease, type Incoming, type SourceRow } from "./db.ts";
import { ingest } from "./ingest.ts";
import { PHOTOS_PER_LISTING, readPhoto, savePhoto } from "./media.ts";

export const accountReady = () => !!(config.tgApiId && config.tgApiHash && config.tgSession);

/** Одна сессия с двух адресов сразу — и Telegram её отзывает, поэтому вход только по очереди. null — занято. */
function withAccount<T>(wait: number, fn: (c: TelegramClient) => Promise<T>): Promise<T | null> {
  return withLease("telegram-account", 310_000, wait, async () => {
    const c = new TelegramClient(new StringSession(config.tgSession), config.tgApiId, config.tgApiHash, { connectionRetries: 3 });
    try {
      await c.connect();
      if (!(await c.checkAuthorization())) throw new Error("Сессия Telegram истекла, выполните npm run tg:login ещё раз");
      return await fn(c);
    } finally { await c.destroy().catch(() => {}); }
  });
}

const linkOf = (chatId: string, username: string | null | undefined, id: number) =>
  username ? `https://t.me/${username}/${id}` : chatId.startsWith("-100") ? `https://t.me/c/${chatId.slice(4)}/${id}` : null;

type Dialog = Awaited<ReturnType<TelegramClient["getDialogs"]>>[number];
/** Личные переписки не читаются и не попадают в список. */
async function groupsOf(c: TelegramClient): Promise<Map<string, Dialog>> {
  const groups = new Map((await c.getDialogs({})).filter((d) => (d.isGroup || d.isChannel) && d.id).map((d) => [d.id!.toString(), d]));
  if (groups.size) await upsertTelegramGroups([...groups].map(([id, d]) => ({ id, title: d.title || "Без названия" })));
  return groups;
}
export async function syncGroups() {
  if (!accountReady()) throw new Error("Аккаунт Telegram не подключён");
  if ((await withAccount(25_000, groupsOf)) === null) throw new Error("Сейчас идёт обход групп. Попробуйте через пару минут.");
}

async function save(c: TelegramClient, source: SourceRow, dialog: Dialog, messages: Api.Message[], silent: boolean) {
  const main = messages.find((m) => m.message);
  if (!main) return;
  const sender = await main.getSender().catch(() => undefined);
  const user = sender instanceof Api.User ? sender : null;
  const chat = dialog.entity;
  const msg: Incoming = {
    platform: "telegram", source: source.title, text: main.message, postedAt: main.date * 1000,
    url: linkOf(source.extId, chat && "username" in chat ? chat.username : null, main.id),
    author: user ? [user.firstName, user.lastName].filter(Boolean).join(" ") || null : null,
    authorUrl: user?.username ? `https://t.me/${user.username}` : null,
  };
  await ingest(msg, async () => {
    const names: string[] = [];
    for (const m of messages.filter((x) => x.media instanceof Api.MessageMediaPhoto).slice(0, PHOTOS_PER_LISTING)) {
      const b = await c.downloadMedia(m, {}).catch(() => undefined);
      const name = Buffer.isBuffer(b) ? await savePhoto(b) : null;
      if (name) names.push(name);
    }
    return names;
  }, { silent });
}

/** Собирает подряд идущие сообщения одного альбома. Свежий хвост оставляет на следующий раз: альбом мог прийти не весь. */
export function groupAlbums<T extends { id: number; date: number; groupedId?: { toString(): string } | null }>(messages: T[], now = Date.now()): T[][] {
  const out: T[][] = [];
  for (const m of [...messages].sort((a, b) => a.id - b.id)) {
    const last = out.at(-1);
    if (m.groupedId && last?.[0]?.groupedId?.toString() === m.groupedId.toString()) last.push(m); else out.push([m]);
  }
  const tail = out.at(-1);
  if (tail?.[0]?.groupedId && now - tail.at(-1)!.date * 1000 < 10_000) out.pop();
  return out;
}

async function collect(c: TelegramClient, deadline: number) {
  const groups = await groupsOf(c);
  for (const source of await enabledSources("telegram")) {
    const dialog = groups.get(source.extId);
    const top = dialog?.message?.id ?? 0;
    if (!dialog || (source.lastMsg !== null && top <= source.lastMsg)) continue;
    try {
      // Первый обход берёт последние сообщения без уведомлений, чтобы лента не была пустой.
      const first = source.lastMsg === null;
      const messages = await c.getMessages(dialog.inputEntity, first ? { limit: 40 } : { limit: 100, minId: source.lastMsg!, reverse: true });
      for (const album of groupAlbums(messages.filter((m) => m instanceof Api.Message && m.id > (source.lastMsg ?? 0)))) {
        if (Date.now() > deadline) return;
        await save(c, source, dialog, album, first);
        await touchSource(source.id, album.at(-1)!.id);
      }
      // Служебные сообщения и пустой чат: отмечаем, что обход был
      if (!messages.length || !messages.some((m) => m instanceof Api.Message)) await touchSource(source.id, top);
    } catch (e) {
      console.warn(`Telegram, ${source.title}:`, (e as Error).message);
    }
  }
}

async function publish(c: TelegramClient, address: string, text: string, photos: string[]): Promise<string | null> {
  const peer = /^-?\d+$/.test(address) ? Number(address) : address;
  const files = await Promise.all(photos.map(async (p) => { const b = await readPhoto(p); return new CustomFile(p, b.length, "", b); }));
  const captioned = files.length > 0 && text.length <= 1024;
  let sent: unknown = null;
  if (files.length) sent = await c.sendFile(peer, { file: files.length === 1 ? files[0]! : files, caption: captioned ? text : "" });
  if (!captioned) sent = await c.sendMessage(peer, { message: text });
  const first = (Array.isArray(sent) ? sent[0] : sent) as Api.Message | null;
  return first?.id ? linkOf(address, address.startsWith("@") ? address.slice(1) : null, first.id) : null;
}
async function deliver(c: TelegramClient, deadline: number) {
  for (let first = true; Date.now() < deadline; first = false) {
    // Аккаунт, который пишет во много групп подряд, Telegram блокирует за спам.
    if (!first) {
      if (!(await hasDueAccountPosts())) return;
      const pause = 25_000 + Math.random() * 20_000;
      if (Date.now() + pause > deadline) return;
      await sleep(pause);
    }
    const d = await claimDelivery(true);
    if (!d) return;
    try { await finishDelivery(d.id, "done", { url: await publish(c, d.address, d.text, d.photos) }); }
    catch (e) { await finishDelivery(d.id, "error", { error: (e as Error).message.slice(0, 300) }); }
  }
}

/** Всё, что делается от имени аккаунта: сначала ваши посты, потом обход групп. */
export async function accountWork(deadline: number, wait = 0) {
  const due = await hasDueAccountPosts();
  if (!accountReady()) {
    if (due) for (let d; (d = await claimDelivery(true)); ) await finishDelivery(d.id, "error", { error: "Аккаунт Telegram не подключён: выполните npm run tg:login" });
    return;
  }
  if (!due && !(await enabledSources("telegram")).length) return;
  await withAccount(wait, async (c) => {
    // Нужен и для публикации: без списка диалогов клиент не знает адресов групп по числовому ID
    if (due) { await groupsOf(c); await deliver(c, deadline - 60_000); }
    await collect(c, deadline);
  });
}
