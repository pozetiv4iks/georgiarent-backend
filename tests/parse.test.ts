import assert from "node:assert/strict";
import { test } from "node:test";
import { parseListing } from "../server/parse.ts";

const cases: [string, Record<string, unknown> | null][] = [
  ["Сдаю 2-комнатную квартиру на Сабуртало, 58 м², 7/12 этаж. 750$ в месяц, депозит 1500$. +995 555 01 02 03",
    { intent: "rent_out", property: "apartment", city: "Тбилиси", district: "Сабуртало", rooms: 2, area: 58, floor: "7/12", price: 750, currency: "USD", contact: "+995555010203" }],
  ["Сдаю квартиру в Батуми, ищу семейную пару на долгий срок, 1 200 лари", { intent: "rent_out", city: "Батуми", price: 1200, currency: "GEL" }],
  ["Ищу арендаторов на квартиру в Глдани", { intent: "rent_out", district: "Глдани" }],
  ["Сниму квартиру в Батуми, бюджет 500-700$", { intent: "rent_want", price: 700 }],
  ["Сниму 2к квартиру до 600$", { intent: "rent_want", rooms: 2, price: 600 }],
  ["Ищем квартиру для покупки в Тбилиси до 120к$", { intent: "buy", price: 120000 }],
  ["Куплю квартиру в Ваке, готов рассмотреть 100 000 $", { intent: "buy", district: "Ваке", price: 100000 }],
  ["Продаётся студия, 34 м², 1500$/м², первый взнос 10 000$, цена 52 000$", { intent: "sell", rooms: 0, area: 34, price: 52000 }],
  ["Продаю квартиру в новом доме, $185,000", { intent: "sell", property: "apartment", price: 185000 }],
  ["Залог 500$. Сдам квартиру, 800$ в месяц", { intent: "rent_out", price: 800 }],
  ["For rent: 1 bedroom apartment in Vera district, 5th floor, $900", { intent: "rent_out", district: "Вера", rooms: 2, floor: "5", price: 900 }],
  ["Looking for a 2 bedroom flat in Vake, budget 1000 USD", { intent: "rent_want", rooms: 3, price: 1000 }],
  ["ქირავდება 2 ოთახიანი ბინა, თბილისი, გლდანი, 55 კვ.მ, 1200 ლარი", { intent: "rent_out", city: "Тбилиси", district: "Глдани", rooms: 2, area: 55, price: 1200, currency: "GEL" }],
  ["იყიდება ბინა ბათუმში 60000$", { intent: "sell", city: "Батуми", price: 60000 }],
  ["Сдаётся 1+1 в Исани, 550$", { intent: "rent_out", property: "apartment", rooms: 2 }],
  ["Сдаётся комната в Кутаиси 350 лари", { intent: "rent_out", property: "room", rooms: null, price: 350 }],
  ["Продаю диван, 200$", null],
  ["Продам велосипед и детскую коляску, самовывоз", null],
  ["Всем привет, как дела? Кто идёт домой?", null],
];
for (const [text, want] of cases) test(text.slice(0, 60), () => {
  const got = parseListing(text);
  if (!want) return assert.equal(got, null);
  assert.ok(got);
  for (const [k, v] of Object.entries(want)) assert.deepEqual(got[k as keyof typeof got], v, k);
});
test("город берётся из названия группы", () => assert.equal(parseListing("Сдам квартиру 500$", "Аренда Батуми")?.city, "Батуми"));
