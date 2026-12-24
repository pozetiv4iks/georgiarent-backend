import { waitUntil } from "@vercel/functions";
import { config } from "./config.ts";

/** Работа после ответа. Без waitUntil Vercel остановит функцию, как только ответ уйдёт. */
export function background(name: string, work: () => Promise<unknown>) {
  const p = work().catch((e) => console.error(`${name}:`, (e as Error).message));
  if (config.cloud) waitUntil(p);
}
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
