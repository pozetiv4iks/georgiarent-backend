import type { Currency, Intent, Listing, Platform, Property } from "./types.ts";

export const INTENT: Record<Intent, string> = { rent_out: "Сдают", rent_want: "Снимут", sell: "Продают", buy: "Купят" };
export const PLATFORM: Record<Platform, string> = { telegram: "Telegram", whatsapp: "WhatsApp", viber: "Viber", facebook: "Facebook", instagram: "Instagram" };
export const PROPERTY: Record<Property, string> = { apartment: "Квартира", house: "Дом", room: "Комната", commercial: "Коммерция", land: "Участок" };
const SIGN: Record<Currency, string> = { USD: "$", GEL: "₾", EUR: "€" };

export function priceLabel(l: Pick<Listing, "price" | "currency" | "intent">): string {
  if (l.price === null) return "Цена не указана";
  const wants = l.intent === "rent_want" || l.intent === "buy";
  return `${wants ? "до " : ""}${Math.round(l.price).toLocaleString("ru-RU")} ${SIGN[l.currency ?? "USD"]}`;
}
export const roomsLabel = (r: number | null) => (r === null ? null : r === 0 ? "студия" : `${r}-комн.`);
export function titleOf(l: Listing): string {
  const kind = l.rooms === 0 ? "Студия" : [l.rooms ? `${l.rooms}-комн.` : null, l.rooms ? PROPERTY[l.property].toLowerCase() : PROPERTY[l.property]].filter(Boolean).join(" ");
  return [kind, l.district ?? l.city].filter(Boolean).join(", ");
}
