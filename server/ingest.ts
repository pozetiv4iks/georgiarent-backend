import type { Listing } from "../shared/types.ts";
import { understand } from "./ai.ts";
import { addListing, getListing, noteRepeat, type Incoming } from "./db.ts";
import { removePhotos } from "./media.ts";

type Listener = (l: Listing) => Promise<void>;
const listeners: Listener[] = [];
export const onListing = (fn: Listener) => { listeners.push(fn); };

export type IngestResult = { status: "added" | "repeat"; listing: Listing } | { status: "ignored" };

export async function ingest(m: Incoming, loadPhotos: () => Promise<string[]>, opts: { silent?: boolean } = {}): Promise<IngestResult> {
  const text = m.text.replaceAll("\0", "").trim().slice(0, 8000);
  if (text.length < 12) return { status: "ignored" };
  const msg = { ...m, text };
  const seen = await noteRepeat(msg);
  if (seen) return { status: "repeat", listing: (await getListing(seen))! };
  const parsed = await understand(text, m.source);
  if (!parsed) return { status: "ignored" };
  const photos = await loadPhotos();
  const { id, repeat } = await addListing(msg, parsed, photos);
  if (repeat) await removePhotos(photos);
  const listing = (await getListing(id))!;
  if (!repeat && !opts.silent) for (const fn of listeners) await fn(listing).catch((e) => console.warn("Уведомление:", (e as Error).message));
  return { status: repeat ? "repeat" : "added", listing };
}
