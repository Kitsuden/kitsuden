/**
 * GET /api/team/kons — the kons the team works in, as their kon.json describes them
 * ============================================================================
 *
 * The panel's menu and home page used to name kon-blog: a "Blog" entry with its jump key, and a
 * "Posts" count. The core names no kon from outside the core now, so a kon says in kon.json
 * that the team (administrators and editors) works in it:
 *
 *   "admin": {
 *     "team": true,                       its screen is in the editors' menu too
 *     "jump": "b",                        optional: `g` + b jumps to it
 *     "count": {                          optional: a tile on the home page
 *       "path": "/posts/count",           a GET under the kon's own mount answering { count }
 *       "label": { "en": "Posts", "es": "Entradas" }
 *     }
 *   }
 *
 * An editor cannot read /api/modules (administrators only), so this is the list the panel draws
 * the team's kons from. It answers only kons that are installed AND respond now, with nothing a
 * kon.json did not say: name, icon, jump key and the count's path, which must stay under the
 * kon's own mount.
 *
 * A core SDK operation (`kon-team-kons`), outside MCP: it is the panel's, an agent has
 * `GET /api/llms.txt` and the kons' own operations.
 */

import { defineOperation } from "@kitsuden/shared";
import type { MiddlewareHandler } from "hono";
import { z } from "zod";

import { operationsRouter, type AnyOperation } from "../../../../packages/engine/src/operations";
import { registerCoreOperations } from "../lib/core-operations";
import { listInstalledKons, type InstalledKon } from "../lib/installed-kons";
import { konMountPath } from "../lib/kon-routes";
import { optionalAuth, requireAuth } from "../middleware/auth";
import { requireStaff } from "../middleware/auth-guard";

import { konAvailable } from "./version";

const JUMP = /^[a-z]$/;
const COUNT_PATH = /^\/[a-z0-9_-]+(\/[a-z0-9_-]+){0,5}$/;
const MOUNT = /^\/api\/[a-z0-9][a-z0-9_-]*(\/[a-z0-9][a-z0-9_-]*)*$/;
const LANG = /^[a-z]{2}(-[A-Z]{2})?$/;

const Label = z.union([z.string(), z.record(z.string(), z.string())]);
const TeamKon = z.object({
  key: z.string(),
  name: z.string(),
  icon: z.string(),
  jump: z.string().optional(),
  count: z.object({ path: z.string(), label: Label }).optional(),
});
export type TeamKon = z.infer<typeof TeamKon>;

function text(value: unknown, max: number): string | undefined {
  return typeof value === "string" && value.trim() && value.length <= max
    ? value.trim()
    : undefined;
}

/** A label as kon.json gives it: a string, or one string per language. */
function label(value: unknown): string | Record<string, string> | undefined {
  const plain = text(value, 60);
  if (plain) return plain;
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const out: Record<string, string> = {};
  for (const [lang, v] of Object.entries(value as Record<string, unknown>)) {
    const s = text(v, 60);
    if (LANG.test(lang) && s) out[lang] = s;
  }
  return Object.keys(out).length ? out : undefined;
}

/** What the team list says of one installed kon, or `null` when it does not declare `admin.team`. */
/**
 * `mountedAt` says where the loader mounted the kon: the count is a GET under that mount, never
 * under a path the kon.json names (a kon could point the panel at any route), and there is none
 * when the kon is not mounted.
 */
export function teamKonOf(
  kon: InstalledKon,
  mountedAt: (konId: string) => string | null = konMountPath
): TeamKon | null {
  const manifest = kon.manifest as Record<string, unknown> | null;
  const admin = manifest?.admin as Record<string, unknown> | undefined;
  if (!manifest || !admin || admin.team !== true) return null;
  const short = kon.id.replace(/^kon-/, "");
  const mounted = mountedAt(kon.id);
  const mount = mounted && MOUNT.test(mounted) ? mounted : null;
  const entry: TeamKon = {
    key: kon.id,
    name: text(admin.title, 60) ?? text(manifest.name, 60) ?? short,
    icon: text(admin.icon, 40) ?? text(manifest.icon, 40) ?? "PackageOpen",
  };
  if (typeof admin.jump === "string" && JUMP.test(admin.jump)) entry.jump = admin.jump;
  const count = admin.count as { path?: unknown; label?: unknown } | undefined;
  const countLabel = label(count?.label);
  if (
    mount &&
    count &&
    typeof count.path === "string" &&
    COUNT_PATH.test(count.path) &&
    countLabel
  ) {
    entry.count = { path: `${mount}${count.path}`, label: countLabel };
  }
  return entry;
}

/** The team's kons: installed, declaring `admin.team`, and answering now. */
export async function teamKons(
  kons: readonly InstalledKon[] = listInstalledKons(),
  available: (konId: string) => boolean | Promise<boolean> = konAvailable
): Promise<TeamKon[]> {
  const out: TeamKon[] = [];
  for (const kon of kons) {
    const entry = teamKonOf(kon);
    if (entry && (await available(kon.id))) out.push(entry);
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export const teamKonOperations: AnyOperation[] = [
  defineOperation({
    access: "session",
    permission: { roles: ["admin", "editor"] },
    before: [requireStaff as unknown as MiddlewareHandler],
    mcp: {
      exclude:
        "The panel's menu and home page: an agent finds the kons in GET /api/llms.txt and calls their own operations.",
    },
    tags: ["kons"],
    id: "team-kons",
    method: "GET",
    route: "/kons",
    summary: "The kons the team works in",
    description:
      "Installed kons that answer now and declare `admin.team` in kon.json: name, icon, the panel's jump key and the home page count they offer.",
    output: { schema: z.object({ kons: z.array(TeamKon) }) },
    handle: async () => ({ kons: await teamKons() }),
  }),
];

export const teamKonsKon = {
  id: "kon-team-kons",
  name: "Team kons",
  version: "1.0.0",
  mountPath: "/api/team",
  operations: teamKonOperations,
};

registerCoreOperations({
  konId: "kon-team-kons",
  mountPath: "/api/team",
  description: "The kons the team (administrators and editors) works in, for the panel.",
  operations: teamKonOperations,
});

const context = { auth: { requireAuth, optionalAuth } } as never;
export const teamKonsRoutes = operationsRouter("kon-team-kons", teamKonOperations, context);
