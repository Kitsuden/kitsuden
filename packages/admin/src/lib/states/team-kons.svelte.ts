/**
 * The kons the team works in (`GET /api/team/kons`)
 * ============================================================================
 *
 * The menu and the home page used to name kon-blog. A kon now says in its kon.json that the
 * team works in it (`admin.team`, with an optional jump key and home page count), and the API
 * lists those that answer now. An editor reads this list too: /api/modules is an
 * administrator's.
 *
 * The last list seen is kept, so the menu does not move when the real one arrives.
 */
import { api } from "$lib/api";

export interface TeamKon {
  key: string;
  name: string;
  icon: string;
  jump?: string;
  count?: { path: string; label: string | Record<string, string> };
}

const KEY = "kitsuden-team-kons";

function cached(): TeamKon[] {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(list)
      ? list.filter((k) => k && typeof k.key === "string" && typeof k.name === "string")
      : [];
  } catch {
    return [];
  }
}

/** A count's label in the panel's language: that language, else English, else any. */
export function countLabel(label: string | Record<string, string>, language: string): string {
  if (typeof label === "string") return label;
  return label[language] ?? label.en ?? Object.values(label)[0] ?? "";
}

function createTeamKons() {
  let list = $state<TeamKon[]>(typeof localStorage === "undefined" ? [] : cached());
  let pending: Promise<TeamKon[]> | null = null;

  return {
    get list(): TeamKon[] {
      return list;
    },
    /** Asks the API once per page load; an API without the route leaves the list empty. */
    load(): Promise<TeamKon[]> {
      pending ??= api
        .get<{ kons?: TeamKon[] }>("/api/team/kons")
        .then((r) => {
          list = Array.isArray(r.kons) ? r.kons : [];
          try {
            localStorage.setItem(KEY, JSON.stringify(list));
          } catch {
            /* no storage: the next visit waits for the API again */
          }
          return list;
        })
        .catch(() => list);
      return pending;
    },
  };
}

export const teamKons = createTeamKons();
