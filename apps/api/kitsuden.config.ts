// @ts-nocheck
/**
 * Kitsuden — Central Configuration
 *
 * ── WHAT THIS FILE DECIDES (and what it does not) ──────────────────────────
 *
 * The kons are no longer part of the core: they live in the `kitsuden-kons` repo and are
 * INSTALLED with `kitsuden kon add <name>`, which declares them in
 * `kitsuden.kons.json` (project root). `KITSUDEN_KONS` in the environment adds
 * more (see `src/lib/installed-kons.ts`). This file does NOT walk any
 * folder: what is not installed does not exist for the API.
 *
 * What it does decide is the SEED: which installed kons come enabled by
 * default the first time the `modules` table hears about them
 * (`lib/seed-modules.ts`). After that, the panel is in charge.
 *
 * Seed order for an installed kon:
 *   0. `KITSUDEN_ENABLE_KONS` in the environment, when it is set: the product profile. The kons it
 *      lists come on and every other installed kon comes off (`*` = all of them). It is how a
 *      product compose (a CMS, a bot builder, an inbox) says what it is, with the same image.
 *   1. `enabled` of its entry in kitsuden.kons.json (`kitsuden kon add --enable`)
 *   2. the `tier` of its manifest (see `seedFromTier`)
 *   3. `defaultEnabled` of its manifest
 *   4. off
 *
 * All of it is only the SEED: a kon the `modules` table already knows keeps what the panel says, so
 * changing KITSUDEN_ENABLE_KONS later does not switch anything on or off by itself.
 */

import { listInstalledKons } from "./src/lib/installed-kons";

// ═══════════════════════════════════════════════════════════════
// MANUAL CONFIGURATION (Override)
// ═══════════════════════════════════════════════════════════════

/** Core modules that are always loaded first (if enabled). */
const CORE_KONS = [
  {
    id: "kon-datasets",
    enabled: true,
    core: true,
    priority: 0,
  },
  {
    id: "kon-media",
    enabled: true,
    core: true,
    priority: 1,
  },
];

/**
 * Factory seed by TIER — only for kons that are INSTALLED.
 * ═══════════════════════════════════════════════════════════════
 *
 * The kon says which tier it is, in its own kon.json. This file names no kon from outside the
 * core: a list of them here meant a core release for every new kon, and a core that knew about
 * blogs, shops and tournaments (`tests/unit/core-is-agnostic.test.ts` keeps it that way).
 *
 * - essential  → on. Serves almost any project.
 * - common     → on. Not universal, but most real businesses want it.
 * - specialized → OFF. Specific vertical; enabled on purpose,
 *                never by surprise on first startup.
 * - no tier    → nothing to say: the manifest's `defaultEnabled` decides.
 */
export function seedFromTier(tier: unknown): boolean | undefined {
  if (tier === "essential" || tier === "common") return true;
  if (tier === "specialized") return false;
  return undefined;
}

const TIER_ORDER = ["essential", "common", "specialized"];

/** The kons a manifest says it needs, as canonical ids. */
function dependsOn(manifest: { dependencies?: unknown } | undefined): string[] {
  const kons = (manifest?.dependencies as { kons?: unknown } | undefined)?.kons;
  if (!Array.isArray(kons)) return [];
  return kons
    .filter((k): k is string => typeof k === "string")
    .map((k) => (k.startsWith("kon-") ? k : `kon-${k}`));
}

// ═══════════════════════════════════════════════════════════════
// INTERFACES
// ═══════════════════════════════════════════════════════════════

export interface KonRef {
  id: string;
  enabled: boolean;
  core?: boolean;
  priority?: number;
}

export interface KitsudenConfig {
  core: KonRef[];
  features: KonRef[];
  grimoire?: string[];
  kons?: string[];
  modules?: string[];
}

// ═══════════════════════════════════════════════════════════════
// WHAT IS INSTALLED → CONFIGURATION
// ═══════════════════════════════════════════════════════════════

/**
 * `KITSUDEN_ENABLE_KONS=blog,wiki` → the set of canonical ids it names (`kon-blog`, `kon-wiki`), `"*"`
 * for every installed kon, or `null` when it is not set (the other seed sources decide).
 */
export function enabledKonsProfile(
  env: Record<string, string | undefined> = process.env
): Set<string> | "*" | null {
  const raw = env["KITSUDEN_ENABLE_KONS"];
  if (raw === undefined || raw.trim() === "") return null;
  const ids = raw
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (ids.includes("*")) return "*";
  return new Set(ids.map((id) => (id.startsWith("kon-") ? id : `kon-${id}`)));
}

/** The seed of one installed kon (see the order at the top of this file). */
export function seedOf(
  id: string,
  sources: { declared?: boolean; base?: boolean; manifestDefault?: boolean },
  profile: Set<string> | "*" | null = enabledKonsProfile()
): boolean {
  if (profile === "*") return true;
  if (profile) return profile.has(id);
  return sources.declared ?? sources.base ?? sources.manifestDefault === true;
}

function buildConfig(): KitsudenConfig {
  const profile = enabledKonsProfile();
  const coreIds = new Set(CORE_KONS.map((k) => k.id));

  const features: KonRef[] = [];
  const tierOf = new Map<string, string>();
  const needs = new Map<string, string[]>();
  for (const kon of listInstalledKons()) {
    if (coreIds.has(kon.id)) continue;
    // Declared but not found on disk: not seeded (the loader
    // warns with the command that fixes it).
    if (!kon.path) continue;
    const enabled = seedOf(
      kon.id,
      {
        declared: kon.declaredOne.enabled,
        base: seedFromTier(kon.manifest?.tier),
        manifestDefault: kon.manifest?.defaultEnabled === true,
      },
      profile
    );
    features.push({ id: kon.id, enabled });
    tierOf.set(kon.id, String(kon.manifest?.tier ?? ""));
    needs.set(kon.id, dependsOn(kon.manifest));
  }
  // This is the order in which the schemas are merged: a kon after the kons it depends on,
  // and within that by tier, then alphabetically, so the order does not change between startups.
  const rank = (id: string) => {
    const at = TIER_ORDER.indexOf(tierOf.get(id) ?? "");
    return at < 0 ? TIER_ORDER.length : at;
  };
  features.sort((a, b) => rank(a.id) - rank(b.id) || a.id.localeCompare(b.id));
  const placed = new Set<string>();
  const ordered: KonRef[] = [];
  const place = (ref: KonRef, trail: Set<string>) => {
    if (placed.has(ref.id) || trail.has(ref.id)) return; // already there, or a cycle
    trail.add(ref.id);
    for (const dep of needs.get(ref.id) ?? []) {
      const other = features.find((f) => f.id === dep);
      if (other) place(other, trail);
    }
    placed.add(ref.id);
    ordered.push(ref);
  };
  for (const ref of features) place(ref, new Set());
  features.splice(0, features.length, ...ordered);

  const allEnabled = [
    ...CORE_KONS.filter((g) => g.enabled).map((g) => g.id),
    ...features.filter((g) => g.enabled).map((g) => g.id),
  ];

  return {
    core: CORE_KONS,
    features,
    grimoire: [],
    // Backward compatibility
    kons: allEnabled,
    modules: allEnabled,
  };
}

// ═══════════════════════════════════════════════════════════════
// EXPORT
// ═══════════════════════════════════════════════════════════════

let cachedConfig: KitsudenConfig | null = null;

export async function getConfig(): Promise<KitsudenConfig> {
  if (!cachedConfig) {
    cachedConfig = buildConfig();
  }
  return cachedConfig;
}

/**
 * The same configuration, synchronous. There is no longer a difference between the two: before,
 * this was a hand-written list and `getConfig()` merged it with whatever
 * was on disk; now both come from what is installed.
 */
export const staticConfig: KitsudenConfig = buildConfig();

const config = staticConfig;

export function isKonEnabled(id: string): boolean {
  const core = config.core.find((g) => g.id === id);
  if (core) return core.enabled;

  const feature = config.features.find((g) => g.id === id);
  if (feature) return feature.enabled;

  return config.grimoire?.includes(id) || false;
}

export function getKonConfig(id: string): KonRef | undefined {
  return config.core.find((g) => g.id === id) || config.features.find((g) => g.id === id);
}

export default config;
