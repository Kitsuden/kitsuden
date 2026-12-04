/**
 * DataSets — search, facets and comparison between entries
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * The three things `datasets` was missing for a dataset to be
 * QUERYABLE and not just listable. Until now `/:id/entries` filtered by `status` and
 * `limit`, and nothing else: to find something you had to fetch the thousand entries and
 * search them on the client.
 *
 * ── WHY IT IS HERE AND NOT IN A KON ────────────────────────────────────────
 *
 * It was first written as a separate kon (`kon-gamedata`) with its own tables
 * `game_datasets` / `game_entities`. That was a mistake: it duplicated the store that
 * already exists here, and worse — `datasets.indexes.ts` already generates B-tree indexes
 * over `(data->>'field')` and GIN with `gin_trgm_ops`, which is exactly the
 * problem those dedicated columns tried to solve.
 *
 * Two places where "an entity" lives do not give an error the day someone imports
 * into one and searches the other. They give zero results, which is worse.
 *
 * And searching, faceting and knowing where a dataset came from are not needs of
 * video game data: any dataset has them. That is why they go in the core.
 */

import { and, asc, desc, eq, getTableColumns, inArray, or, sql, type SQL } from "drizzle-orm";

import { dataEntries } from "./datasets.schema";

/**
 * The languages a dataset can be searched in: PostgreSQL 16's built-in text search
 * configurations. `simple` does no stemming (codes, names, mixed languages).
 *
 * Migration 0097 makes an accent-folding copy of each (`kitsuden_<name>`), and
 * `kitsuden_search_config()` falls back to `simple` for a name the server lacks.
 */
export const SEARCH_LANGUAGES = [
  "simple",
  "arabic",
  "armenian",
  "basque",
  "catalan",
  "danish",
  "dutch",
  "english",
  "finnish",
  "french",
  "german",
  "greek",
  "hindi",
  "hungarian",
  "indonesian",
  "irish",
  "italian",
  "lithuanian",
  "nepali",
  "norwegian",
  "portuguese",
  "romanian",
  "russian",
  "serbian",
  "spanish",
  "swedish",
  "tamil",
  "turkish",
  "yiddish",
] as const;

export type SearchLanguage = (typeof SEARCH_LANGUAGES)[number];

export function isSearchLanguage(v: unknown): v is SearchLanguage {
  return typeof v === "string" && (SEARCH_LANGUAGES as readonly string[]).includes(v);
}

/**
 * The installation's language for a new dataset that names none, and for searching
 * pages: `KITSUDEN_SEARCH_LANGUAGE`, else `english` (what every dataset had before 0097).
 * A value outside `SEARCH_LANGUAGES` is ignored, not trusted.
 */
export function defaultSearchLanguage(): SearchLanguage {
  const v = process.env.KITSUDEN_SEARCH_LANGUAGE?.trim().toLowerCase();
  return isSearchLanguage(v) ? v : "english";
}

/** The text search configuration of a language, as SQL. */
export function searchConfigSql(language: string): SQL {
  return sql`kitsuden_search_config(${language})`;
}

/** How much of an entry a search returns around the match. */
const FRAGMENT_OPTIONS = 'MaxFragments=2,MaxWords=30,MinWords=8,StartSel="",StopSel=""';

/**
 * Normalizes text for searching: no accents, no uppercase, no punctuation.
 *
 * Without this, searching "talisman" does not find "Talismán" and "wolfs" does not find
 * "Wolf's". It is the difference between a search engine and a text box that almost
 * never hits.
 */
export function normalizeText(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export interface FieldFilter {
  /** Field inside `data`, or `title` / `status` for the table's own columns. */
  field: string;
  /** Exact equality. */
  equal?: string;
  min?: number;
  max?: number;
}

/**
 * `damage:100..500,slot:helmet,weight:..6.5` → filters.
 *
 * It throws instead of ignoring what it does not understand: a badly written filter that is
 * silently skipped returns MORE results than requested, and whoever reads it believes
 * it has filtered.
 */
export function readFilters(raw: string | undefined): FieldFilter[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => {
      const cut = p.indexOf(":");
      if (cut <= 0) {
        throw new Error(`Malformed filter: "${p}". Use field:value or field:min..max`);
      }
      const field = p.slice(0, cut);
      const value = p.slice(cut + 1);

      if (!value.includes("..")) return { field, equal: value };

      const [min, max] = value.split("..");
      const num = (x: string | undefined) => {
        if (!x) return undefined;
        const n = Number(x);
        if (!Number.isFinite(n)) throw new Error(`"${x}" is not a number in the filter "${p}"`);
        return n;
      };
      return { field, min: num(min), max: num(max) };
    });
}

/** Own columns of `data_entries`; the rest live inside `data`. */
const OWN_COLUMNS = new Set(["title", "status"]);

/**
 * SQL condition for a filter.
 *
 * `data` fields are read with `data->>'field'`, which is the SAME expression
 * that `datasets.indexes.ts` indexes. Writing it differently here (with `data#>>` or
 * with a different cast) would stop Postgres from using the index and the query
 * would go from milliseconds to seconds without anything failing.
 */
export function filterCondition(f: FieldFilter): SQL {
  const own = OWN_COLUMNS.has(f.field);
  const expr = own
    ? sql.identifier(f.field === "title" ? "title" : "status")
    : sql`data->>${f.field}`;

  if (f.equal !== undefined) return sql`${expr} = ${f.equal}`;

  const parts: SQL[] = [];
  if (f.min !== undefined) parts.push(sql`(${expr})::numeric >= ${f.min}`);
  if (f.max !== undefined) parts.push(sql`(${expr})::numeric <= ${f.max}`);
  // A numeric filter on something that does not declare the field does NOT pass: if you search
  // "damage > 100" and things without damage show up, you believe they were compared.
  parts.push(sql`${expr} IS NOT NULL`);
  return sql.join(parts, sql` AND `);
}

export interface SearchOptions {
  dataSetId: string;
  /**
   * Free text, in web search syntax (`"exact phrase"`, `or`, `-word`). Matches the title
   * and the values of `data` in the dataset's language, or every word inside the title.
   */
  q?: string;
  /** The dataset's `searchLanguage`. `english` when missing. */
  language?: string;
  /**
   * `match`: each row carries only `id`, `title`, `status` and `match`. Whoever only needs
   * to know WHICH rows matched and why (an agent) does not pay for every `data`.
   */
  fields?: "match";
  filters?: FieldFilter[];
  /** Fields to count facets on. */
  facets?: string[];
  limit?: number;
  offset?: number;
  status?: string;
  /**
   * Hybrid mode: entry ids the core's knowledge search found by meaning for `q`, best first. They count as
   * matches next to the word matches, and the two orders are merged by place (reciprocal rank fusion). Only the
   * best `HYBRID_WINDOW` matches are ranked, so `offset` stops there.
   */
  meaningIds?: string[];
  /**
   * Extra condition the route ALWAYS requires (the dataset's `rlsRules` for
   * anyone not on the team). Before, search applied no policy.
   */
  rls?: SQL;
}

/** Limits of a search: what arrives in the URL does not decide how hard the database works. */
export const SEARCH_LIMITS = { filters: 20, words: 10, offset: 100_000 } as const;

export interface Facet {
  field: string;
  values: { value: string; count: number }[];
}

export interface SearchResult<T> {
  data: T[];
  total: number;
  facets: Facet[];
}

/** Why a row matched a text search: its rank and the words around the match. */
export interface EntryMatch {
  /** `ts_rank_cd`: only comparable within one search. 0 for a title-only match. */
  score: number;
  /** Hybrid mode: it was found by meaning (alone, or as well as by words). */
  byMeaning?: boolean;
  /** Up to two passages of the title and values that hold the match. */
  fragment: string;
}

/** A found row: the whole entry, or only its id, title and status with `fields: "match"`. */
export type FoundEntry = (
  typeof dataEntries.$inferSelect | Pick<typeof dataEntries.$inferSelect, "id" | "title" | "status">
) & { match?: EntryMatch };

/**
 * Searches the entries of a dataset.
 *
 * ── FACETS ARE COUNTED IN THE DATABASE ─────────────────────────────────────
 *
 * It is tempting to fetch the rows and count them in JS. It works with five hundred and
 * falls over with fifty thousand — and a game's item catalog has fifty
 * thousand. Each facet is a `GROUP BY` over the indexed expression.
 *
 * ── AND THEY ARE COUNTED OVER THE ALREADY-FILTERED RESULT ──────────────────
 *
 * Except for the facet itself. This is what makes the numbers on the left
 * match what is shown: a facet counted over the total says
 * "Legendary (146)" and then shows three.
 */
/**
 * The rows of a `db.execute`. With the `pg` driver (the production one) it returns
 * `{ rows, … }`, not an array: `const [{ n }] = await db.execute(…)` blew up
 * with "is not iterable" and search answered 500 as soon as there was a real
 * dataset (found by Schemathesis). Other drivers give the array.
 */
export function rowsOf<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  const rows = (result as { rows?: unknown } | null | undefined)?.rows;
  return Array.isArray(rows) ? (rows as T[]) : [];
}

/** Matches a hybrid search ranks: the merged order is computed over these, then `offset` and `limit` apply. */
export const HYBRID_WINDOW = 200;
const RRF_K = 60;

export async function searchEntries(
  db: {
    select: (...a: unknown[]) => any;
    execute: (q: SQL) => Promise<unknown>;
  },
  options: SearchOptions
): Promise<SearchResult<FoundEntry>> {
  const { dataSetId, q, filters: filters = [], facets: facets = [], status, rls } = options;
  const limit = Math.min(Math.max(options.limit ?? 50, 1), 500);
  const offset = Math.min(Math.max(options.offset ?? 0, 0), SEARCH_LIMITS.offset);
  if (filters.length > SEARCH_LIMITS.filters) {
    throw new Error(`At most ${SEARCH_LIMITS.filters} filters per search`);
  }

  const fixed: SQL[] = [eq(dataEntries.dataSetId, dataSetId)];
  if (status) fixed.push(eq(dataEntries.status, status));
  if (rls) fixed.push(rls);
  const filtered = filters.map((f) => ({ field: f.field, condition: filterCondition(f) }));

  /**
   * ── TEXT: THE INDEX IN THE DATASET'S LANGUAGE, OR EVERY WORD IN THE TITLE ──
   *
   * `search_vector` (migration 0097) holds the title and the VALUES of `data`, stemmed in
   * the dataset's language with accents folded: "personaje" finds "Personajes" and "guia"
   * finds "Guía". It does not match half a word, and someone typing ("swo") expects that,
   * so a row whose title holds every word (`ILIKE`, which `gin_trgm_ops` indexes) also
   * counts: "sword fire" still finds "Flaming Sword of Fire".
   */
  const text = q?.trim().slice(0, 500);
  const config = searchConfigSql(options.language ?? "english");
  const tsQuery = text ? sql`websearch_to_tsquery(${config}, ${text})` : undefined;
  let textCondition: SQL | undefined;
  let wordCondition: SQL | undefined;
  const meaningIds = text ? (options.meaningIds ?? []).slice(0, HYBRID_WINDOW) : [];
  const hybrid = meaningIds.length > 0;
  if (text && tsQuery) {
    const words = normalizeText(text).split(" ").filter(Boolean).slice(0, SEARCH_LIMITS.words);
    const inTitle = words.length
      ? and(...words.map((w) => sql`${dataEntries.title} ILIKE ${"%" + w + "%"}`))
      : undefined;
    wordCondition = inTitle
      ? or(sql`search_vector @@ ${tsQuery}`, inTitle)!
      : sql`search_vector @@ ${tsQuery}`;
    textCondition = hybrid
      ? or(wordCondition, inArray(dataEntries.id, meaningIds))!
      : wordCondition;
  }

  const conditions: SQL[] = [
    ...fixed,
    ...filtered.map((f) => f.condition),
    ...(textCondition ? [textCondition] : []),
  ];
  const where = and(...conditions)!;

  const columns = getTableColumns(dataEntries);
  const matchColumns = tsQuery
    ? {
        _score: sql<number>`COALESCE(ts_rank_cd(search_vector, ${tsQuery}), 0)`.as("_score"),
        // Postgres computes an expensive output column after ORDER BY … LIMIT: only for the page.
        _fragment:
          sql<string>`ts_headline(${config}, kitsuden_entry_search_text(title, data), ${tsQuery}, ${FRAGMENT_OPTIONS})`.as(
            "_fragment"
          ),
        ...(hybrid && wordCondition
          ? { _words: sql<boolean>`(${wordCondition})`.as("_words") }
          : {}),
      }
    : {};
  const base =
    options.fields === "match"
      ? { id: columns.id, title: columns.title, status: columns.status }
      : columns;

  let query = db
    .select({ ...base, ...matchColumns })
    .from(dataEntries)
    .where(where);
  if (tsQuery) {
    query = query.orderBy(desc(sql`_score`), asc(dataEntries.sortOrder), asc(dataEntries.id));
  }
  type Raw = Record<string, unknown> & {
    _score?: number;
    _fragment?: string;
    _words?: boolean;
    _byMeaning?: boolean;
  };
  let raw: Raw[];
  if (hybrid) {
    // Every match of the window, then the two orders merged by place: a cosine and a word rank do not compare.
    const window = (await query.limit(HYBRID_WINDOW)) as Raw[];
    const share = new Map<string, number>();
    window
      .filter((r) => r._words)
      .forEach((r, place) => share.set(String(r.id), 1 / (RRF_K + place + 1)));
    const present = new Set(window.map((r) => String(r.id)));
    meaningIds
      .filter((id) => present.has(id))
      .forEach((id, place) => share.set(id, (share.get(id) ?? 0) + 1 / (RRF_K + place + 1)));
    const meaning = new Set(meaningIds);
    raw = window
      .sort((a, b) => (share.get(String(b.id)) ?? 0) - (share.get(String(a.id)) ?? 0))
      .slice(offset, offset + limit)
      .map((r) => ({ ...r, _byMeaning: meaning.has(String(r.id)) }));
  } else {
    raw = (await query.limit(limit).offset(offset)) as Raw[];
  }
  const rows = raw.map(({ _score, _fragment, _words: _w, _byMeaning, ...row }) =>
    tsQuery
      ? {
          ...row,
          match: {
            score: Number(_score ?? 0),
            fragment: String(_fragment ?? ""),
            ...(hybrid ? { byMeaning: Boolean(_byMeaning) } : {}),
          },
        }
      : row
  ) as FoundEntry[];

  const [{ n }] = rowsOf<{ n: number }>(
    await db.execute(sql`SELECT COUNT(*)::int AS n FROM data_entries WHERE ${where}`)
  );

  const output: Facet[] = [];
  for (const field of facets) {
    /**
     * The facet is counted WITHOUT its own filter.
     *
     * If you are filtering by "rarity: legendary", the rarity facet has to
     * keep showing how many epics there are — otherwise you cannot change option
     * without blindly removing the filter. The other facets do respect the filter.
     */
    // (It found its own filter by position, which the text words, added after the
    // filters, shifted: with `q` the facet dropped a different filter.)
    const others = [
      ...fixed,
      ...filtered.filter((f) => f.field !== field).map((f) => f.condition),
      ...(textCondition ? [textCondition] : []),
    ];
    const expr = OWN_COLUMNS.has(field) ? sql.identifier(field) : sql`data->>${field}`;

    const groups = rowsOf<{ value: string; n: number }>(
      await db.execute(
        sql`SELECT ${expr} AS value, COUNT(*)::int AS n
            FROM data_entries
            WHERE ${and(...others)!} AND ${expr} IS NOT NULL
            GROUP BY 1 ORDER BY 2 DESC, 1 ASC LIMIT 100`
      )
    );

    output.push({
      field,
      values: groups.map((g) => ({ value: String(g.value), count: g.n })),
    });
  }

  return { data: rows, total: n ?? 0, facets: output };
}

export interface FieldDifference {
  field: string;
  /** `entryId` → value. */
  values: Record<string, unknown>;
}

/**
 * Compares several DIFFERENT entries field by field.
 *
 * Not to be confused with `compareSnapshots`, which compares two versions of THE SAME
 * entry. This is the product comparator: "how do these three
 * swords differ?".
 *
 * It returns only the fields where there is a difference. Showing all forty rows when
 * thirty-eight are identical hides the answer in noise, and the
 * question that brings someone to a comparator is exactly that.
 */
export function compareInputs(
  inputs: { id: string; title: string; data: Record<string, unknown> | null }[]
): FieldDifference[] {
  const fields = new Set<string>();
  for (const e of inputs) for (const k of Object.keys(e.data ?? {})) fields.add(k);

  return [...fields]
    .sort()
    .map((field) => {
      const values: Record<string, unknown> = {};
      for (const e of inputs) values[e.id] = (e.data ?? {})[field] ?? null;
      return { field, values };
    })
    .filter((f) => {
      const vs = Object.values(f.values).map((v) => JSON.stringify(v));
      // A field that neither declares is not a difference.
      return new Set(vs).size > 1;
    });
}
