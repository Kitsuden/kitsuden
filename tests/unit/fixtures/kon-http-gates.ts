/**
 * The `http.gates` the kons of Kitsuden/kitsuden-kons declare in their kon.json, as of 2026-12-07.
 * Until that day the core held these rules in `ADMIN_ONLY_ROUTES` (middleware/auth-guard.ts); the
 * gate tests register them through `registerKonHttp`, the way the loader does, so they keep
 * checking the same behaviour. The kons repository has a guard that its kon.json files say the same.
 */
import { registerKonHttp, type KonGateDeclaration } from "../../../apps/api/src/lib/kon-http";

const WRITE = ["POST", "PUT", "PATCH", "DELETE"];

export const KON_HTTP_GATES: Record<string, { mount: string; gates: KonGateDeclaration[] }> = {
  "kon-blog": {
    mount: "/api/blog",
    gates: [
      // Returns the whole source row of ANY table: `blog:*` is the blog, not the database.
      { path: "/source", role: "staff", withoutKonScope: true },
      { path: "/", methods: WRITE, role: "staff" },
    ],
  },
  "kon-games": {
    mount: "/api/games",
    gates: [
      {
        path: "/",
        methods: ["PATCH"],
        pattern: "^/[^/]+/blocks/[^/]+/editorial/?$",
        role: "staff",
        agentScope: "content:edit",
      },
      {
        path: "/",
        methods: ["PUT"],
        pattern: "^/[^/]+/blocks/order/?$",
        role: "staff",
        agentScope: "content:edit",
      },
      { path: "/", methods: WRITE, role: "staff" },
    ],
  },
  "kon-streamers": {
    mount: "/api/streamers",
    gates: [{ path: "/", methods: WRITE, role: "staff" }],
  },
  "kon-esports": {
    mount: "/api/esports",
    gates: [{ path: "/pro-matches", methods: WRITE, role: "staff" }],
  },
  "kon-cardsim": {
    mount: "/api/cardsim",
    gates: [
      {
        path: "/games",
        methods: WRITE,
        pattern: "^/games(/[^/]+/(cards|sync-catalog))?/?$",
        role: "staff",
      },
    ],
  },
  "kon-autobattler": {
    mount: "/api/autobattler",
    gates: [{ path: "/sets/import", role: "staff" }],
  },
  "kon-crm": {
    mount: "/api/crm",
    gates: [{ path: "/", role: "staff", pattern: "^/(?!public(/|$))" }],
  },
  "kon-directory": { mount: "/api/directory", gates: [{ path: "/", role: "session" }] },
  "kon-booking": { mount: "/api/booking", gates: [{ path: "/", role: "session" }] },
  "kon-dms": {
    mount: "/api/dms",
    gates: [{ path: "/", pattern: "^/(versions/[^/]+/files|files/[^/]+/download)/?$" }],
  },
};

/** Registers every kon's gates, as the loader does when it mounts them. */
export function registerKonHttpGates(): void {
  for (const [konId, { mount, gates }] of Object.entries(KON_HTTP_GATES)) {
    registerKonHttp(konId, [mount], { gates });
  }
}
