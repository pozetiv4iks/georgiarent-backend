// Вымышленные объявления, чтобы посмотреть приложение без подключённых аккаунтов.
import type { Platform } from "../shared/types.ts";
import { addTarget, stats, upsertSource } from "./db.ts";
import { ingest } from "./ingest.ts";

const T: [Platform, string, string, string][] = [
  ["telegram", "Аренда Тбилиси", "Нино", "Сдаю 2-комнатную квартиру на Сабуртало, 58 м², 7/12 этаж, свежий ремонт, балкон, вся техника. 750$ в месяц, депозит 750$. Можно с кошкой. +995 555 01 02 03"],
  ["facebook", "Квартиры в Тбилиси", "Anna K.", "Ищем квартиру в Тбилиси, Сабуртало или Ваке. Семья из двух человек и кот, 2 комнаты, бюджет до 800$. Заезд с 10 января."],
  ["whatsapp", "Батуми недвижимость", "Георгий", "Продаю студию в Батуми, Новый бульвар, 34 м², 18 этаж, вид на море. Цена 52 000$. Документы готовы, торг при осмотре."],
  ["viber", "Батуми: аренда", "Марина", "Сниму студию в Батуми у моря на полгода, до 450$. Без животных, работаю удалённо."],
  ["telegram", "Тбилиси | купля-продажа", "Давид", "Продаётся квартира 3-комнатная в Ваке, 96 м2, этаж 4/9, рядом парк. $185 000. Собственник, без комиссии. +995 555 04 05 06"],
  ["facebook", "Expats in Tbilisi", "Mark", "Looking to buy a 2 bedroom apartment in Vake, Tbilisi, budget up to 200 000$. Cash, no agents please."],
  ["instagram", "#батумиквартира", "batumi.home", "Сдаётся студия в Батуми, Новый бульвар, 30 м², 11 этаж. 400$ в месяц при аренде от 6 месяцев. Коммунальные отдельно."],
  ["telegram", "Аренда Тбилиси", "Лаша", "ქირავდება 2 ოთახიანი ბინა, თბილისი, გლდანი, 55 კვ.მ, 1200 ლარი. 555 07 08 09"],
  ["telegram", "Дома в Грузии", "Тамара", "Сдам дом в Тбилиси, Дигоми, 160 м², двор, парковка на две машины. 1 900$ в месяц."],
  ["whatsapp", "Батуми недвижимость", "Олег", "Куплю студию в Батуми, Новый бульвар или рядом, до 55 000$. Рассмотрю чёрный каркас."],
  ["viber", "Кутаиси объявления", "Эка", "Сдаётся комната в Кутаиси, центр, 350 лари, для девушки или студентки."],
  ["telegram", "Тбилиси | купля-продажа", "Илья", "Сдаю апартаменты 1+1 в Исани, Тбилиси, 45 м², 9 этаж, 5 минут до метро. 550$"],
];

export async function seedDemo() {
  if ((await stats()).total) return;
  const now = Date.now();
  for (const [i, [platform, source, author, text]] of [...T].reverse().entries()) {
    // Автоматически читаются только Telegram и хэштеги Instagram, остальное управляющий пересылает боту
    if (platform === "telegram" || platform === "instagram") await upsertSource(platform, `demo-${source}`, source, true);
    await ingest({ platform, source, author, text, url: `https://example.com/demo/${i}`, postedAt: now - (T.length - i) * 23 * 60_000 }, async () => []);
  }
  await ingest({ platform: "facebook", source: "Квартиры в Тбилиси", text: T[0]![3], url: "https://example.com/demo/repeat", postedAt: now }, async () => []);
  await upsertSource("telegram", "demo-off", "Барахолка Тбилиси", false);
  await addTarget({ kind: "manual", platform: "facebook", address: "https://example.com/group", title: "Аренда Тбилиси, Facebook" });
  await addTarget({ kind: "manual", platform: "whatsapp", address: "https://example.com/wa", title: "Батуми, WhatsApp" });
  await addTarget({ kind: "telegram_bot", platform: "telegram", address: "@demo_channel", title: "Канал агентства" });
}
