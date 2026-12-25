export const INTENTS = ["rent_out", "rent_want", "sell", "buy"] as const;
export type Intent = (typeof INTENTS)[number];

export const PLATFORMS = ["telegram", "whatsapp", "viber", "facebook", "instagram"] as const;
export type Platform = (typeof PLATFORMS)[number];

export const PROPERTIES = ["apartment", "house", "room", "commercial", "land"] as const;
export type Property = (typeof PROPERTIES)[number];

export type Currency = "USD" | "GEL" | "EUR";
export type ListingStatus = "new" | "work" | "closed";

export interface Parsed {
  intent: Intent;
  property: Property;
  city: string | null;
  district: string | null;
  /** 0 — студия */
  rooms: number | null;
  area: number | null;
  floor: string | null;
  price: number | null;
  currency: Currency | null;
  contact: string | null;
}

export interface Listing extends Parsed {
  id: number;
  platform: Platform;
  source: string;
  author: string | null;
  authorUrl: string | null;
  url: string | null;
  text: string;
  photos: string[];
  status: ListingStatus;
  fav: boolean;
  postedAt: number;
  /** Сколько раз это же объявление встретилось в других местах */
  repeats: number;
}

export interface Sighting { platform: Platform; source: string; url: string | null; at: number }
export interface ListingDetail extends Listing { sightings: Sighting[]; matches: Listing[] }

export interface Source {
  id: number;
  platform: Platform;
  extId: string;
  title: string;
  enabled: boolean;
  lastAt: number | null;
  count: number;
}

export const TARGET_KINDS = ["telegram_bot", "telegram_account", "viber_channel", "facebook_page", "instagram", "manual"] as const;
export type TargetKind = (typeof TARGET_KINDS)[number];

export interface Target {
  id: number;
  kind: TargetKind;
  /** Площадка для ручных целей; для остальных следует из kind */
  platform: Platform;
  address: string;
  title: string;
  enabled: boolean;
}

export type DeliveryStatus = "pending" | "sending" | "done" | "error" | "manual";
export interface Delivery {
  id: number;
  targetId: number;
  title: string;
  platform: Platform;
  kind: TargetKind;
  address: string;
  status: DeliveryStatus;
  error: string | null;
  url: string | null;
}
export interface Post {
  id: number;
  text: string;
  photos: string[];
  scheduledAt: number;
  createdAt: number;
  deliveries: Delivery[];
}

export interface Settings {
  notify: boolean;
  notifyIntents: Intent[];
  notifyCity: string;
  notifyMaxUsd: number | null;
  gelRate: number;
  eurRate: number;
}

export interface Connections {
  bot: boolean;
  telegramAccount: boolean;
  viber: boolean;
  facebook: boolean;
  instagram: boolean;
  ai: boolean;
  ingest: boolean;
  publicUrl: boolean;
}

/** Кому владелец открыл доступ. userId пуст, пока добавленный по @имени не зашёл. */
export interface Member { id: number; userId: number | null; username: string | null; name: string | null }
export interface Me {
  name: string;
  owner: boolean;
  demo: boolean;
  settings: Settings;
  connections: Connections;
  stats: { today: number; total: number; sources: number; byIntent: Record<Intent, number> };
  cities: string[];
}
