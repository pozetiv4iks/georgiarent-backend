import type { Currency, Intent, Parsed, Property } from "../shared/types.ts";

// \b в JS не понимает кириллицу и грузинский, поэтому границы слова задаём сами.
const word = (body: string) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${body})`, "iu");

const PROPERTY: [Property, RegExp][] = [
  ["commercial", word("коммерческ|офис|магазин|склад|помещени|office|commercial|კომერციულ|ოფის")],
  ["land", word("земельн|участ(?:ок|ка|ки)(?!\\p{L})|land plot|plot of land|მიწის ნაკვეთ")],
  ["room", word("комнату(?!\\p{L})|комната(?!\\p{L})|room for rent|a room(?!\\p{L})|private room|ოთახი ქირავდება")],
  ["house", word("дом(?:а|ик|ом|е)?(?!\\p{L})|коттедж|вилл[ау]|таунхаус|house|villa|townhouse|სახლი")],
  ["apartment", word("квартир|кварт(?!\\p{L})|студи[яюией]|апартамент|апарт(?!\\p{L})|жиль[ёею]|apartment|flat(?!\\p{L})|studio|condo|ბინა|ბინის|ბინას|სტუდიო")],
];
const LAYOUT = /(?<!\d)([1-6])\s?\+\s?1(?!\d)/u;
const N_ROOM = /(?<![\d.,])([1-9])\s*[-–]?\s*(?:х|ух|ёх|ex)?\s*[-–]?\s*(?:к(?![\p{L}])(?!\s*[$€₾])|кк(?!\p{L})|комн|ком\.|комнат)/iu;
const ROOM_WORDS: [number, RegExp][] = [
  [1, word("одн[ао]комнат|однушк")], [2, word("дв[уе]х?комнат|двушк")],
  [3, word("тр[её]х?комнат|тр[её]шк")], [4, word("четыр[её]хкомнат")],
];

const OFFER_BY_TENANT = word("(?:ищу|ищем|ищет|нужн[ыа]|looking for)\\s+(?:\\p{L}+\\s+)?(?:арендатор|жильц|квартирант|съ[её]мщик|tenant)");
const SELL_BY_BUYER = word("(?:ищу|ищем|looking for)\\s+(?:a\\s+)?(?:покупател|buyer)");
const BUY = word("купл[юе]|купим|(?:хочу|хотим|планирую|готов[аы]?)\\s+(?:купить|приобрести)|(?:ищу|ищем|нужн\\p{L}*|рассмотрю)[^.\\n]{0,60}(?:для покупки|к покупке|купить|в покупку)|(?:want|looking) to buy|ვიყიდი|შევიძენ");
const RENT_WANT = word("сниму|снимем|снял[аи]? бы|(?:хочу|хотим|планиру\\p{L}+)\\s+снять|ищу|ищем|ищет|ищут|нужн[аоы](?!\\p{L})|нужен|рассмотр(?:ю|им)|(?:want|looking) to rent|looking for|in search of|need (?:an? )?(?:apartment|flat|studio|house|room)|ვეძებ|ვიქირავებ");
const SELL = word("прода[юёе]|продам|продажа|на продажу|for sale|selling|იყიდება|ვყიდი");
const RENT_OUT = word("сда[юёе]|сдам|аренд|в аренду|for rent|rent out|available for|to let(?!\\p{L})|ქირავდება|გავაქირავებ|ვაქირავებ");

function findIntent(t: string): Intent | null {
  if (SELL_BY_BUYER.test(t)) return "sell";
  if (OFFER_BY_TENANT.test(t)) return "rent_out";
  if (BUY.test(t)) return "buy";
  const at = (re: RegExp) => { const i = t.search(re); return i < 0 ? Infinity : i; };
  // Побеждает то, что сказано раньше: «Сдаю квартиру… ищу семейную пару» — это сдача.
  const found = ([["rent_want", at(RENT_WANT)], ["sell", at(SELL)], ["rent_out", at(RENT_OUT)]] as [Intent, number][])
    .sort((a, b) => a[1] - b[1])[0]!;
  return found[1] === Infinity ? null : found[0];
}

function findProperty(t: string): Property | null {
  const hits = PROPERTY.map(([p, re]) => [p, t.search(re)] as const).filter((h) => h[1] >= 0).sort((a, b) => a[1] - b[1]);
  // «Квартира в новом доме» — квартира: само слово «дом» слабее прямого указания.
  const apartment = hits.some((h) => h[0] === "apartment");
  const best = hits.find((h) => !(apartment && (h[0] === "house" || h[0] === "land")));
  if (best) return best[0];
  return LAYOUT.test(t) || N_ROOM.test(t) || ROOM_WORDS.some(([, re]) => re.test(t)) ? "apartment" : null;
}

const CITIES: [string, RegExp][] = [
  ["Тбилиси", word("тбилиси|tbilisi|თბილის")], ["Батуми", word("батуми|batumi|ბათუმ")],
  ["Кутаиси", word("кутаиси|kutaisi|ქუთაის")], ["Рустави", word("рустави|rustavi|რუსთავ")],
  ["Кобулети", word("кобулети|kobuleti|ქობულეთ")], ["Гонио", word("гонио|gonio|გონიო")],
  ["Поти", word("поти(?!\\p{L})|poti(?!\\p{L})|ფოთი")], ["Гори", word("(?:в|город) гори(?!\\p{L})|gori(?!\\p{L})")],
  ["Бакуриани", word("бакуриани|bakuriani|ბაკურიან")], ["Гудаури", word("гудаури|gudauri|გუდაურ")],
  ["Боржоми", word("боржоми|borjomi|ბორჯომ")],
];
const DISTRICTS: [string, string, RegExp][] = [
  ["Тбилиси", "Сабуртало", word("сабуртал|saburtalo|საბურთალ")],
  ["Тбилиси", "Ваке", word("ваке(?!\\p{L})|vake(?!\\p{L})|ვაკე")],
  ["Тбилиси", "Вера", word("(?:на вере|район[е]? вер[аы]|vera (?:district|area)|in vera)(?!\\p{L})|ვერაზე")],
  ["Тбилиси", "Диди Дигоми", word("диди[\\s-]*дигоми|didi[\\s-]*dig[h]?omi|დიდი დიღომ|დიდ დიღომ")],
  ["Тбилиси", "Дигоми", word("дигоми|dig[h]?omi|დიღომ")],
  ["Тбилиси", "Глдани", word("глдани|gldani|გლდან")],
  ["Тбилиси", "Исани", word("исани|isani|ისან")],
  ["Тбилиси", "Самгори", word("самгори|samgori|სამგორ")],
  ["Тбилиси", "Варкетили", word("варкетили|varketili|ვარკეთილ")],
  ["Тбилиси", "Мтацминда", word("мтацминд|mtatsminda|მთაწმინდ")],
  ["Тбилиси", "Сололаки", word("сололаки|sololaki|სოლოლაკ")],
  ["Тбилиси", "Чугурети", word("чугурети|chugureti|ჩუღურეთ")],
  ["Тбилиси", "Надзаладеви", word("надзаладеви|nadzaladevi|ნაძალადევ")],
  ["Тбилиси", "Дидубе", word("дидубе|didube|დიდუბ")],
  ["Тбилиси", "Ортачала", word("ортачал|ortachala|ორთაჭალ")],
  ["Тбилиси", "Авлабари", word("авлабар|avlabari|ავლაბარ")],
  ["Батуми", "Новый бульвар", word("нов\\p{L}+ бульвар|new boulevard|ახალი ბულვარ|ახალ ბულვარ")],
  ["Батуми", "Старый Батуми", word("стар\\p{L}+ (?:батуми|город)|old batumi|ძველი ბათუმ|ძველ ბათუმ")],
  ["Батуми", "Махинджаури", word("махинджаури|makhinjauri|მახინჯაურ")],
];

function findPlace(t: string, hint: string) {
  const city = (s: string) => CITIES.find(([, re]) => re.test(s))?.[0] ?? null;
  let c = city(t);
  const d = DISTRICTS.find(([dc, , re]) => (!c || dc === c) && re.test(t));
  c ??= d?.[0] ?? city(hint);
  return { city: c, district: d?.[1] ?? null };
}

const NUM = String.raw`\d{1,3}(?:[ \u00a0.,']\d{3})+(?!\d)|\d+(?:[.,]\d{1,2})?`;
const CUR = String.raw`\$|usd|дол(?:л\p{L}*|\.)?|у\.?\s?е\.?|₾|gel|лари|ლარი|€|eur|евро`;
const MULT = String.raw`\s*(?:(к|k|тыс\.?|тысяч)(?!\p{L}))?\s*`;
const PRICE = new RegExp(`(?:(${CUR})\\s?(${NUM})${MULT})|(?:(${NUM})${MULT}(${CUR}))`, "giu");

const toNumber = (s: string) => Number(/[ \u00a0.,']\d{3}(?!\d)/.test(s) ? s.replace(/[ \u00a0.,']/g, "") : s.replace(",", "."));
function toCurrency(s: string): Currency {
  if (/₾|gel|лари|ლარი/iu.test(s)) return "GEL";
  return /€|eur|евро/iu.test(s) ? "EUR" : "USD";
}

function findPrice(t: string, intent: Intent): { price: number | null; currency: Currency | null } {
  const found: { price: number; currency: Currency }[] = [];
  for (const m of t.matchAll(PRICE)) {
    const price = toNumber((m[2] ?? m[4])!) * (m[3] ?? m[5] ? 1000 : 1);
    const before = t.slice(Math.max(0, m.index - 22), m.index);
    const after = t.slice(m.index + m[0].length, m.index + m[0].length + 12);
    if (/депозит|залог|комисси|коммунал|deposit|commission|utilit|დეპოზიტ/iu.test(before.split(/[\n;,.]/).at(-1)!)) continue;
    if (/^\s*(?:\/|за|per|в)\s*(?:1\s*)?(?:м2|м²|кв|m2|m²|sqm|сут|день|ноч|day|night)/iu.test(after)) continue;
    if (price >= 30) found.push({ price, currency: toCurrency((m[1] ?? m[6])!) });
  }
  if (!found.length) return { price: null, currency: null };
  // В продаже рядом часто стоят взнос и рассрочка — берём полную сумму.
  if (intent === "sell") return found.reduce((a, b) => (b.price > a.price ? b : a));
  // «Бюджет 500–700$»: для спроса верхняя граница и есть бюджет, она стоит у валюты.
  return found[0]!;
}

function findRooms(t: string): number | null {
  const layout = LAYOUT.exec(t);
  if (layout) return Number(layout[1]) + 1;
  for (const [n, re] of ROOM_WORDS) if (re.test(t)) return n;
  const n = N_ROOM.exec(t);
  if (n) return Number(n[1]);
  const bed = /(?<!\d)([1-6])[\s-]*(?:bed(?:room)?s?(?!\p{L})|br(?!\p{L})|спальн|საძინებ)/iu.exec(t);
  if (bed) return Number(bed[1]) + 1;
  const ka = /(?<!\d)([1-9])[\s-]*ოთახ/u.exec(t);
  if (ka) return Number(ka[1]);
  return word("студи[яюией]|studio|სტუდიო").test(t) ? 0 : null;
}

function findArea(t: string): number | null {
  const m = /(?<![\d.,])(\d{2,4}(?:[.,]\d{1,2})?)\s*(?:м2|м²|m2|m²|кв\.?\s?м?|sq\.?\s?m|sqm|კვ)(?!\p{L})/iu.exec(t);
  return m ? Number(m[1]!.replace(",", ".")) : null;
}

function findFloor(t: string): string | null {
  const m = /(?<!\d)(\d{1,2})\s*(?:\/|из)\s*(\d{1,2})\s*(?:-?й)?\s*эт/iu.exec(t)
    ?? /(?:этаж|floor|სართული)\s*[:\-–]?\s*(\d{1,2})(?:\s*(?:\/|из|of)\s*(\d{1,2}))?/iu.exec(t)
    ?? /(?<!\d)(\d{1,2})\s*(?:-?[йм]|-?о[йм]|st|nd|rd|th)?\s*(?:этаж(?!н|ей|а(?!\p{L}))|floor|სართულ)/iu.exec(t);
  return m ? (m[2] ? `${m[1]}/${m[2]}` : m[1]!) : null;
}

function findContact(t: string): string | null {
  const phone = /(?:\+?995[\s()-]*)?(?<!\d)5\d{2}[\s-]?\d{2,3}[\s-]?\d{2}[\s-]?\d{2}(?!\d)|\+\d[\d\s()-]{8,16}\d/u.exec(t);
  if (phone) {
    const digits = phone[0].replace(/\D/g, "");
    return digits.length === 9 ? `+995${digits}` : `+${digits}`;
  }
  return /(?<![\w.])@[a-z]\w{4,31}/i.exec(t)?.[0] ?? null;
}

/** Похоже ли сообщение на недвижимость вообще. Только такие тексты отправляются на разбор в ИИ. */
export const looksRelevant = (text: string) => findProperty(text) !== null;

/** Разбор по правилам. null — это не объявление о недвижимости. */
export function parseListing(text: string, sourceTitle = ""): Parsed | null {
  const property = findProperty(text);
  const intent = findIntent(text);
  if (!property || !intent) return null;
  return {
    intent, property,
    ...findPlace(text, sourceTitle),
    rooms: property === "room" || property === "land" ? null : findRooms(text),
    area: findArea(text),
    floor: findFloor(text),
    ...findPrice(text, intent),
    contact: findContact(text),
  };
}
