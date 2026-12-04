/**
 * Structured lore, from kon-lore (`/api/lore`): typed entities, their relations and a timeline
 * on the world's own calendar. Every read is public. A `null` means kon-lore is not on (or the
 * world, entity or page does not exist); an API that cannot answer throws, as everywhere else.
 */
import type { KitsudenClient } from "./kitsuden";

export interface EntityRef {
  id: string;
  slug: string;
  name: string;
  type: string;
}

export interface Era {
  slug: string;
  name: string;
  abbreviation: string | null;
  startYear: number;
  endYear: number | null;
}

export interface LoreWorld {
  id: string;
  slug: string;
  name: string;
  description: string;
  calendar?: { months: { name: string; days: number }[]; weekdays: string[]; eras: Era[] };
}

export interface LoreEntity extends EntityRef {
  summary: string;
  fields: Record<string, unknown>;
  /** The kon-wiki page it points at; `missing` when that page was deleted. */
  wikiPage: { id: string; wiki?: string; slug?: string; title?: string; missing?: boolean } | null;
  /** The kon-maps marker it points at; `missing` when that marker was deleted. */
  mapMarker: { id: string; map?: string; title?: string; missing?: boolean } | null;
}

export interface Relation {
  id: string;
  type: string;
  direction: "out" | "in";
  /** Already read from this entity: "parent of" for an incoming "child of". */
  label: string;
  entity: EntityRef;
  note: string;
}

export interface LoreDate {
  year: number;
  month: number | null;
  day: number | null;
  era: { slug: string; name: string; abbreviation: string | null } | null;
  eraYear: number;
  monthName: string | null;
  /** "4 Frostfall, 287 AT", or "year -40" outside every era. */
  label: string;
}

export interface LoreEvent {
  id: string;
  title: string;
  summary: string;
  start: LoreDate;
  end: LoreDate | null;
  entity: EntityRef | null;
  entities: (EntityRef & { role: string })[];
}

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const isLoreSlug = (v: unknown): v is string =>
  typeof v === "string" && v.length <= 80 && SLUG.test(v);

/** The worlds, or `null` when kon-lore is not on. */
export async function listWorlds(api: KitsudenClient): Promise<LoreWorld[] | null> {
  const data = await api.json<{ docs?: LoreWorld[] }>("/api/lore/worlds");
  return Array.isArray(data?.docs) ? data.docs : null;
}

/** The lore world to show: the one that shares the wiki's slug, else the first. */
export async function pickWorld(api: KitsudenClient, wikiSlug?: string): Promise<LoreWorld | null> {
  const worlds = await listWorlds(api);
  return worlds?.find((w) => w.slug === wikiSlug) ?? worlds?.[0] ?? null;
}

export async function getWorld(api: KitsudenClient, world: string): Promise<LoreWorld | null> {
  if (!isLoreSlug(world)) return null;
  const data = await api.json<{ data?: LoreWorld }>(`/api/lore/worlds/${world}`);
  return data?.data ?? null;
}

export async function listEntities(api: KitsudenClient, world: string): Promise<LoreEntity[]> {
  if (!isLoreSlug(world)) return [];
  const data = await api.json<{ docs?: LoreEntity[] }>(
    `/api/lore/worlds/${world}/entities?limit=200`
  );
  return Array.isArray(data?.docs) ? data.docs : [];
}

export async function getEntity(
  api: KitsudenClient,
  world: string,
  slug: string
): Promise<{ data: LoreEntity; relations: Relation[] } | null> {
  if (!isLoreSlug(world) || !isLoreSlug(slug)) return null;
  const data = await api.json<{ data?: LoreEntity; relations?: Relation[] }>(
    `/api/lore/worlds/${world}/entities/${slug}`
  );
  return data?.data
    ? { data: data.data, relations: Array.isArray(data.relations) ? data.relations : [] }
    : null;
}

/** Events in calendar order; `entity` keeps those that name it or are told by it. */
export async function listTimeline(
  api: KitsudenClient,
  world: string,
  entity?: string
): Promise<LoreEvent[]> {
  if (!isLoreSlug(world) || (entity !== undefined && !isLoreSlug(entity))) return [];
  const query = new URLSearchParams({ limit: "500" });
  if (entity) query.set("entity", entity);
  const data = await api.json<{ docs?: LoreEvent[] }>(
    `/api/lore/worlds/${world}/timeline?${query}`
  );
  return Array.isArray(data?.docs) ? data.docs : [];
}

export const TYPE_LABELS: Record<string, string> = {
  character: "Characters",
  place: "Places",
  faction: "Factions",
  item: "Items",
  event: "Events",
};

const words = (key: string) => key.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

/** An entity's fields as label and text rows, its `custom` fields after the typed ones. */
export function fieldRows(fields: Record<string, unknown>): { label: string; value: string }[] {
  const rows: { label: string; value: string }[] = [];
  const add = (key: string, value: unknown) => {
    const text = Array.isArray(value)
      ? value.map(String).join(", ")
      : value === null || value === undefined
        ? ""
        : String(value);
    if (text) rows.push({ label: words(key), value: text });
  };
  for (const [key, value] of Object.entries(fields ?? {})) {
    if (key === "custom") continue;
    add(key, typeof value === "number" ? value.toLocaleString("en") : value);
  }
  const custom = fields?.custom;
  if (custom && typeof custom === "object")
    for (const [key, value] of Object.entries(custom)) add(key, value);
  return rows;
}

/** "4 Frostfall, 287 AT" or "4 Frostfall, 287 AT – 12 Deepwinter, 287 AT". */
export const when = (e: LoreEvent): string =>
  e.end ? `${e.start.label} – ${e.end.label}` : e.start.label;
