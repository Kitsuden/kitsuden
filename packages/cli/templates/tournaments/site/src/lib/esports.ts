/**
 * Tournaments and brackets, from kon-esports (`/api/esports`).
 *
 * The bracket comes whole and already named: kon-esports rebuilds it from the
 * participants' seeds and the reported sets, and maps each participant id to a name.
 */
import type { KitsudenClient } from "./kitsuden";

export interface Tournament {
  id: string;
  title: string;
  gameId: string;
  status: "Draft" | "Open" | "InProgress" | "Completed";
  bracketFormat: string;
  participantCount: number;
  maxParticipants: number;
}

export interface BracketMatch {
  id: string;
  side: "winners" | "losers" | "grand_final";
  round: number;
  order: number;
  participants: [string | null, string | null];
  winnerId: string | null;
  status: string;
}

export interface Bracket {
  format: string;
  championId: string | null;
  names: Record<string, { name: string; country: string | null }>;
  winners: BracketMatch[];
  losers: BracketMatch[];
  grandFinal: BracketMatch[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `null` when kon-esports is not on in the API. Drafts are never public. */
export async function listTournaments(api: KitsudenClient): Promise<Tournament[] | null> {
  const data = await api.json<Tournament[]>("/api/esports/tournaments?limit=20");
  return Array.isArray(data) ? data : null;
}

/** `null` for a tournament with no elimination bracket yet (or swiss, round robin). */
export async function getBracket(api: KitsudenClient, id: string): Promise<Bracket | null> {
  if (!UUID.test(id)) return null;
  const data = await api.json<Bracket>(`/api/esports/matches/tournament/${id}/bracket`);
  return data && Array.isArray(data.winners) ? data : null;
}

export async function gameTitle(api: KitsudenClient, gameId: string): Promise<string | null> {
  if (!UUID.test(gameId)) return null;
  const game = await api.json<{ title?: string }>(`/api/games/${gameId}`);
  return typeof game?.title === "string" ? game.title : null;
}

/** Sets by round, in order, for drawing columns. */
export function rounds(matches: BracketMatch[]): BracketMatch[][] {
  const by = new Map<number, BracketMatch[]>();
  for (const m of matches) by.set(m.round, [...(by.get(m.round) ?? []), m]);
  return [...by.entries()]
    .sort(([a], [b]) => a - b)
    .map(([, list]) => list.sort((a, b) => a.order - b.order));
}

export const STATUS_LABEL: Record<Tournament["status"], string> = {
  Draft: "Draft",
  Open: "Registration open",
  InProgress: "In progress",
  Completed: "Finished",
};
