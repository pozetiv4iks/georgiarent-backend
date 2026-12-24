import { config } from "./config.ts";
import { photoUrl } from "./media.ts";

async function call(method: string, body: object): Promise<any> {
  const res = await fetch(`https://chatapi.viber.com/pa/${method}`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ auth_token: config.viberToken, ...body }), signal: AbortSignal.timeout(60_000),
  });
  const json: any = await res.json();
  if (json.status !== 0) throw new Error(`Viber: ${json.status_message ?? res.status}`);
  return json;
}

let from = "";
async function sender() {
  if (from) return from;
  // Viber принимает посты в канал только после установки вебхука.
  if (!config.backendUrl.startsWith("https://")) throw new Error("Для Viber нужен адрес бэка с https (BACKEND_URL)");
  await call("set_webhook", { url: `${config.backendUrl}/api/viber/webhook` });
  const info = await call("get_account_info", {});
  from = info.members?.find((m: any) => m.role === "superadmin")?.id ?? "";
  if (!from) throw new Error("Viber: не найден суперадмин канала");
  return from;
}

export async function publishViber(text: string, photos: string[]): Promise<null> {
  if (!config.viberToken) throw new Error("Заполните VIBER_TOKEN в переменных бэка");
  if (text.length > 7000) throw new Error("Для Viber текст должен быть не длиннее 7000 символов");
  const id = await sender();
  const captioned = photos.length > 0 && text.length <= 768;
  for (const [i, p] of photos.entries()) await call("post", { from: id, type: "picture", media: await photoUrl(p), text: i === 0 && captioned ? text : "" });
  if (!captioned) await call("post", { from: id, type: "text", text });
  return null;
}
