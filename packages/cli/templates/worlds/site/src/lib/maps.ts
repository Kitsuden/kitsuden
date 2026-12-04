/** Interactive maps, from kon-maps (`/api/maps`): coordinates are normalized to [0..1]. */
import type { KitsudenClient } from "./kitsuden";
import { safeHref } from "./text";

export interface MapSummary {
  id: string;
  slug: string;
  name: string;
}

export interface GameMap {
  data: {
    slug: string;
    name: string;
    definition: { imageUrl: string; aspectRatio: number; layers: { id: string; name: string }[] };
  };
  categories: { categoryId: string; name: string; color: string }[];
  markers: {
    id: string;
    layerId: string;
    categoryId: string;
    x: number;
    y: number;
    title: string;
    body?: string | null;
  }[];
}

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export async function listMaps(api: KitsudenClient): Promise<MapSummary[]> {
  const data = await api.json<{ data?: MapSummary[] }>("/api/maps/maps");
  return Array.isArray(data?.data) ? data.data : [];
}

export async function getMap(api: KitsudenClient, slug: string): Promise<GameMap | null> {
  if (!SLUG.test(slug)) return null;
  const map = await api.json<GameMap>(`/api/maps/maps/${slug}`);
  return map?.data?.definition ? map : null;
}

/** The image as a link this site may show, or `null`. */
export const mapImage = (map: GameMap): string | null => safeHref(map.data.definition.imageUrl);

/** A coordinate in [0..1] as a CSS percentage; anything else is pinned to the edge. */
export const percent = (v: number): string => `${Math.min(Math.max(Number(v) || 0, 0), 1) * 100}%`;
