import { Bot, InlineKeyboard, InputFile, InputMediaBuilder } from "grammy";
import type { Message, Update, User as TgUser } from "grammy/types";
import { INTENT, PLATFORM, priceLabel, titleOf } from "../shared/labels.ts";
import { PLATFORMS, type Listing, type Platform, type Settings } from "../shared/types.ts";
import { createLogin, everyone, hasAccess } from "./auth.ts";
import { background, sleep } from "./background.ts";
import { config } from "./config.ts";
import { enabledSource, getKv, getSettings, setKv, setPlatform, sha, stashAlbumItem, takeAlbum, toUsd, touchSource, upsertSource } from "./db.ts";
import { ingest, onListing } from "./ingest.ts";
import { PHOTOS_PER_LISTING, readPhoto, savePhoto } from "./media.ts";

const bot = config.botToken ? new Bot(config.botToken) : null;
const https = config.publicUrl.startsWith("https://");
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const isAdmin = async (u: TgUser | undefined) => !!u && hasAccess({ id: u.id, name: u.first_name, username: u.username });

function card(l: Listing) {
  const facts = [priceLabel(l), l.area ? `${l.area} м²` : null, l.floor ? `этаж ${l.floor}` : null].filter(Boolean).join(" · ");
  const body = l.text.length > 500 ? `${l.text.slice(0, 500)}…` : l.text;
  return `<b>${INTENT[l.intent]}: ${esc(titleOf(l))}</b>\n${esc(facts)}\n\n${esc(body)}\n\n<i>${PLATFORM[l.platform]} · ${esc(l.source)}</i>${l.contact ? `\n${esc(l.contact)}` : ""}`;
}
function buttons(l: Listing) {
  const kb = new InlineKeyboard();
  if (l.url) kb.url("Публикация", l.url);
  if (https) kb.webApp("Открыть карточку", `${config.publicUrl}/?listing=${l.id}`);
  return kb;
}
export function wanted(l: Listing, s: Settings) {
  if (!s.notify || !s.notifyIntents.includes(l.intent)) return false;
  if (s.notifyCity && l.city !== s.notifyCity) return false;
  return s.notifyMaxUsd === null || l.price === null || toUsd(l.price, l.currency, s) <= s.notifyMaxUsd;
}
async function notify(l: Listing) {
  if (!bot || !wanted(l, await getSettings())) return;
  for (const id of await everyone()) {
    const opts = { parse_mode: "HTML" as const, reply_markup: buttons(l) };
    try {
      if (l.photos[0]) await bot.api.sendPhoto(id, new InputFile(await readPhoto(l.photos[0]), l.photos[0]), { ...opts, caption: card(l) });
      else await bot.api.sendMessage(id, card(l), { ...opts, link_preview_options: { is_disabled: true } });
    } catch (e) { console.warn("Уведомление не ушло:", (e as Error).message); }
  }
}

export async function publishAsBot(address: string, text: string, photos: string[]): Promise<string | null> {
  if (!bot) throw new Error("Заполните BOT_TOKEN в переменных бэка");
  const captioned = photos.length > 0 && text.length <= 1024;
  const caption = captioned ? text : undefined;
  const files = await Promise.all(photos.slice(0, 10).map(async (p) => new InputFile(await readPhoto(p), p)));
  let sent: Message | undefined;
  if (files.length === 1) sent = await bot.api.sendPhoto(address, files[0]!, { caption });
  else if (files.length) [sent] = await bot.api.sendMediaGroup(address, files.map((f, i) => InputMediaBuilder.photo(f, i === 0 ? { caption } : {})));
  if (!captioned) sent = await bot.api.sendMessage(address, text);
  if (!sent) return null;
  const { chat } = sent;
  if ("username" in chat && chat.username) return `https://t.me/${chat.username}/${sent.message_id}`;
  return String(chat.id).startsWith("-100") ? `https://t.me/c/${String(chat.id).slice(4)}/${sent.message_id}` : null;
}

async function photosOf(messages: Message[]): Promise<string[]> {
  const names: string[] = [];
  for (const m of messages) {
    const size = m.photo?.at(-1);
    if (!bot || !size || names.length >= PHOTOS_PER_LISTING) continue;
    try {
      const f = await bot.api.getFile(size.file_id);
      const res = await fetch(`https://api.telegram.org/file/bot${config.botToken}/${f.file_path}`);
      const name = res.ok ? await savePhoto(Buffer.from(await res.arrayBuffer())) : null;
      if (name) names.push(name);
    } catch { console.warn("Не удалось скачать фото из бота"); }
  }
  return names;
}
const textOf = (m: Message) => m.text ?? m.caption ?? "";

/** Альбом приходит отдельными сообщениями, возможно в разные экземпляры функции: складываем их в базу, забирает кто-то один. */
async function wholeAlbum(m: Message): Promise<Message[]> {
  if (!m.media_group_id) return [m];
  const key = `${m.chat.id}:${m.media_group_id}`;
  await stashAlbumItem(key, m);
  await sleep(2500);
  return (await takeAlbum<Message>(key)).sort((a, b) => a.message_id - b.message_id);
}

function guessPlatform(text: string): Platform | null {
  if (/(?:facebook|fb)\.(?:com|watch|me)/i.test(text)) return "facebook";
  if (/instagram\.com/i.test(text)) return "instagram";
  if (/chat\.whatsapp\.com/i.test(text)) return "whatsapp";
  if (/viber\.com/i.test(text)) return "viber";
  return null;
}

/** Управляющий переслал или вставил объявление в личку боту. */
async function fromAdmin(messages: Message[]) {
  const main = messages.find(textOf) ?? messages[0];
  if (!bot || !main) return;
  const reply = (text: string, extra: object = {}) => bot!.api.sendMessage(main.chat.id, text, { link_preview_options: { is_disabled: true }, ...extra });
  const text = textOf(main);
  const origin = main.forward_origin;
  const known = origin ? "telegram" : guessPlatform(text);
  const channel = origin?.type === "channel" ? origin : null;
  const url = channel && "username" in channel.chat && channel.chat.username
    ? `https://t.me/${channel.chat.username}/${channel.message_id}`
    : /https?:\/\/\S+/.exec(text)?.[0] ?? null;
  const r = await ingest({
    platform: known ?? "telegram", text, url,
    source: channel?.chat.title ?? "Переслано боту",
    author: origin?.type === "user" ? origin.sender_user.first_name : origin?.type === "hidden_user" ? origin.sender_user_name : null,
    authorUrl: origin?.type === "user" && origin.sender_user.username ? `https://t.me/${origin.sender_user.username}` : null,
  }, () => photosOf(messages), { silent: true });
  if (r.status === "ignored") return reply("Не похоже на объявление о недвижимости. Нужен текст, где понятно, что сдают, снимают, продают или покупают.");
  const kb = buttons(r.listing);
  if (r.status === "added" && !known) {
    kb.row();
    for (const [i, p] of PLATFORMS.entries()) { kb.text(PLATFORM[p], `from:${r.listing.id}:${p}`); if (i === 2) kb.row(); }
  }
  const head = r.status === "repeat" ? "Такое уже есть в базе." : known ? "Сохранено." : "Сохранено. Откуда объявление?";
  await reply(`${head}\n\n${card(r.listing)}`, { parse_mode: "HTML", reply_markup: kb });
}

/** Сообщение в группе, куда управляющий добавил бота. */
async function fromGroup(messages: Message[]) {
  const main = messages.find(textOf);
  const source = main && await enabledSource("telegram", String(main.chat.id));
  if (!main || !source) return;
  const id = String(main.chat.id);
  const username = "username" in main.chat ? main.chat.username : undefined;
  await touchSource(source.id);
  await ingest({
    platform: "telegram", source: source.title, text: textOf(main), postedAt: main.date * 1000,
    url: username ? `https://t.me/${username}/${main.message_id}` : id.startsWith("-100") ? `https://t.me/c/${id.slice(4)}/${main.message_id}` : null,
    author: main.from?.first_name ?? null, authorUrl: main.from?.username ? `https://t.me/${main.from.username}` : null,
  }, () => photosOf(messages));
}

if (bot) {
  bot.catch((e) => console.error("Бот:", (e.error as Error).message));

  bot.on("my_chat_member", async (ctx) => {
    const { chat, new_chat_member, from } = ctx.myChatMember;
    const joined = ["member", "administrator"].includes(new_chat_member.status);
    // Включаем слежение, только если бота добавил управляющий: иначе ленту сможет засорить кто угодно.
    if (joined && chat.type !== "private" && await isAdmin(from)) await upsertSource("telegram", String(chat.id), chat.title, true);
  });
  bot.chatType(["group", "supergroup", "channel"]).on(["message", "channel_post"], async (ctx) => {
    if (await enabledSource("telegram", String(ctx.chat.id))) background("Группа", async () => fromGroup(await wholeAlbum(ctx.msg)));
  });

  const dm = bot.chatType("private");
  dm.command("start", async (ctx) => {
    if (!(await isAdmin(ctx.from))) return void await ctx.reply(`Доступ только для управляющих. Ваш ID: ${ctx.from.id}. Отправьте его владельцу: он добавит вас в приложении, в разделе «Настройки → Доступ».`);
    await ctx.reply(
      "Слежу за группами и присылаю новые объявления.\n\nПерешлите или вставьте сюда объявление из WhatsApp, Viber, Facebook или Instagram, и я добавлю его в базу.\n\n/login — вход на сайт с компьютера",
      https ? { reply_markup: new InlineKeyboard().webApp("Открыть приложение", config.publicUrl) } : {});
  });
  const admin = dm.filter((ctx) => isAdmin(ctx.from));
  admin.command("login", async (ctx) => {
    const token = await createLogin({ id: ctx.from.id, name: ctx.from.first_name });
    await ctx.reply(`Ссылка для входа, действует 10 минут и один раз:\n${config.publicUrl || "http://localhost:5173"}/#login=${token}`, { link_preview_options: { is_disabled: true } });
  });
  admin.callbackQuery(/^from:(\d+):(\w+)$/, async (ctx) => {
    const p = ctx.match[2] as Platform;
    if (PLATFORMS.includes(p)) await setPlatform(Number(ctx.match[1]), p);
    await ctx.answerCallbackQuery(`Источник: ${PLATFORM[p] ?? p}`);
  });
  admin.on(["message:text", "message:photo"], (ctx) => background("Личка", async () => fromAdmin(await wholeAlbum(ctx.msg))));
  onListing(notify);
}

const UPDATES = ["message", "channel_post", "callback_query", "my_chat_member"] as const;
async function introduce() {
  await bot!.api.setMyCommands([{ command: "start", description: "Открыть приложение" }, { command: "login", description: "Войти на сайт с компьютера" }]);
  if (https) await bot!.api.setChatMenuButton({ menu_button: { type: "web_app", text: "Объявления", web_app: { url: config.publicUrl } } });
}

// ── Vercel: Telegram сам присылает сообщения на адрес бэка ───
export const webhookSecret = () => sha(`webhook:${config.botToken}`);
let checked = false;
/** Ставит вебхук, если его нет или поменялся адрес, токен либо фронт. */
export async function ensureWebhook(verify = false) {
  if (!bot || !config.live || !config.backendUrl || (checked && !verify)) return;
  checked = true;
  const url = `${config.backendUrl}/api/telegram`;
  const mark = sha([url, config.botToken, config.publicUrl].join("|"));
  if ((await getKv("webhook")) === mark && (!verify || (await bot.api.getWebhookInfo()).url === url)) return;
  await bot.api.setWebhook(url, { secret_token: webhookSecret(), allowed_updates: UPDATES });
  await introduce();
  await setKv("webhook", mark);
}
export async function handleUpdate(update: Update) {
  if (!bot) return;
  if (!bot.isInited()) await bot.init();
  await bot.handleUpdate(update);
}

// ── Свой компьютер: бот сам опрашивает Telegram ──────────────
export async function startPolling() {
  if (!bot) return;
  const { url } = await bot.api.getWebhookInfo();
  // Опрос снял бы вебхук, и облачный бот замолчал бы
  if (url) return console.warn("Бот уже работает в облаке, здесь его не запускаю.");
  await introduce();
  bot.start({ allowed_updates: UPDATES, onStart: (me) => console.log(`Бот @${me.username} запущен`) }).catch((e) => console.error("Бот:", e.message));
}
export const stopPolling = () => (bot?.isRunning() ? bot.stop() : undefined);
