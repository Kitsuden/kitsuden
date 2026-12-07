/**
 * What a kon asks of the core's HTTP layer, from its kon.json (`http`)
 * ============================================================================
 *
 * The core used to name the kons of Kitsuden/kitsuden-kons in its own lists: the role gates in
 * `middleware/auth-guard.ts` (`/api/crm` for staff, `/api/blog` writes for staff…) and the
 * prefixes that apply their own body limit in `lib/body-limit.ts` (`/api/dms`, `/api/vlkr`…).
 * A kon that changed had to wait for a core release, and the core knew kons it does not ship.
 * Now the kon declares them and the core applies them:
 *
 *     "http": {
 *       "gates": [
 *         { "path": "/source", "role": "staff", "withoutKonScope": true },
 *         { "path": "/", "methods": ["POST", "PUT", "PATCH", "DELETE"], "role": "staff" }
 *       ],
 *       "ownBodyLimit": ["/media"]
 *     }
 *
 * ── WHY kon.json AND NOT THE CODE ──────────────────────────────────────────
 *
 * A kon activated without a restart is reserved at startup and imported on its first request
 * (lib/deferred-kons.ts). The gates run BEFORE that import: declared in the code, the first
 * request would pass with no gate. kon.json is read at startup for every kon on disk.
 *
 * ── WHAT A KON CAN DO WITH IT ──────────────────────────────────────────────
 *
 * Only under its own mount (and its former paths): every `path` is relative to it, so a kon
 * cannot gate, or open, anything of the core or of another kon. A gate only closes: a route
 * with no gate is open to whatever the kon's own authorization allows. `agentScope` may only be
 * `content:edit`, the core's scope for editorial writes (`SCOPE_CONTENT`). A declaration that
 * does not validate stops the kon from mounting: running a kon without the gates it asked for
 * would be the failure this prevents.
 *
 * ── ORDER ──────────────────────────────────────────────────────────────────
 *
 * The first rule that matches wins, as in the core's list: a kon lists its narrow rules before
 * its broad ones. Kon rules go after the core's.
 */
import { ADMIN_ONLY_ROUTES, SCOPE_CONTENT, type GateRule } from "../middleware/auth-guard";

import { registerOwnLimit } from "./body-limit";
import { konMountPathProblem } from "./installed-kons";
import { LEGACY_KON_HTTP, warnLegacyKonDeclaration } from "./kon-legacy-declarations";

export interface KonGateDeclaration {
  /** Relative to the kon's mount: `/` is the whole kon, `/source` covers `/source` and below. */
  path: string;
  /** Empty = all methods. */
  methods?: string[];
  /** A regular expression (starting with `^`) the path relative to the mount must also match. */
  pattern?: string;
  /** `admin` by default; `staff` = admin or editor; `session` = any account (the kon decides). */
  role?: "admin" | "staff" | "session";
  /** An agent with this scope passes too. Only `content:edit`. */
  agentScope?: string;
  /** `true`: the scope of the whole kon (`<kon>:*`) does not open this rule. */
  withoutKonScope?: boolean;
}

export interface KonHttpDeclaration {
  gates?: KonGateDeclaration[];
  /** Paths, relative to the mount, where the kon applies its own body limit. */
  ownBodyLimit?: string[];
}

const RELATIVE_PATH = /^\/(?:[a-z0-9-]+(?:\/[a-z0-9-]+)*)?$/;
const METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]);
const ROLES = new Set(["admin", "staff", "session"]);
const GATE_KEYS = new Set(["path", "methods", "pattern", "role", "agentScope", "withoutKonScope"]);
const MAX_GATES = 50;

/** Why a kon's `http` section cannot be applied, or `null`. */
export function konHttpProblem(konId: string, http: unknown): string | null {
  if (http === undefined || http === null) return null;
  const where = `${konId}: kon.json http`;
  if (typeof http !== "object" || Array.isArray(http)) return `${where} must be an object`;
  const { gates, ownBodyLimit, ...rest } = http as Record<string, unknown>;
  const unknownKeys = Object.keys(rest);
  if (unknownKeys.length) return `${where} has unknown keys: ${unknownKeys.join(", ")}`;

  if (gates !== undefined) {
    if (!Array.isArray(gates) || gates.length > MAX_GATES) {
      return `${where}.gates must be a list of at most ${MAX_GATES} rules`;
    }
    for (const [i, g] of gates.entries()) {
      const at = `${where}.gates[${i}]`;
      if (!g || typeof g !== "object" || Array.isArray(g)) return `${at} must be an object`;
      const rule = g as Record<string, unknown>;
      const extra = Object.keys(rule).filter((k) => !GATE_KEYS.has(k));
      if (extra.length) return `${at} has unknown keys: ${extra.join(", ")}`;
      if (typeof rule.path !== "string" || !RELATIVE_PATH.test(rule.path)) {
        return `${at}.path must be a path relative to the kon's mount: '/' or '/a/b'`;
      }
      if (
        rule.methods !== undefined &&
        (!Array.isArray(rule.methods) ||
          rule.methods.length === 0 ||
          rule.methods.some((m) => typeof m !== "string" || !METHODS.has(m)))
      ) {
        return `${at}.methods must list HTTP methods in capitals: ${[...METHODS].join(", ")}`;
      }
      if (rule.pattern !== undefined) {
        if (typeof rule.pattern !== "string" || !rule.pattern.startsWith("^")) {
          return `${at}.pattern must be a regular expression that starts with '^'`;
        }
        if (rule.pattern.length > 300) return `${at}.pattern is longer than 300 characters`;
        try {
          new RegExp(rule.pattern);
        } catch {
          return `${at}.pattern is not a valid regular expression`;
        }
      }
      if (rule.role !== undefined && !ROLES.has(rule.role as string)) {
        return `${at}.role must be admin, staff or session`;
      }
      if (rule.agentScope !== undefined && rule.agentScope !== SCOPE_CONTENT) {
        return `${at}.agentScope may only be '${SCOPE_CONTENT}'`;
      }
      if (rule.withoutKonScope !== undefined && typeof rule.withoutKonScope !== "boolean") {
        return `${at}.withoutKonScope must be true or false`;
      }
    }
  }

  if (ownBodyLimit !== undefined) {
    if (
      !Array.isArray(ownBodyLimit) ||
      ownBodyLimit.length > MAX_GATES ||
      ownBodyLimit.some((p) => typeof p !== "string" || !RELATIVE_PATH.test(p))
    ) {
      return `${where}.ownBodyLimit must list paths relative to the kon's mount: '/' or '/media'`;
    }
  }
  return null;
}

function under(mount: string, path: string): string {
  const base = mount.replace(/\/+$/, "");
  return path === "/" ? base : `${base}${path}`;
}

/** The gate rules a kon's declaration gives at one mount (exported for the tests and the matrix). */
export function konGateRules(
  konId: string,
  mount: string,
  gates: readonly KonGateDeclaration[]
): GateRule[] {
  const base = mount.replace(/\/+$/, "");
  return gates.map((g) => ({
    prefix: under(base, g.path),
    ...(g.methods ? { methods: [...g.methods] } : {}),
    ...(g.pattern ? { pattern: new RegExp(g.pattern), mount: base } : {}),
    ...(g.role ? { role: g.role } : {}),
    ...(g.agentScope ? { agentScope: g.agentScope } : {}),
    ...(g.withoutKonScope ? { withoutKonScope: true } : {}),
    konId,
  }));
}

/**
 * Applies a kon's `http` section at each of its mounts (current, former, or the candidates of a
 * kon reserved for hot activation). Registering the same kon again replaces its rules. Throws
 * when the declaration does not validate, or when a mount is not `/api/<segment>…`
 * (`konMountPathProblem`): `/api` with `ownBodyLimit: ["/"]` would lift the body limit of the
 * whole API, and a gate there would close the core's routes. The caller does not mount the kon.
 *
 * A kon whose kon.json has no `http` gets what the core held for it before kons declared it
 * (lib/kon-legacy-declarations.ts), so a new core with an old kon does not open its routes.
 */
export function registerKonHttp(konId: string, mounts: readonly string[], http: unknown): void {
  for (const mount of mounts) {
    const mountProblem = konMountPathProblem(konId, mount);
    if (mountProblem) throw new Error(mountProblem);
  }
  if (http === undefined && LEGACY_KON_HTTP[konId]) {
    warnLegacyKonDeclaration(konId, "http in its kon.json");
    http = LEGACY_KON_HTTP[konId];
  }
  const problem = konHttpProblem(konId, http);
  if (problem) throw new Error(problem);
  forgetKonHttp(konId);
  const declaration = (http ?? {}) as KonHttpDeclaration;
  for (const mount of mounts) {
    if (declaration.gates?.length) {
      ADMIN_ONLY_ROUTES.push(...konGateRules(konId, mount, declaration.gates));
    }
    for (const path of declaration.ownBodyLimit ?? []) registerOwnLimit(under(mount, path));
  }
}

/** Removes the gate rules a kon declared (tests, or registering it again). */
export function forgetKonHttp(konId: string): void {
  for (let i = ADMIN_ONLY_ROUTES.length - 1; i >= 0; i--) {
    if (ADMIN_ONLY_ROUTES[i]!.konId === konId) ADMIN_ONLY_ROUTES.splice(i, 1);
  }
}
