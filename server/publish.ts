import { publishAsBot } from "./bot.ts";
import { claimDelivery, finishDelivery } from "./db.ts";
import { publishFacebookPage, publishInstagram } from "./graph.ts";
import { accountWork } from "./telegram.ts";
import { publishViber } from "./viber.ts";

/** Отправляет всё, чему пришёл срок, кроме постов от имени аккаунта Telegram. */
export async function deliverDue(deadline: number) {
  while (Date.now() < deadline) {
    const d = await claimDelivery(false);
    if (!d) return;
    if (d.kind === "manual") { await finishDelivery(d.id, "manual"); continue; }
    let url: string | null;
    try {
      url = d.kind === "telegram_bot" ? await publishAsBot(d.address, d.text, d.photos)
        : d.kind === "viber_channel" ? await publishViber(d.text, d.photos)
        : d.kind === "facebook_page" ? await publishFacebookPage(d.text, d.photos)
        : await publishInstagram(d.text, d.photos);
    } catch (e) {
      await finishDelivery(d.id, "error", { error: (e as Error).message.slice(0, 300) });
      continue;
    }
    await finishDelivery(d.id, "done", { url });
  }
}
/** Сразу после нажатия «Опубликовать», не дожидаясь расписания. */
export async function publishNow() {
  const deadline = Date.now() + 240_000;
  await Promise.all([deliverDue(deadline), accountWork(deadline, 20_000)]);
}
