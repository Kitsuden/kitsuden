/**
 * Kitsuden — Kon Classification System (The Magic Hierarchy)
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * THE LORE REFACTOR: Kitsuden's Magic Hierarchy
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * ARCHITECTURE:
 *
 *   ENGINE (invisible, always active, NOT kons):
 *     Schema Engine, Auth Manager, API Gateway, Valkey, Kon Loader
 *     Media Hub ← Infrastructure, not a kon
 *     Data Sets ← NOW A CORE KON (kon-datasets), toggleable
 *
 *   CORE KONS (shown, toggleable, grimoire-agnostic):
 *     Media, Data Sets, Blocks. They are the only kons this file names.
 *
 *   EVERY OTHER KON (shown, toggleable):
 *     Read from its own kon.json when it is installed. The core knows no kon by name:
 *     which kons exist, what they are called and which tables they own is the kon's
 *     business, and which kons a grimoire switches on is the grimoire.json's.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { sql } from "drizzle-orm";

import { db } from "../db";
import { konIdOf, listInstalledKons, konRoute } from "../lib/installed-kons";

export type KonCategory = "core" | "core-den" | "optional" | "grimoire";

export interface KonDef {
  key: string;
  name: string;
  description: string;
  icon: string;
  color: string;
  category: KonCategory;
  tables: string[];
  dependsOn: string[];
  grimoireId?: string;
  referencedBy: Array<{
    kon: string;
    table: string;
    column: string;
    label: string;
  }>;
  /**
   * Columns of this kon's own tables that point at another kon's rows without a foreign key
   * (`dependencies.references` in kon.json): turning that other kon off leaves them dangling.
   */
  pointsAt?: KonReference[];
}

/** One reference a kon declares: `blog_posts.cover_image_id` points at kon-media's rows. */
export interface KonReference {
  kon: string;
  table: string;
  column: string;
}

const SQL_NAME = /^[a-z_][a-z0-9_]{0,62}$/;

/**
 * The references a kon.json declares under `dependencies.references`:
 * `[{ "column": "blog_posts.cover_image_id", "kon": "kon-media" }]`. Only columns of the kon's own
 * tables count (it cannot have the core count rows in another kon's tables), and names are plain
 * SQL identifiers; anything else is dropped.
 */
export function declaredReferences(
  manifest: unknown,
  ownTables: readonly string[]
): KonReference[] {
  const optional = (manifest as { dependencies?: { references?: unknown } } | null)?.dependencies;
  const list = optional?.references;
  if (!Array.isArray(list)) return [];
  const out: KonReference[] = [];
  for (const entry of list) {
    const { column, kon } = (entry ?? {}) as { column?: unknown; kon?: unknown };
    if (typeof column !== "string" || typeof kon !== "string") continue;
    const [table, col, extra] = column.split(".");
    if (extra !== undefined || !table || !col) continue;
    if (!SQL_NAME.test(table) || !SQL_NAME.test(col) || !ownTables.includes(table)) continue;
    if (!/^(kon-)?[a-z0-9][a-z0-9-]{0,60}$/.test(kon)) continue;
    out.push({ kon: konIdOf(kon), table, column: col });
  }
  return out;
}

// ═══════════════════════════════════════════════════════════════
// KON REGISTRY
// ═══════════════════════════════════════════════════════════════

/**
 * HAND-CURATED entries.
 *
 * Only the kons that ship inside the core (packages/core) are written here. A kon from
 * outside the core must never be added: its card comes from its kon.json (see
 * KON_REGISTRY, below), and `tests/unit/core-is-agnostic.test.ts` fails if one is.
 *
 * The graph that says which other kon breaks if you turn one off is not written
 * anywhere either: `checkCanDisable` reads it from the foreign keys of the database.
 */
const CURATED_KONS: KonDef[] = [
  // ═════════════════════════════════════════════════════════════
  // LEVEL 2 — CORE KONS (switchable via kitsuden.config.ts)
  // category: "core" | "core-den" — Shown in admin, gated by feature flags
  // NOTE: media-library is ENGINE infrastructure (Level 1), NOT here
  // NOTE: DataSets is NOW a kon (was: engine feature, now: core kon)
  // ═══════════════════════════════════════════════════════════════

  // MEDIA LIBRARY - Core kon, file uploads & storage
  {
    key: "kon-media",
    name: "Media Library",
    description: "File uploads, image optimization, and pluggable storage (MinIO, S3, Local, R2).",
    icon: "🖼️",
    color: "#EC4899",
    category: "core",
    tables: ["media", "media_folders"],
    dependsOn: [],
    referencedBy: [],
  },
  // DATASETS - Core kon, enabled by default, positioned first in admin
  {
    key: "kon-datasets",
    name: "DataSets",
    description:
      "Dynamic data collections with automatic REST API, validation, and RLS. The foundation of Kitsuden content management.",
    icon: "🗃️",
    color: "#3B82F6",
    category: "core",
    tables: ["data_sets", "data_entries"],
    dependsOn: [],
    referencedBy: [],
  },
  // NOTE: Webhooks merged into Actions Engine (Nivel 1). Not a standalone kon.
  // NOTE: Data Connectors moved to Settings > Integrations. Not a kon.
  {
    key: "kon-blocks",
    name: "Page Builder",
    description:
      "Lego-style block system for dynamic page layouts (Hero, Grid, Filter, etc.) with drag & drop, templates, and scheduling.",
    icon: "🧱",
    color: "#3B82F6",
    category: "core-den",
    tables: ["pages", "blocks", "block_templates"],
    dependsOn: [],
    referencedBy: [],
  },
  // ═════════════════════════════════════════════════════════════
  // ENGINE INFRASTRUCTURE (Level 1) — NOT KONS:
  //   - media-library: File uploads, always active via /api/media
  // NOTE: datasets WAS a native engine feature, NOW is a core kon (kon-datasets)
  // It can be toggled via kitsuden.config.ts or admin UI
  // ═══════════════════════════════════════════════════════════════
];

// ═══════════════════════════════════════════════════════════════
// AUTODISCOVERY — the registry is completed from the manifests
// ═══════════════════════════════════════════════════════════════

/**
 * Of the 33 kons on disk, this table classified 13.
 *
 * The other 24 started up just the same —the loader scans the filesystem, not
 * this list— but were left without metadata: no category to group them by
 * in the panel, no `tables` to count rows with and no `dependsOn`. And the
 * failure mode was the worst: there was no visible gap, they simply did not show up.
 *
 * Now the curated list above takes precedence, and every INSTALLED kon (see
 * lib/installed-kons.ts) that is not in it enters derived from its own
 * kon.json. A curated card for a kon that is not installed does not enter. Adding a kon no longer
 * requires touching this file; curating it is still optional and that is what
 * CURATED_KONS is for.
 */
/** `tables` accepts strings or cards with `name`; consumers accept both. */
function tableNames(tables: unknown): string[] {
  if (!Array.isArray(tables)) return [];
  return tables
    .map((t) => (typeof t === "string" ? t : (t as { name?: string })?.name))
    .filter((n): n is string => typeof n === "string" && n.length > 0);
}

/**
 * The manifest's tier is the closest thing to a toggle category that
 * a kon declares about itself: "essential" always starts, the rest are activated.
 */
function categoryFromTier(tier: unknown, core: unknown): KonCategory {
  if (core === true || tier === "essential") return "core";
  return "optional";
}

/** Stable color derived from the id: same kon, same color on every startup. */
function colorFromId(id: string): string {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) % 360;
  return `hsl(${h}, 65%, 55%)`;
}

function deriveKonsFromDisk(alreadyCurated: Set<string>): KonDef[] {
  const derivedAll: KonDef[] = [];

  // What is INSTALLED (kitsuden.kons.json + KITSUDEN_KONS), not what is in the
  // folder: The kons live in kitsuden-kons.
  for (const kon of listInstalledKons()) {
    if (kon.source === "core" || !kon.path || alreadyCurated.has(kon.id)) continue;
    const input = { name: kon.id };

    const manifest = join(kon.path, "kon.json");
    if (!existsSync(manifest)) continue;

    let m: Record<string, any>;
    try {
      m = JSON.parse(readFileSync(manifest, "utf8"));
    } catch (err) {
      // An unreadable manifest CANNOT just disappear: that would be going back to the
      // problem this block fixes, only one at a time.
      console.warn(`[KonRegistry] ${manifest} is not valid JSON: ${(err as Error).message}`);
      continue;
    }

    const tables = tableNames(m.tables);
    derivedAll.push({
      key: input.name,
      name: m.name || input.name,
      description: m.description || "",
      icon: m.icon || "Package",
      color: colorFromId(input.name),
      category: categoryFromTier(m.tier, m.core),
      tables,
      dependsOn: Array.isArray(m.dependencies?.kons) ? m.dependencies.kons : [],
      // The reference graph comes from the database (see `foreignReferences`), plus what the
      // kon declares where there is no foreign key.
      referencedBy: [],
      pointsAt: declaredReferences(m, tables),
    });
  }

  return derivedAll;
}

/**
 * Fills in from the manifest the gaps the curated entry left empty.
 *
 * A card curated with `tables: []` completes itself from the manifest: typing the
 * table names here would mean having two lists that drift apart over time.
 *
 * Curated content that DOES have value always wins.
 */
function completeFromManifest(kon: KonDef): KonDef {
  if (kon.tables.length > 0 && kon.dependsOn.length > 0 && kon.pointsAt) return kon;

  const route = konRoute(kon.key);
  const manifest = route ? join(route, "kon.json") : "";
  if (!route || !existsSync(manifest)) return kon;

  try {
    const m = JSON.parse(readFileSync(manifest, "utf8"));
    const tables = kon.tables.length ? kon.tables : tableNames(m.tables);
    return {
      ...kon,
      tables,
      pointsAt: kon.pointsAt ?? declaredReferences(m, tables),
      dependsOn: kon.dependsOn.length
        ? kon.dependsOn
        : Array.isArray(m.dependencies?.kons)
          ? m.dependencies.kons
          : [],
    };
  } catch {
    return kon; // the broken manifest is already reported when deriving
  }
}

export const KON_REGISTRY: KonDef[] = (() => {
  // Curated cards of kons that are NOT installed do not enter: the panel
  // would offer to turn on something that does not exist. The core ones (media, datasets,
  // blocks) are always there.
  const installed = new Set(listInstalledKons().map((k) => k.id));
  // `ai-memories` is no longer listed: its tables moved to the core's vector
  // search (packages/core/vector-search) and nothing can enable it, so its card
  // offered a switch that always answered 409 «Kon not installed».
  const curated = CURATED_KONS.filter(
    (k) => !k.key.startsWith("kon-") || installed.has(konIdOf(k.key))
  );
  const keys = new Set(CURATED_KONS.map((k) => k.key));
  return [...curated.map(completeFromManifest), ...deriveKonsFromDisk(keys)];
})();

export const KON_KEYS = KON_REGISTRY.map((g) => g.key);

// ═══════════════════════════════════════════════════════════════
// Helpers (Legacy aliases maintained for backward compatibility)
// ═══════════════════════════════════════════════════════════════

export function getCoreKons(): KonDef[] {
  return KON_REGISTRY.filter((g) => g.category === "core");
}

export function getCoreDenKons(): KonDef[] {
  return KON_REGISTRY.filter((g) => g.category === "core-den");
}

export function getOptionalKons(): KonDef[] {
  return KON_REGISTRY.filter((g) => g.category === "optional");
}

export function getGrimoireKons(grimoireId?: string): KonDef[] {
  if (grimoireId) {
    return KON_REGISTRY.filter((g) => g.category === "grimoire" && g.grimoireId === grimoireId);
  }
  return KON_REGISTRY.filter((g) => g.category === "grimoire");
}

export function getKonsByGrimoire(grimoireId: string): KonDef[] {
  return KON_REGISTRY.filter((g) => g.grimoireId === grimoireId);
}

// ═══════════════════════════════════════════════════════════════
// Legacy aliases for backward compatibility
// ═══════════════════════════════════════════════════════════════

/** @deprecated Use KonDef instead */
export type CoreModuleDef = KonDef;

/** @deprecated Use KON_REGISTRY instead */
export const CORE_MODULES = KON_REGISTRY;

/** @deprecated Use KON_KEYS instead */
export const CORE_MODULE_KEYS = KON_KEYS;

/** @deprecated Use getCoreKons instead */
export const getCoreModules = getCoreKons;

/** @deprecated Use getOptionalKons instead */
export const getOptionalModules = getOptionalKons;

/** @deprecated Use getGrimoireKons instead */
export const getThemeModules = getGrimoireKons;

/** @deprecated Use getKonsByGrimoire instead */
export const getModulesByTheme = getKonsByGrimoire;

// ═══════════════════════════════════════════════════════════════
// Dependency Checking
// ═══════════════════════════════════════════════════════════════

export interface DisableCheckResult {
  canDisable: boolean;
  blockers: Array<{
    kon: string;
    konName: string;
    table: string;
    column: string;
    label: string;
    rowCount: number;
  }>;
  warnings: string[];
}

/** Query row from database execution */

interface QueryRow extends Record<string, unknown> {}

/** Quotes an identifier that came from the catalog, never from a request. */
function ident(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

/**
 * The columns of OTHER enabled kons that point, with a foreign key, at a table of this kon.
 *
 * It is read from the catalog instead of from a hand-written list: the list named kons
 * the core has no business knowing, and it only ever knew the handful someone remembered
 * to type. A reference that is not a real foreign key is not seen here; the kon that
 * holds one declares the other kon in `dependencies.kons`, which is checked below.
 */
async function foreignReferences(
  konDef: KonDef,
  enabledKonKeys: Set<string>
): Promise<KonDef["referencedBy"]> {
  if (konDef.tables.length === 0) return [];

  const ownerOf = new Map<string, KonDef>();
  for (const other of KON_REGISTRY) {
    if (other.key === konDef.key || !enabledKonKeys.has(other.key)) continue;
    for (const table of other.tables) ownerOf.set(table, other);
  }
  if (ownerOf.size === 0) return [];

  const result = await db.execute(sql`
    SELECT src.relname AS source_table, att.attname AS source_column, dst.relname AS target_table
    FROM pg_constraint con
    JOIN pg_class src ON src.oid = con.conrelid
    JOIN pg_class dst ON dst.oid = con.confrelid
    JOIN pg_attribute att ON att.attrelid = con.conrelid AND att.attnum = ANY (con.conkey)
    WHERE con.contype = 'f'
      -- Only the schema the app works in: a table of the same name elsewhere is not this kon's.
      AND src.relnamespace = (SELECT oid FROM pg_namespace WHERE nspname = current_schema())
      AND dst.relnamespace = src.relnamespace
      AND dst.relname IN (${sql.join(
        konDef.tables.map((t) => sql`${t}`),
        sql`, `
      )})
  `);

  const references: KonDef["referencedBy"] = [];
  for (const row of (result.rows ?? []) as QueryRow[]) {
    const table = String(row.source_table ?? "");
    const column = String(row.source_column ?? "");
    const owner = ownerOf.get(table);
    if (!owner || !column) continue;
    references.push({
      kon: owner.key,
      table,
      column,
      label: `${owner.name}: ${table}.${column} points to ${String(row.target_table)}`,
    });
  }
  return references;
}

/** What the other enabled kons declare that points at this kon (`pointsAt`), as references. */
export function declaredReferencesTo(
  konKey: string,
  enabledKonKeys: Set<string>,
  registry: readonly KonDef[] = KON_REGISTRY
): KonDef["referencedBy"] {
  const target = konIdOf(konKey);
  const out: KonDef["referencedBy"] = [];
  for (const other of registry) {
    if (other.key === konKey || !enabledKonKeys.has(other.key)) continue;
    for (const ref of other.pointsAt ?? []) {
      if (ref.kon !== target) continue;
      out.push({
        kon: other.key,
        table: ref.table,
        column: ref.column,
        label: `${other.name}: ${ref.table}.${ref.column} points to ${konKey}`,
      });
    }
  }
  return out;
}

export async function checkCanDisable(
  konKey: string,
  enabledKonKeys: Set<string>
): Promise<DisableCheckResult> {
  const konDef = KON_REGISTRY.find((g) => g.key === konKey);
  if (!konDef) {
    return { canDisable: true, blockers: [], warnings: [] };
  }

  const blockers: DisableCheckResult["blockers"] = [];
  const warnings: string[] = [];

  let references = [...konDef.referencedBy, ...declaredReferencesTo(konKey, enabledKonKeys)];
  try {
    references = [...references, ...(await foreignReferences(konDef, enabledKonKeys))];
  } catch {
    warnings.push("Could not read the foreign keys that point to this kon");
  }

  for (const ref of references) {
    if (!enabledKonKeys.has(ref.kon)) continue;

    try {
      const result = await db.execute(
        sql.raw(
          `SELECT COUNT(*) as cnt FROM ${ident(ref.table)} WHERE ${ident(ref.column)} IS NOT NULL`
        )
      );
      const row = result.rows?.[0] as QueryRow;
      const count = Number(row?.cnt || 0);

      if (count > 0) {
        const refKonDef = KON_REGISTRY.find((g) => g.key === ref.kon);
        blockers.push({
          kon: ref.kon,
          konName: refKonDef?.name || ref.kon,
          table: ref.table,
          column: ref.column,
          label: ref.label,
          rowCount: count,
        });
      }
    } catch {
      warnings.push(`Could not check ${ref.table}.${ref.column}: table may not exist`);
    }
  }

  for (const otherGrim of KON_REGISTRY) {
    if (otherGrim.key === konKey) continue;
    if (!enabledKonKeys.has(otherGrim.key)) continue;
    if (!otherGrim.dependsOn.includes(konKey)) continue;

    let hasData = false;
    for (const table of otherGrim.tables) {
      try {
        const result = await db.execute(sql.raw(`SELECT COUNT(*) as cnt FROM "${table}" LIMIT 1`));
        const row = result.rows?.[0] as QueryRow;
        if (Number(row?.cnt || 0) > 0) {
          hasData = true;
          break;
        }
      } catch {
        // Ignore errors for individual table checks
      }
    }

    if (hasData) {
      blockers.push({
        kon: otherGrim.key,
        konName: otherGrim.name,
        table: "(dependency)",
        column: "(dependsOn)",
        label: `${otherGrim.name} depends on ${konDef.name} and has existing data`,
        rowCount: -1,
      });
    }
  }

  return {
    canDisable: blockers.length === 0,
    blockers,
    warnings,
  };
}
