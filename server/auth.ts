import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { config } from "./config.ts";
import { saveToken, sha } from "./db.ts";

export interface User { id: number; name: string }
export const safeEqual = (a: string, b: string) => timingSafeEqual(Buffer.from(sha(a)), Buffer.from(sha(b)));

/** Проверяет подпись данных, которые Telegram передаёт мини-аппу. */
export function verifyInitData(initData: string, botToken = config.botToken, now = Date.now()): User | null {
  if (!botToken) return null;
  const p = new URLSearchParams(initData);
  const hash = p.get("hash");
  if (!hash) return null;
  p.delete("hash");
  const check = [...p].map(([k, v]) => `${k}=${v}`).sort().join("\n");
  const secret = createHmac("sha256", "WebAppData").update(botToken).digest();
  if (!safeEqual(createHmac("sha256", secret).update(check).digest("hex"), hash)) return null;
  if (now / 1000 - Number(p.get("auth_date")) > 86400) return null;
  try {
    const u = JSON.parse(p.get("user") ?? "");
    return typeof u.id === "number" ? { id: u.id, name: u.first_name || "Управляющий" } : null;
  } catch { return null; }
}

export const newToken = () => randomBytes(32).toString("base64url");
export async function createLogin(user: User) {
  const token = newToken();
  await saveToken("logins", token, user.id, user.name, 10 * 60_000);
  return token;
}
