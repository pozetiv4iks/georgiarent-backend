// Facebook и Instagram через официальный Graph API.
import { config } from "./config.ts";
import { enabledSources, getKv, setKv, touchSource } from "./db.ts";
import { ingest } from "./ingest.ts";
import { downloadPhoto, PHOTOS_PER_LISTING, photoUrl } from "./media.ts";

const BASE = "https://graph.facebook.com/v27.0";

async function graph(method: "GET" | "POST", path: string, params: Record<string, string>, token: string): Promise<any> {
  const body = new URLSearchParams(params);
  const res = await fetch(method === "GET" ? `${BASE}/${path}?${body}` : `${BASE}/${path}`, {
    method, headers: { Authorization: `Bearer ${token}` }, body: method === "POST" ? body : undefined, signal: AbortSignal.timeout(60_000),
  });
  const json: any = await res.json().catch(() => ({}));
  if (!res.ok || json.error) throw new Error(json.error?.message ?? `Graph API ответил ${res.status}`);
  return json;
}
export async function publishFacebookPage(text: string, photos: string[]): Promise<string | null> {
  if (!config.fbPageId || !config.fbPageToken) throw new Error("Заполните FB_PAGE_ID и FB_PAGE_TOKEN в переменных бэка");
  const attached: Record<string, string> = {};
  for (const [i, p] of photos.entries()) {
    const { id } = await graph("POST", `${config.fbPageId}/photos`, { url: await photoUrl(p), published: "false" }, config.fbPageToken);
    attached[`attached_media[${i}]`] = JSON.stringify({ media_fbid: id });
  }
  const { id } = await graph("POST", `${config.fbPageId}/feed`, { message: text, ...attached }, config.fbPageToken);
  return `https://www.facebook.com/${id}`;
}

async function waitReady(id: string) {
  for (let i = 0; i < 30; i++) {
    const { status_code } = await graph("GET", id, { fields: "status_code" }, config.igToken);
    if (status_code === "FINISHED") return;
    if (status_code === "ERROR" || status_code === "EXPIRED") throw new Error("Instagram не смог обработать фото");
    await new Promise((r) => setTimeout(r, 5000));
  }
  throw new Error("Instagram слишком долго обрабатывает фото");
}
export async function publishInstagram(text: string, photos: string[]): Promise<string | null> {
  if (!config.igUserId || !config.igToken) throw new Error("Заполните IG_USER_ID и IG_TOKEN в переменных бэка");
  if (!photos.length) throw new Error("Instagram не принимает посты без фото");
  if (text.length > 2200) throw new Error("Для Instagram текст должен быть не длиннее 2200 символов");
  const create = (p: Record<string, string>) => graph("POST", `${config.igUserId}/media`, p, config.igToken).then((r) => r.id as string);
  let container: string;
  if (photos.length === 1) container = await create({ image_url: await photoUrl(photos[0]!), caption: text });
  else {
    const children: string[] = [];
    for (const p of photos.slice(0, 10)) children.push(await create({ image_url: await photoUrl(p), is_carousel_item: "true" }));
    for (const id of children) await waitReady(id);
    container = await create({ media_type: "CAROUSEL", children: children.join(","), caption: text });
  }
  await waitReady(container);
  const { id } = await graph("POST", `${config.igUserId}/media_publish`, { creation_id: container }, config.igToken);
  // Пост уже вышел: сбой при получении ссылки не должен превращаться в «ошибку отправки».
  return graph("GET", id, { fields: "permalink" }, config.igToken).then((r) => r.permalink ?? null, () => null);
}

const PERIOD = 14 * 60_000;
/** Свежие посты Instagram по включённым хэштегам. Лимит Meta — 30 разных тегов за 7 дней. */
export async function collectInstagram(deadline: number) {
  if (!config.igUserId || !config.igToken) return;
  if (Date.now() - ((await getKv<number>("ig_polled")) ?? 0) < PERIOD) return;
  await setKv("ig_polled", Date.now());
  for (const s of await enabledSources("instagram")) {
    if (Date.now() > deadline) return;
    try {
      const found = await graph("GET", "ig_hashtag_search", { user_id: config.igUserId, q: s.extId }, config.igToken);
      const id = found.data?.[0]?.id as string | undefined;
      if (!id) continue;
      const { data } = await graph("GET", `${id}/recent_media`, {
        user_id: config.igUserId, fields: "id,caption,media_type,media_url,permalink,timestamp,children{media_type,media_url}", limit: "50",
      }, config.igToken);
      for (const m of [...data].reverse()) {
        if (Date.now() > deadline) return;
        if (!m.caption) continue;
        const images: string[] = (m.children?.data ?? [m]).filter((x: any) => x.media_type === "IMAGE" && x.media_url).map((x: any) => x.media_url);
        await ingest({ platform: "instagram", source: s.title, url: m.permalink, text: m.caption, postedAt: Date.parse(m.timestamp) || Date.now() },
          async () => (await Promise.all(images.slice(0, PHOTOS_PER_LISTING).map(downloadPhoto))).filter((x) => x !== null));
      }
      await touchSource(s.id);
    } catch (e) {
      console.warn(`Instagram ${s.title}:`, (e as Error).message);
    }
  }
}
