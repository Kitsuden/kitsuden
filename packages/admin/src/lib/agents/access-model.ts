/**
 * An agent's permissions as a person thinks of them
 * ============================================================================
 *
 * What is stored is a list of scopes (docs/agents/permissions.md). The panel shows it as
 * AREAS (site content, data tables, memory, reports, system and one per module), each with a level,
 * and as PROFILES (the presets). This file turns one into the other, with two promises:
 *
 *   · A level is shown only when it is exactly true: nothing less, nothing more, whoever
 *     gives it. Anything else is `level: null` («custom»), and what opens the area from
 *     another scope (`*:read`, `kon:*`) is named.
 *   · Choosing a level touches only the grants of that area. Denials (`!scope`), the other
 *     areas and scopes the panel does not know are left as they were.
 *
 * Whether a list opens an operation is asked to `@kitsuden/shared`, the rule the API uses.
 * Areas and modules come from the API's catalog: what is not installed is not offered.
 */
import {
  AGENT_PRESETS,
  DATASET_ACTIONS,
  accessToDataset,
  denialThatCovers,
  grantsByScopes,
  scopeCovers,
  splitScopes,
  type DatasetAction,
} from "@kitsuden/shared";

import type { AccessCatalog, AccessOperation } from "$lib/types/agents";

export type AreaKey = "content" | "data" | "memory" | "reports" | "system" | `mod:${string}`;

export interface AreaLevel {
  id: string;
  /** Everything the level grants, the lower ones included. */
  scopes: string[];
}

/** One thing the area can open, from the level `from` (an index of `levels`) up; `Infinity`: none does. */
type Atom = { from: number } & (
  { scope: string } | { wholeKon: string } | { operation: AccessOperation }
);

export interface AccessArea {
  key: AreaKey;
  /** The module's short name, in the areas that are a module. */
  kon?: string;
  /** The first is always `none`. */
  levels: AreaLevel[];
  atoms: Atom[];
}

export interface AreaState {
  /** The level that describes it exactly, or `null` when none does. */
  level: string | null;
  /** Of the operations or permissions there are today, how many are open, denials applied. */
  granted: number;
  total: number;
  /** In `data`: the tables of today that are open, with what for. */
  tables: { name: string; actions: DatasetAction[] }[];
  /** Denials that close something of the area. */
  denials: string[];
  /** Grants from outside the area that open something of it. */
  outside: string[];
}

/** The kons of site content: those the «content editor» preset names. */
const CONTENT_KONS = new Set(
  AGENT_PRESETS.find((p) => p.id === "content-editor")!.scopes.flatMap((s) => {
    const [first, kon, last] = s.split(":");
    return first === "kon" && last === "*" ? [kon!] : [];
  })
);

/** Core kons whose scopes are an area of their own: they are not listed again as a module. */
const AREA_OF_KON: Record<string, AreaKey> = { brain: "memory", reports: "reports" };

/** Prefixes of the core: a kon with one of these names is only read as `kon:<name>:…`. */
const CORE_PREFIXES = new Set(
  "admin mcp content memory brain datasets reports promotion mail user kon mcp-external".split(" ")
);

const unique = (list: readonly string[]) => [...new Set(list)];
const grantsOf = (scopes: readonly string[]) => splitScopes(scopes).grants;
const denialsOf = (scopes: readonly string[]) => scopes.filter((s) => s.startsWith("!"));
const isAdminScope = (s: string) => s === "admin" || s === "admin:*";

function mountedKons(catalog: AccessCatalog): string[] {
  return unique([...catalog.kons, ...catalog.legacyKons].map((k) => k.kon));
}

/** The area a grant belongs to, or `null` (an extra, `admin`, a wildcard, something unknown). */
function areaOf(catalog: AccessCatalog, grant: string): AreaKey | null {
  const [first = "", second = ""] = grant.split(":");
  if (first === "datasets") return "data";
  if (first === "content") return "content";
  if (first === "memory" || first === "brain") return "memory";
  if (first === "reports") return "reports";
  if (grant === "mcp:admin") return "system";
  const kon = first === "kon" ? second : CORE_PREFIXES.has(first) ? "" : first;
  if (!mountedKons(catalog).includes(kon)) return null;
  return AREA_OF_KON[kon] ?? (CONTENT_KONS.has(kon) ? "content" : `mod:${kon}`);
}

const operationsOf = (catalog: AccessCatalog, kon: string) =>
  catalog.kons.find((k) => k.kon === kon)?.operations ?? [];

function konAtoms(catalog: AccessCatalog, kon: string): Atom[] {
  return [
    { from: 1, wholeKon: kon },
    ...operationsOf(catalog, kon).map((operation) => ({ from: 1, operation })),
  ];
}

/** The operations of a kon that is an area with levels of its own, each from the level that opens it. */
function leveledAtoms(catalog: AccessCatalog, kon: string, levels: AreaLevel[]): Atom[] {
  return operationsOf(catalog, kon).map((operation) => {
    const from = levels.findIndex((l) => opens(l.scopes, { from: 0, operation }));
    return { from: from < 0 ? Infinity : from, operation };
  });
}

export function accessAreas(catalog: AccessCatalog): AccessArea[] {
  const kons = mountedKons(catalog);
  const content = kons.filter((k) => CONTENT_KONS.has(k));
  const none = { id: "none", scopes: [] };
  const table = (action: string) => `datasets:*:${action}`;
  const tables = ["*", ...catalog.datasets.map((d) => d.slug)];
  const memory: AreaLevel[] = [
    none,
    { id: "read", scopes: ["memory:read", "brain:read"] },
    { id: "write", scopes: ["memory:read", "brain:read", "memory:write", "brain:write"] },
  ];
  const reports: AreaLevel[] = [
    none,
    { id: "read", scopes: ["reports:read"] },
    { id: "write", scopes: ["reports:read", "reports:write"] },
  ];

  return [
    {
      key: "content",
      levels: [none, { id: "edit", scopes: ["content:edit", ...content.map((k) => `kon:${k}:*`)] }],
      atoms: [{ from: 1, scope: "content:edit" }, ...content.flatMap((k) => konAtoms(catalog, k))],
    },
    {
      key: "data",
      levels: [
        none,
        { id: "read", scopes: [table("read")] },
        { id: "edit", scopes: [table("read"), table("write")] },
        { id: "delete", scopes: [table("read"), table("write"), table("delete")] },
      ],
      atoms: ["read", "write", "delete"].flatMap((action, i) =>
        tables.map((slug) => ({ from: i + 1, scope: `datasets:${slug}:${action}` }))
      ),
    },
    {
      key: "memory",
      levels: memory,
      atoms: [
        { from: 1, scope: "memory:read" },
        { from: 1, scope: "brain:read" },
        { from: 2, scope: "memory:write" },
        { from: 2, scope: "brain:write" },
        ...leveledAtoms(catalog, "brain", memory),
      ],
    },
    {
      key: "reports",
      levels: reports,
      atoms: [
        { from: 1, scope: "reports:read" },
        { from: 2, scope: "reports:write" },
        ...leveledAtoms(catalog, "reports", reports),
      ],
    },
    {
      key: "system",
      levels: [none, { id: "manage", scopes: ["mcp:admin"] }],
      atoms: [{ from: 1, scope: "mcp:admin" }],
    },
    ...kons
      .filter((k) => !CONTENT_KONS.has(k) && !(k in AREA_OF_KON))
      .sort()
      .map((kon) => ({
        key: `mod:${kon}` as const,
        kon,
        levels: [none, { id: "all", scopes: [`kon:${kon}:*`] }],
        atoms: konAtoms(catalog, kon),
      })),
  ];
}

const asOperation = (o: AccessOperation) => ({
  id: o.id,
  permission: { scopes: o.scopes ?? [] },
});

/** A wildcard or a whole kon stands for what is to come: it is not one thing more to count. */
const countable = (atom: Atom) =>
  "operation" in atom || ("scope" in atom && !atom.scope.includes("*"));

function opens(grants: readonly string[], atom: Atom): boolean {
  if ("scope" in atom) return grants.some((g) => scopeCovers(g, atom.scope));
  // `kon:*` opens a kon's operations, but only these two make the agent its administrator.
  if ("wholeKon" in atom)
    return grants.some((g) => g === `${atom.wholeKon}:*` || g === `kon:${atom.wholeKon}:*`);
  return grantsByScopes(grants, atom.operation.konId, asOperation(atom.operation)).granted;
}

function closes(denial: string, atom: Atom): boolean {
  const names =
    "scope" in atom
      ? [atom.scope]
      : "wholeKon" in atom
        ? [`kon:${atom.wholeKon}:*`, `${atom.wholeKon}:*`]
        : [atom.operation.scope, `${atom.operation.kon}:${atom.operation.id}`];
  return denialThatCovers([denial], names) !== null;
}

/** `crm:view` and `kon:crm:view` are the same grant, except for the prefixes of the core. */
const konForm = (g: string) => (CORE_PREFIXES.has(g.split(":")[0]!) ? g : `kon:${g}`);

/** Does the level already give what `grant` gives? */
function within(area: AccessArea, level: AreaLevel, grant: string): boolean {
  // Read, write and delete are all there is to do to a table.
  if (area.key === "data" && level.id === "delete" && grant.startsWith("datasets:")) return true;
  return level.scopes.some((s) => scopeCovers(s, konForm(grant)));
}

export function areaState(
  catalog: AccessCatalog,
  scopes: readonly string[],
  area: AccessArea
): AreaState {
  const grants = grantsOf(scopes);
  const own = grants.filter((g) => areaOf(catalog, g) === area.key);
  const outside = grants.filter(
    (g) =>
      !isAdminScope(g) &&
      areaOf(catalog, g) !== area.key &&
      area.atoms.some((atom) => opens([g], atom))
  );
  const denials = denialsOf(scopes).filter((d) => area.atoms.some((atom) => closes(d, atom)));

  const byOwn = area.atoms.map((atom) => opens(own, atom));
  const byAny = area.atoms.map((atom, i) => byOwn[i]! || opens(outside, atom));
  const open = area.atoms.map((atom, i) => byAny[i]! && !denials.some((d) => closes(d, atom)));
  const level = area.levels.find((l, i) =>
    l.id === "none"
      ? // A grant that opens nothing known (a deleted table) is not «no access».
        own.length === 0 && !byAny.includes(true)
      : area.atoms.every((atom, j) => byOwn[j] === atom.from <= i && byAny[j] === byOwn[j]) &&
        own.every((g) => within(area, l, g)) &&
        open.includes(true)
  );
  return {
    level: level?.id ?? null,
    granted: open.filter((is, i) => is && countable(area.atoms[i]!)).length,
    total: area.atoms.filter(countable).length,
    tables:
      area.key === "data"
        ? catalog.datasets
            .map((d) => ({
              name: d.name,
              actions: DATASET_ACTIONS.filter(
                (a) => accessToDataset([...own, ...outside, ...denials], d.slug, a) === "granted"
              ),
            }))
            .filter((d) => d.actions.length)
        : [],
    denials,
    outside,
  };
}

/** The core MCP tools an area needs to be usable over MCP. */
function toolsFor(catalog: AccessCatalog, scopes: readonly string[]) {
  const grants = grantsOf(scopes);
  const owners = grants.map((g) => areaOf(catalog, g));
  const writes = grants.some((g) => areaOf(catalog, g) === "data" && !g.endsWith(":read"));
  return {
    "mcp:read": owners.includes("data") || owners.includes("content"),
    "mcp:write": writes,
  };
}

/** `mcp:read` and `mcp:write`, when held and no area that needs them explains why. */
export function looseTools(catalog: AccessCatalog, scopes: readonly string[]): string[] {
  const needed = toolsFor(catalog, scopes);
  return (["mcp:read", "mcp:write"] as const).filter((s) => scopes.includes(s) && !needed[s]);
}

/** The list with `area` at `levelId`. Denials and everything of other areas stay. */
export function setAreaLevel(
  catalog: AccessCatalog,
  scopes: readonly string[],
  area: AccessArea,
  levelId: string
): string[] {
  const level = area.levels.find((l) => l.id === levelId);
  if (!level) return [...scopes];
  const rest = scopes.filter((s) => s.startsWith("!") || areaOf(catalog, s) !== area.key);
  let next = [...rest, ...level.scopes];
  const before = toolsFor(catalog, scopes);
  const after = toolsFor(catalog, next);
  const ofThisArea = toolsFor(catalog, level.scopes);
  // The actions of a module are MCP tools too: with one granted, the tools stay.
  const modules = grantsOf(rest).some((g) => areaOf(catalog, g)?.startsWith("mod:"));
  for (const tool of ["mcp:read", "mcp:write"] as const) {
    if (ofThisArea[tool]) next.push(tool);
    else if (before[tool] && !after[tool] && !modules) next = next.filter((s) => s !== tool);
  }
  if (level.scopes.length) next.unshift("mcp:connect");
  return unique(next);
}

export function toggleScope(scopes: readonly string[], scope: string, on: boolean): string[] {
  return on ? unique([...scopes, scope]) : scopes.filter((s) => s !== scope);
}

export function sameScopes(a: readonly string[], b: readonly string[]): boolean {
  const left = new Set(a);
  const right = new Set(b);
  return left.size === right.size && [...left].every((s) => right.has(s));
}

export function isFullAdmin(scopes: readonly string[]): boolean {
  return grantsOf(scopes).some(isAdminScope);
}

/** What a full admin has besides: `admin` never gives these, only their own name does. */
export function beyondAdmin(scopes: readonly string[]): string[] {
  return grantsOf(scopes).filter(
    (g) => g === "user:on-behalf" || g.split(":")[0] === "mcp-external"
  );
}

/** The profile whose grants are exactly these. `exceptions`: with denials on top. */
export function profileOf(
  catalog: AccessCatalog,
  scopes: readonly string[]
): { id: string; exceptions: boolean } | null {
  const grants = grantsOf(scopes);
  const found = catalog.presets.find((p) => {
    // The catalog leaves out the kons that are not mounted; an agent may keep them.
    const complete = AGENT_PRESETS.find((x) => x.id === p.id)?.scopes ?? p.scopes;
    return sameScopes(grants, p.scopes) || sameScopes(grants, complete);
  });
  return found ? { id: found.id, exceptions: denialsOf(scopes).length > 0 } : null;
}

/** The profile's grants in place of the current ones. The denials stay. */
export function applyProfile(scopes: readonly string[], profile: readonly string[]): string[] {
  return unique([...profile, ...denialsOf(scopes)]);
}

export interface ExtraState {
  scope: string;
  /** It is in the list, by its own name. */
  on: boolean;
  /** Another grant that already gives it. */
  givenBy: string | null;
  /** The denial that takes it away. */
  denial: string | null;
}

/** The extras to show. Full admin gives them all but the few it cannot: only those are left. */
export function extraStates(catalog: AccessCatalog, scopes: readonly string[]): ExtraState[] {
  const grants = grantsOf(scopes);
  return extraScopes(catalog)
    .filter((scope) => !grants.some((g) => isAdminScope(g) && scopeCovers(g, scope)))
    .map((scope) => ({
      scope,
      on: grants.includes(scope),
      givenBy: grants.find((g) => g !== scope && scopeCovers(g, scope)) ?? null,
      denial: denialThatCovers(scopes, [scope]),
    }));
}

/** Known scopes that no area holds: they are granted one by one. */
export function extraScopes(catalog: AccessCatalog): string[] {
  return catalog.broad
    .map((b) => b.scope)
    .filter((s) => !isAdminScope(s) && areaOf(catalog, s) === null);
}

/** Grants with no control of their own on the screen. They are kept as they are. */
export function otherScopes(catalog: AccessCatalog, scopes: readonly string[]): string[] {
  const extras = new Set(extraScopes(catalog));
  return unique(grantsOf(scopes)).filter(
    (g) => !isAdminScope(g) && !extras.has(g) && areaOf(catalog, g) === null
  );
}

export interface AccessChanges {
  areas: { area: AccessArea; from: AreaState; to: AreaState }[];
  added: string[];
  removed: string[];
  /** It gives more control than was saved: everything (`admin`) or the system's tools. */
  givesControl: "admin" | "system" | null;
}

export function accessChanges(
  catalog: AccessCatalog,
  saved: readonly string[],
  draft: readonly string[]
): AccessChanges {
  const own = (scopes: readonly string[], key: AreaKey) =>
    scopes.filter((s) => !s.startsWith("!") && areaOf(catalog, s) === key);
  const areas = accessAreas(catalog)
    .filter((area) => !sameScopes(own(saved, area.key), own(draft, area.key)))
    .map((area) => ({
      area,
      from: areaState(catalog, saved, area),
      to: areaState(catalog, draft, area),
    }));
  const control = (scopes: readonly string[]) =>
    isFullAdmin(scopes) ? 2 : grantsOf(scopes).some((g) => scopeCovers(g, "mcp:admin")) ? 1 : 0;
  const rank = control(draft);
  const lifted = denialsOf(saved).some((d) => !draft.includes(d));
  const rises = rank > control(saved) || (rank > 0 && lifted);
  return {
    areas,
    added: unique(draft).filter((s) => !saved.includes(s)),
    removed: unique(saved).filter((s) => !draft.includes(s)),
    givesControl: !rises ? null : rank === 2 ? "admin" : "system",
  };
}
