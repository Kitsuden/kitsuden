/**
 * One Postgres role per kon: what it is granted (docs/plans/kon-database-isolation.md, step 0)
 * ============================================================================
 *
 * Row security separates people. Nothing separates kons: they all query through the application's
 * role. The plan is a role per kon that reaches its own tables and what its kon.json declares, and
 * nothing else.
 *
 * THIS FILE IS STEP 0 AND NOTHING MORE. It works out the role and the grants from a manifest and
 * writes the SQL. Nothing in the running API switches to these roles yet: creating them changes
 * what no request can do. `scripts/kon-roles.ts` applies them to a disposable database and reports
 * what each kon's code names outside its grants, which is the list to fix before any role is
 * enforced.
 *
 * What a role gets:
 *
 *   kon.json `tables`                    SELECT, INSERT, UPDATE, DELETE, and their sequences
 *   kon.json `database.reads`            SELECT on a table, or on the columns named:
 *                                        `"auth_users(id, name)"`
 *
 * A foreign key grants NOTHING. Postgres checks a reference as the owner of the referenced table,
 * so a kon whose rows point at `auth_users` inserts them without being able to read `auth_users`.
 * Four kons have such a key; granting a read for it would hand them every column of the user
 * table. A kon that also wants to read what it points to says so in `database.reads`.
 *
 * Pure: no database and no file system here, so it is tested without either.
 */

/** Unquoted Postgres identifiers only. Anything else is refused, never quoted around. */
const IDENTIFIER = /^[a-z_][a-z0-9_]{0,62}$/;
const KON_ID = /^kon-[a-z0-9]+(-[a-z0-9]+)*$/;

export const KON_ROLE_PREFIX = "kitsuden_kon_";

export interface KonManifestForRoles {
  id?: unknown;
  tables?: unknown;
  database?: unknown;
}

export interface KonRead {
  table: string;
  /** Absent: the whole table. */
  columns?: string[];
}

export interface KonGrantPlan {
  konId: string;
  role: string;
  /** Read and write. */
  own: string[];
  /** Read only: declared in `database.reads`. */
  reads: KonRead[];
}

/** `kon-crm` → `kitsuden_kon_crm`. The short id is what queues and events already use. */
export function konRoleName(konId: string): string {
  if (!KON_ID.test(konId)) throw new Error(`"${konId}" is not a kon id`);
  const role = KON_ROLE_PREFIX + konId.slice("kon-".length).replaceAll("-", "_");
  if (!IDENTIFIER.test(role)) throw new Error(`the role of "${konId}" would not be an identifier`);
  return role;
}

/** The names in `tables`: a string, or an object with `name`. */
export function declaredTables(manifest: KonManifestForRoles): string[] {
  if (!Array.isArray(manifest.tables)) return [];
  const names: string[] = [];
  for (const entry of manifest.tables) {
    const name = typeof entry === "string" ? entry : (entry as { name?: unknown } | null)?.name;
    if (typeof name === "string" && !names.includes(name)) names.push(name);
  }
  return names;
}

/** `"auth_users(id, name)"` or `"auth_users"`. `null` when it is neither. */
export function parseRead(entry: unknown): KonRead | null {
  if (typeof entry !== "string") return null;
  const match = entry.trim().match(/^([a-z_][a-z0-9_]*)(?:\s*\(([^()]*)\))?$/);
  if (!match || !IDENTIFIER.test(match[1]!)) return null;
  if (match[2] === undefined) return { table: match[1]! };
  const columns = match[2].split(",").map((column) => column.trim());
  if (columns.length === 0 || columns.some((column) => !IDENTIFIER.test(column))) return null;
  return { table: match[1]!, columns: [...new Set(columns)] };
}

/** Why a manifest cannot be turned into a role, or `null`. */
export function konRolesProblem(manifest: KonManifestForRoles): string | null {
  if (typeof manifest.id !== "string" || !KON_ID.test(manifest.id)) return "id is not a kon id";
  for (const table of declaredTables(manifest)) {
    if (!IDENTIFIER.test(table)) return `table "${table}" is not a plain lower-case identifier`;
  }
  const database = manifest.database as { reads?: unknown } | undefined;
  if (database?.reads !== undefined) {
    if (!Array.isArray(database.reads)) return "database.reads must be a list";
    const own = declaredTables(manifest);
    for (const entry of database.reads) {
      const read = parseRead(entry);
      if (!read) return `database.reads: "${String(entry)}" must be "table" or "table(col, col)"`;
      if (own.includes(read.table)) {
        return `database.reads: "${read.table}" is the kon's own table, which it already reaches`;
      }
    }
  }
  return null;
}

export function konGrantPlan(manifest: KonManifestForRoles): KonGrantPlan {
  const problem = konRolesProblem(manifest);
  if (problem) throw new Error(`${String(manifest.id)}: ${problem}`);
  const konId = manifest.id as string;
  const reads = ((manifest.database as { reads?: unknown[] } | undefined)?.reads ?? []).map(
    (entry) => parseRead(entry)!
  );
  return { konId, role: konRoleName(konId), own: declaredTables(manifest), reads };
}

const quoted = (identifier: string): string => {
  if (!IDENTIFIER.test(identifier)) throw new Error(`"${identifier}" is not an identifier`);
  return `"${identifier}"`;
};

export interface KonRoleSqlOptions {
  /** The role the API connects as: it is made a member, so it may `SET ROLE` to the kon's. */
  appRole: string;
  /** Of the plan's tables, those that exist. A manifest may name a table a later migration adds. */
  existingTables: ReadonlySet<string>;
  /** Sequences owned by the kon's own tables (`pg_depend`), read when applying. */
  sequences?: string[];
  schema?: string;
}

/**
 * The statements that leave the role with exactly the plan's grants. Everything it had on the
 * schema's tables is revoked first: a table dropped from the manifest stops being reachable when
 * the roles are applied again.
 */
export function konRoleSql(plan: KonGrantPlan, options: KonRoleSqlOptions): string[] {
  const schema = quoted(options.schema ?? "public");
  const role = quoted(plan.role);
  const exists = (table: string) => options.existingTables.has(table);
  const statements = [
    // CREATE ROLE has no IF NOT EXISTS.
    `DO $$ BEGIN CREATE ROLE ${role} NOLOGIN NOINHERIT; EXCEPTION WHEN duplicate_object THEN NULL; END $$`,
    `GRANT ${role} TO ${quoted(options.appRole)}`,
    `REVOKE ALL ON ALL TABLES IN SCHEMA ${schema} FROM ${role}`,
    `REVOKE ALL ON ALL SEQUENCES IN SCHEMA ${schema} FROM ${role}`,
    `GRANT USAGE ON SCHEMA ${schema} TO ${role}`,
  ];
  for (const table of plan.own.filter(exists)) {
    statements.push(
      `GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE ${schema}.${quoted(table)} TO ${role}`
    );
  }
  for (const sequence of options.sequences ?? []) {
    statements.push(`GRANT USAGE, SELECT ON SEQUENCE ${schema}.${quoted(sequence)} TO ${role}`);
  }
  for (const read of plan.reads.filter((r) => exists(r.table))) {
    const columns = read.columns ? ` (${read.columns.map(quoted).join(", ")})` : "";
    statements.push(`GRANT SELECT${columns} ON TABLE ${schema}.${quoted(read.table)} TO ${role}`);
  }
  return statements;
}

// ─────────────────────────────────────────────────────────────────────────────
// The report: what a kon's code names outside its grants
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Table names a piece of source uses where SQL or Drizzle puts a table: after FROM, JOIN, INTO,
 * UPDATE, REFERENCES, TABLE, or as the first argument of `pgTable(`. A STATIC reading: it misses
 * a name built at run time and may take a word in a comment for a table. It says where to look,
 * which is all step 0 asks; the database says the rest when a role is enforced.
 *
 * Give it the code that runs in a request. Migrations are run by the installer with its own
 * connection, not by the kon's role, so what they name is not the kon's reach.
 */
/** Words SQL puts where a table name goes: `REVOKE … FROM PUBLIC`, `DROP TABLE IF EXISTS`. */
const NOT_A_TABLE = new Set(["if", "only", "public", "select", "set", "lateral", "unnest"]);

/**
 * The tables a list of migrations leaves behind, in order: created, minus dropped, with renames
 * followed. A kon that created `cursos` and later renamed it owns `courses`, not both.
 */
export function tablesLeftBy(migrations: string[]): string[] {
  const name = String.raw`["\`]?(?:public["\`]?\.["\`]?)?([a-z_][a-z0-9_]*)["\`]?`;
  const statement = new RegExp(
    String.raw`\b(?:(create)\s+table\s+(?:if\s+not\s+exists\s+)?${name}` +
      String.raw`|(drop)\s+table\s+(?:if\s+exists\s+)?${name}` +
      String.raw`|alter\s+table\s+(?:if\s+exists\s+)?${name}\s+rename\s+to\s+${name})`,
    "gi"
  );
  const tables = new Set<string>();
  for (const sql of migrations) {
    for (const match of sql.matchAll(statement)) {
      const [, created, createdName, dropped, droppedName, renamedFrom, renamedTo] = match;
      if (created && !NOT_A_TABLE.has(createdName!.toLowerCase())) {
        tables.add(createdName!.toLowerCase());
      } else if (dropped) {
        tables.delete(droppedName!.toLowerCase());
      } else if (renamedFrom && renamedTo && tables.delete(renamedFrom.toLowerCase())) {
        tables.add(renamedTo.toLowerCase());
      }
    }
  }
  return [...tables];
}

export function tablesNamedIn(source: string, known: ReadonlySet<string>): Set<string> {
  const found = new Set<string>();
  const sqlPosition =
    /\b(?:from|join|into|update|references|table)\s+(?:only\s+|if\s+(?:not\s+)?exists\s+)?["`]?(?:public["`]?\.["`]?)?([a-z_][a-z0-9_]*)/gi;
  const drizzle = /\bpgTable\(\s*["'`]([a-z_][a-z0-9_]*)["'`]/g;
  for (const pattern of [sqlPosition, drizzle]) {
    for (const match of source.matchAll(pattern)) {
      const name = match[1]!.toLowerCase();
      if (known.has(name) && !NOT_A_TABLE.has(name)) found.add(name);
    }
  }
  return found;
}

export interface KonReachReport {
  konId: string;
  role: string;
  own: number;
  /** Named in its code, not its own and not declared: what the role would be refused. */
  undeclared: { table: string; owner: string; files: string[] }[];
  /** Declared in `database.reads` and never named: a grant nobody uses. */
  unusedReads: string[];
  /** Files that call `asSystem(` or `background(`. */
  systemCalls: number;
}

export function konReachReport(
  plan: KonGrantPlan,
  files: { path: string; source: string }[],
  /** Every known table and who owns it: a kon id, or `core`. */
  owners: ReadonlyMap<string, string>
): KonReachReport {
  const known = new Set(owners.keys());
  const reachable = new Set([...plan.own, ...plan.reads.map((read) => read.table)]);
  const outside = new Map<string, string[]>();
  const named = new Set<string>();
  let systemCalls = 0;
  for (const file of files) {
    if (/\b(?:asSystem|background)\s*\(/.test(file.source)) systemCalls++;
    for (const table of tablesNamedIn(file.source, known)) {
      named.add(table);
      if (reachable.has(table)) continue;
      outside.set(table, [...(outside.get(table) ?? []), file.path]);
    }
  }
  return {
    konId: plan.konId,
    role: plan.role,
    own: plan.own.length,
    undeclared: [...outside.entries()]
      .map(([table, paths]) => ({ table, owner: owners.get(table) ?? "?", files: paths.sort() }))
      .sort((a, b) => a.table.localeCompare(b.table)),
    unusedReads: plan.reads.map((read) => read.table).filter((table) => !named.has(table)),
    systemCalls,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Turning it on
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Whether a kon runs as its role. Two switches, both needed:
 *
 *   the installation   `KITSUDEN_KON_ROLES=enforce` in the API's environment. Whoever runs the
 *                      server created the roles (`scripts/kon-roles.ts apply`) and says so.
 *   the kon            `"database": { "isolation": "role" }` in its kon.json. Its author ran its
 *                      tests as the role and declared what it reads.
 *
 * Either one missing, the kon runs as before. Nothing is enforced by default.
 */
export function konRunsAsRole(
  manifest: KonManifestForRoles | null | undefined,
  env: Record<string, string | undefined>
): boolean {
  if (env.KITSUDEN_KON_ROLES !== "enforce") return false;
  const database = manifest?.database as { isolation?: unknown } | undefined;
  return database?.isolation === "role" && konRolesProblem(manifest ?? {}) === null;
}
