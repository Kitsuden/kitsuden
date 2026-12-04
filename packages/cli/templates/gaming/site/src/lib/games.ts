/** The game catalogue, from kon-games (`/api/games`): only published games are public. */
import type { KitsudenClient } from "./kitsuden";

export interface Game {
  id: string;
  slug: string;
  title: string;
  subtitle?: string | null;
  excerpt?: string | null;
  developer?: string | null;
  releaseDate?: string | null;
}

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** `null` when kon-games is not on in the API. */
export async function listGames(api: KitsudenClient): Promise<Game[] | null> {
  const data = await api.json<{ docs?: Game[] }>(
    "/api/games?limit=60&sort=title&includeMedia=false"
  );
  return Array.isArray(data?.docs) ? data.docs : null;
}

export async function getGame(api: KitsudenClient, slug: string): Promise<Game | null> {
  if (!SLUG.test(slug) || slug.length > 200) return null;
  const game = await api.json<Game>(`/api/games/slug/${slug}`);
  return game && typeof game.id === "string" ? game : null;
}
