/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * SEARCH ENGINE - Full-Text + Vector Search with PGVector
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Combines traditional PostgreSQL full-text search with
 * semantic search using embeddings and PGVector.
 */

import { isUuid } from "@kitsuden/engine";
import { publishedOrOwn } from "@kitsuden/shared";
import { sql } from "drizzle-orm";
import { Hono } from "hono";

import {
  defaultSearchLanguage,
  searchConfigSql,
} from "../../../../packages/core/datasets/datasets.search";
import { db } from "../db";
import { requireAdminRole } from "../middleware/auth-guard";
import {
  generateEmbedding as generateRealEmbedding,
  hasRealEmbeddingProvider,
} from "../services/embeddings";
import { indexSource, searchKnowledge } from "../services/knowledge";
import type { AppVariables } from "../types/hono";

import { inProduction } from "./environment";
import { konSwitchedOff } from "./kon-activation";
import type { LooseBody } from "./loose-body";

// ═══════════════════════════════════════════════════════════════════════════════
// TYPES
// ═══════════════════════════════════════════════════════════════════════════════

export interface SearchOptions {
  query: string;
  datasetId?: string;
  type?: "fulltext" | "vector" | "hybrid";
  limit?: number;
  offset?: number;
  filters?: Record<string, unknown>;
  sortBy?: "relevance" | "date" | "title";
}

export interface SearchResult {
  id: string;
  title: string;
  content: string;
  type: string;
  datasetId?: string;
  score: number;
  highlights?: string[];
  metadata?: Record<string, unknown>;
  createdAt: string;
}

export interface VectorDocument {
  id: string;
  content: string;
  embedding: number[];
  metadata: Record<string, unknown>;
  datasetId?: string;
}

// ═══════════════════════════════════════════════════════════════════════════════
// FULL-TEXT SEARCH (PostgreSQL tsvector)
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Initializes the extensions required in PostgreSQL
 * Run only once during setup
 */
export async function initializeSearchExtensions(): Promise<void> {
  try {
    // Enable pgvector
    await db.execute(sql`CREATE EXTENSION IF NOT EXISTS vector`);

    // Enable pg_trgm for fuzzy search
    await db.execute(sql`CREATE EXTENSION IF NOT EXISTS pg_trgm`);

    console.log("✅ Search extensions initialized (vector, pg_trgm)");
  } catch (error) {
    console.error("Failed to initialize search extensions:", error);
    throw error;
  }
}

/**
 * Traditional full-text search
 */
export async function searchFullText(options: SearchOptions): Promise<SearchResult[]> {
  const { query, limit = 20, offset = 0 } = options;

  // Each dataset is indexed in its own language (migration 0097). The query is the OR of
  // the query in each language the searched datasets use: one constant tsquery, so the
  // GIN index still serves it. A word stemmed in another language matching by chance is
  // the price; one query per dataset would not page.
  const languages = (
    await db.execute<{ search_language: string }>(sql`
      SELECT DISTINCT d.search_language FROM data_sets d
      WHERE ${PUBLIC_DATASET_SQL}
        ${options.datasetId ? sql`AND d.id = ${options.datasetId}` : sql``}
    `)
  ).rows.map((r) => r.search_language);
  if (languages.length === 0) return [];
  const tsQuery = sql.join(
    languages.map((l) => sql`websearch_to_tsquery(${searchConfigSql(l)}, ${query})`),
    sql` || `
  );

  // `data_entries` has no `content` or `type`, and its dataset column is
  // `data_set_id`: this query answered 500 to every search. Public rows only, in
  // the SQL itself, so a page is not emptied by filtering it afterwards. The
  // headline runs on the outer query: only on the page, not on every match.
  const results = await db.execute<{
    id: string;
    title: string;
    dataset_id: string;
    score: number;
    fragment: string;
    created_at: string;
  }>(sql`
    SELECT
      m.id,
      m.title,
      m.data_set_id AS dataset_id,
      m.score,
      ts_headline(kitsuden_search_config(m.search_language), kitsuden_entry_search_text(m.title, m.data), m.query, 'MaxFragments=3,MaxWords=50,MinWords=10,StartSel="",StopSel=""') AS fragment,
      m.created_at
    FROM (
      SELECT e.id, e.title, e.data, e.data_set_id, e.created_at, d.search_language, q.query,
             ts_rank_cd(e.search_vector, q.query) AS score
      FROM data_entries e
      JOIN data_sets d ON d.id = e.data_set_id
      CROSS JOIN (SELECT ${tsQuery}) AS q(query)
      WHERE e.search_vector @@ q.query
        AND ${PUBLIC_DATASET_SQL}
        AND ${publishedOrOwn(null, "e")}
        ${options.datasetId ? sql`AND e.data_set_id = ${options.datasetId}` : sql``}
      ORDER BY score DESC, e.id
      LIMIT ${limit}
      OFFSET ${offset}
    ) m
    ORDER BY m.score DESC, m.id
  `);

  return results.rows.map((row) => ({
    id: row.id,
    title: row.title,
    content: row.fragment,
    type: "data_entry",
    datasetId: row.dataset_id,
    score: row.score,
    highlights: row.fragment ? [row.fragment] : undefined,
    createdAt: row.created_at,
  }));
}

/** A page-builder page that matches a search. */
export interface PageSearchResult {
  id: string;
  title: string;
  slug: string;
  description: string | null;
  /** Words around the match, from the title, description, meta or the visible blocks' text. */
  content: string;
  type: "page";
  score: number;
  updatedAt: string;
}

/**
 * Pages of the page builder (kon-blocks) that match `query`. Only what anyone may see: published, not
 * session-only, and only the text of blocks visible now (`is_visible` and its window). Only the string
 * values of a block's content count (`jsonb_to_tsvector`), not its keys or settings.
 *
 * Computed at query time, without a stored vector: a site has hundreds of pages, not millions of rows.
 */
export async function searchPages(
  query: string,
  limit = 10,
  executor: Pick<typeof db, "execute"> = db
): Promise<PageSearchResult[]> {
  // Pages have no language of their own: the installation's (KITSUDEN_SEARCH_LANGUAGE).
  const config = searchConfigSql(defaultSearchLanguage());
  const result = await executor.execute<{
    id: string;
    title: string;
    slug: string;
    description: string | null;
    fragment: string;
    score: number;
    updated_at: string;
  }>(sql`
    SELECT m.id, m.title, m.slug, m.description, m.updated_at,
           ts_rank_cd(m.doc, m.query) AS score,
           ts_headline(${config}, m.body, m.query,
             'MaxFragments=2,MaxWords=40,MinWords=8,StartSel="",StopSel=""') AS fragment
    FROM (
      SELECT p.id, p.title, p.slug, p.description, p.updated_at, q.query,
             concat_ws(' ', p.title, p.description, p.meta_title, p.meta_description, b.body) AS body,
             setweight(to_tsvector(${config}, concat_ws(' ', p.title, p.meta_title)), 'A')
               || setweight(to_tsvector(${config}, concat_ws(' ', p.description, p.meta_description)), 'B')
               || setweight(to_tsvector(${config}, coalesce(b.body, '')), 'C') AS doc
      FROM block_pages p
      CROSS JOIN websearch_to_tsquery(${config}, ${query}) AS q(query)
      LEFT JOIN LATERAL (
        SELECT string_agg(j.item #>> '{}', ' ') AS body
        FROM block_contents c
        CROSS JOIN LATERAL jsonb_path_query(c.content, 'strict $.**') AS j(item)
        WHERE c.page_id = p.id
          AND c.is_visible
          AND (c.visible_from IS NULL OR c.visible_from <= now())
          AND (c.visible_until IS NULL OR c.visible_until >= now())
          AND jsonb_typeof(j.item) = 'string'
      ) b ON true
      WHERE p.status = 'published' AND NOT p.require_auth
    ) m
    WHERE m.doc @@ m.query
    ORDER BY score DESC, m.id
    LIMIT ${Math.min(Math.max(limit, 1), 50)}
  `);
  return result.rows.map((row) => ({
    id: row.id,
    title: row.title,
    slug: row.slug,
    description: row.description,
    content: row.fragment,
    type: "page" as const,
    score: Number(row.score),
    updatedAt: new Date(row.updated_at).toISOString(),
  }));
}

/**
 * Fuzzy search using trigrams (for typos)
 */
export async function searchFuzzy(
  query: string,
  table: string = "data_entries",
  column: string = "title",
  limit: number = 10
): Promise<{ id: string; title: string; similarity: number }[]> {
  const results = await db.execute<{
    id: string;
    title: string;
    similarity: number;
  }>(sql`
    SELECT 
      id,
      ${sql.identifier(column)} as title,
      similarity(${sql.identifier(column)}, ${query}) as similarity
    FROM ${sql.identifier(table)}
    WHERE ${sql.identifier(column)} % ${query}
    ORDER BY similarity DESC
    LIMIT ${limit}
  `);

  return results.rows;
}

// ═══════════════════════════════════════════════════════════════════════════════
// VECTOR SEARCH (PGVector)
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Generates an embedding using the configured provider (OpenAI, Ollama).
 * Falls back to a deterministic mock if no provider is configured.
 */
export async function generateEmbedding(text: string): Promise<number[]> {
  return generateRealEmbedding(text);
}

/**
 * Before 0099 this created `vector_documents`, which held one 384-dimension vector per document. Search by meaning
 * now lives in `knowledge_passages` (services/knowledge.ts), created by migration 0099: kept so `/init` still
 * answers.
 */
export async function createVectorTable(): Promise<void> {
  const [row] = (
    (await db.execute(
      sql`SELECT to_regclass('public.knowledge_passages') IS NOT NULL AS ok`
    )) as unknown as { rows: Array<{ ok: boolean }> }
  ).rows;
  if (!row?.ok) throw new Error("knowledge_passages is missing: run the migrations (0099)");
}

/** The owner of what `/api/search/index` writes in the core's knowledge passages. */
export const SEARCH_KNOWLEDGE_OWNER = "core-search";
/** The collection of documents indexed without a dataset. */
const LOOSE_DOCUMENTS = "documents";

/**
 * Indexes a document for search by meaning: cut into passages sized to the embeddings model, each with its
 * model (services/knowledge.ts). Indexing the same id again replaces it. Returns the document's id.
 */
export async function upsertVectorDocument(
  content: string,
  metadata: Record<string, unknown> = {},
  options: {
    id?: string;
    datasetId?: string;
    sourceType?: string;
    sourceId?: string;
  } = {}
): Promise<string> {
  const id = options.id || options.sourceId || crypto.randomUUID();
  await indexSource(SEARCH_KNOWLEDGE_OWNER, {
    collection: options.datasetId || LOOSE_DOCUMENTS,
    sourceId: id,
    title: typeof metadata.title === "string" ? metadata.title : "",
    text: content,
    language: defaultSearchLanguage(),
  });
  return id;
}

/**
 * Semantic search: the passages closest in meaning (and in words) to the query, one result per document.
 * `threshold` is kept for callers and ignored: the knowledge service applies thresholds measured on real text.
 */
export async function searchVector(
  query: string,
  options: {
    datasetId?: string;
    limit?: number;
    threshold?: number;
    sourceType?: string;
  } = {}
): Promise<SearchResult[]> {
  const limit = options.limit ?? 10;
  // Without a provider the knowledge service searches by words only; in production that is not "semantic".
  if (inProduction() && !hasRealEmbeddingProvider()) return [];
  const hits = await searchKnowledge(SEARCH_KNOWLEDGE_OWNER, {
    collections: [options.datasetId || LOOSE_DOCUMENTS],
    question: query,
    limit: limit * 3,
  });
  const seen = new Set<string>();
  const out: SearchResult[] = [];
  for (const h of hits) {
    if (seen.has(h.sourceId)) continue;
    seen.add(h.sourceId);
    out.push({
      id: h.sourceId,
      title: h.title || h.text.slice(0, 100),
      content: h.text,
      type: options.sourceType || "document",
      datasetId: options.datasetId,
      score: h.score,
      createdAt: new Date(0).toISOString(),
    });
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * Hybrid search: full text and meaning, merged by place (reciprocal rank fusion). Adding the two scores, as
 * before, compared a `ts_rank` with a cosine, which share no scale.
 */
export async function searchHybrid(options: SearchOptions): Promise<SearchResult[]> {
  const limit = options.limit || 10;
  const [fulltextResults, vectorResults] = await Promise.all([
    searchFullText({ ...options, limit: limit * 2 }),
    // The semantic half is optional: a provider that fails must not take the full-text results down with it.
    searchVector(options.query, { datasetId: options.datasetId, limit: limit * 2 }).catch(
      (error) => {
        console.error("Vector search failed, using full text only:", error);
        return [] as SearchResult[];
      }
    ),
  ]);
  const merged = new Map<string, SearchResult>();
  for (const list of [fulltextResults, vectorResults]) {
    list.forEach((result, place) => {
      const share = 1 / (60 + place + 1);
      const had = merged.get(result.id);
      merged.set(
        result.id,
        had ? { ...had, score: had.score + share } : { ...result, score: share }
      );
    });
  }
  return [...merged.values()].sort((a, b) => b.score - a.score).slice(0, limit);
}

/**
 * Main unified search
 */
export async function search(options: SearchOptions): Promise<SearchResult[]> {
  const searchType = options.type || "hybrid";

  switch (searchType) {
    case "fulltext":
      return searchFullText(options);
    case "vector":
      return searchVector(options.query, {
        datasetId: options.datasetId,
        limit: options.limit,
      });
    case "hybrid":
    default:
      return searchHybrid(options);
  }
}

// ═══════════════════════════════════════════════════════════════════════════════
// ROUTES
// ═══════════════════════════════════════════════════════════════════════════════

export const searchRoutes = new Hono<{ Variables: AppVariables }>();

/**
 * What the PUBLIC search can return: dataset entries whose
 * policy is `readAccess: "public"` and without `rlsRules` (no isolation by
 * owner).
 *
 * Audit 2026-10-15: `/api/search/suggestions` (no session) returned
 * titles of ALL the rows of `data_entries`, from any dataset —
 * private, admin-only or isolated per user—, and `POST /api/search` did not
 * look at any dataset's policy. The routes mount before the session
 * middleware, so there is no user here: public is the only safe option.
 */
const PUBLIC_DATASET_SQL = sql`
  d.policy_json->>'readAccess' = 'public'
  AND COALESCE(jsonb_array_length(
    CASE WHEN jsonb_typeof(d.policy_json->'rlsRules') = 'array'
         THEN d.policy_json->'rlsRules' ELSE '[]'::jsonb END), 0) = 0`;

async function publicDatasets(): Promise<Set<string>> {
  const r = await db.execute<{ id: string }>(
    sql`SELECT d.id::text AS id FROM data_sets d WHERE ${PUBLIC_DATASET_SQL}`
  );
  return new Set(r.rows.map((f) => f.id));
}

/** Keeps only the results from public datasets (exported so it can be tested). */
export function publicResultsOnly(
  results: SearchResult[],
  publicOnes: ReadonlySet<string>
): SearchResult[] {
  return results.filter((r) => r.datasetId !== undefined && publicOnes.has(String(r.datasetId)));
}

/** Longest `query` of the public search (same limit as the model search). */
export const MAX_SEARCH_QUERY_CHARS = 2000;

/** Deepest page of the public search: a large OFFSET still walks every match. */
export const MAX_SEARCH_OFFSET = 10_000;

/**
 * POST /api/search - Unified search
 */
searchRoutes.post("/", async (c) => {
  const body = await c.req.json<LooseBody>().catch(() => null);
  if (body === null || typeof body !== "object") {
    return c.json({ error: "Body must be a JSON object" }, 400);
  }
  if (typeof body.query === "string" && body.query.length > MAX_SEARCH_QUERY_CHARS) {
    return c.json({ error: `Query must be at most ${MAX_SEARCH_QUERY_CHARS} characters` }, 400);
  }
  if (body.query !== undefined && typeof body.query !== "string") {
    return c.json({ error: "Query must be a string" }, 400);
  }
  const limit = body.limit === undefined ? 20 : Number(body.limit);
  const offset = body.offset === undefined ? 0 : Number(body.offset);
  if (!Number.isInteger(limit) || limit < 1) {
    return c.json({ error: "Limit must be a positive integer" }, 400);
  }
  if (!Number.isInteger(offset) || offset < 0 || offset > MAX_SEARCH_OFFSET) {
    return c.json({ error: `Offset must be an integer from 0 to ${MAX_SEARCH_OFFSET}` }, 400);
  }
  if (body.type !== undefined && !["fulltext", "vector", "hybrid"].includes(body.type)) {
    return c.json({ error: "Type must be fulltext, vector or hybrid" }, 400);
  }
  if (body.datasetId !== undefined && !isUuid(String(body.datasetId))) {
    return c.json({ error: "datasetId must be a UUID" }, 400);
  }
  const options: SearchOptions = {
    query: body.query,
    type: body.type || "hybrid",
    limit: Math.min(limit, 100),
    offset,
    datasetId: body.datasetId,
    filters: body.filters,
    sortBy: body.sortBy || "relevance",
  };

  if (!options.query || options.query.length < 2) {
    return c.json({ error: "Query must be at least 2 characters" }, 400);
  }

  // Pages of the page builder answer in their own list: their scores do not compare with the entries'
  // (another ranking, and the vector one for hybrid), and mixing them would break `results` paging.
  // Only on the first page, without a dataset filter, and while kon-blocks is on.
  const wantsPages =
    offset === 0 &&
    !options.datasetId &&
    body.pages !== false &&
    !(await konSwitchedOff("kon-blocks").catch(() => false));

  try {
    const [found, datasets, pages] = await Promise.all([
      search(options),
      publicDatasets(),
      wantsPages ? searchPages(options.query, 10).catch(() => []) : Promise.resolve([]),
    ]);
    const results = publicResultsOnly(found, datasets);
    return c.json({
      results,
      total: results.length,
      pages,
      query: options.query,
      type: options.type,
    });
  } catch (error) {
    console.error("Search error:", error);
    return c.json({ error: "Search failed" }, 500);
  }
});

/**
 * GET /api/search/suggestions - Autocomplete
 */
searchRoutes.get("/suggestions", async (c) => {
  const query = c.req.query("q") || "";
  const limit = Math.min(Number(c.req.query("limit")) || 5, 10);

  if (query.length < 2) {
    return c.json({ suggestions: [] });
  }

  try {
    // Quick fuzzy search, ONLY over public datasets (see above)
    const results = (
      await db.execute<{ id: string; title: string; similarity: number }>(sql`
        SELECT e.id, e.title, similarity(e.title, ${query}) AS similarity
        FROM data_entries e
        JOIN data_sets d ON d.id = e.data_set_id
        WHERE e.title % ${query} AND ${PUBLIC_DATASET_SQL} AND ${publishedOrOwn(null, "e")}
        ORDER BY similarity DESC
        LIMIT ${limit}
      `)
    ).rows;

    return c.json({
      suggestions: results.map((r) => ({
        text: r.title,
        similarity: r.similarity,
      })),
    });
  } catch (error) {
    return c.json({ suggestions: [] });
  }
});

/**
 * POST /api/search/index - Index content (for admins)
 */
searchRoutes.post("/index", requireAdminRole, async (c) => {
  const body = await c.req.json<LooseBody>();

  try {
    const id = await upsertVectorDocument(body.content, body.metadata, {
      id: body.id,
      datasetId: body.datasetId,
      sourceType: body.sourceType,
      sourceId: body.sourceId,
    });

    return c.json({ success: true, id });
  } catch (error) {
    console.error("Index error:", error);
    return c.json({ error: "Failed to index document" }, 500);
  }
});

/**
 * GET /api/search/stats - Search statistics
 */
searchRoutes.get("/stats", requireAdminRole, async (c) => {
  try {
    const [vectorCount, tableInfo] = await Promise.all([
      db.execute<{ count: number }>(
        sql`SELECT COUNT(DISTINCT (collection, source_id))::int AS count FROM knowledge_passages
             WHERE owner = ${SEARCH_KNOWLEDGE_OWNER}`
      ),
      db.execute<{ tablename: string; hassearch: boolean }>(sql`
        SELECT 
          tablename,
          EXISTS (
            SELECT 1 FROM pg_indexes 
            WHERE tablename = c.relname AND indexdef LIKE '%gin%'
          ) as hassearch
        FROM pg_tables t
        JOIN pg_class c ON c.relname = t.tablename
        WHERE schemaname = 'public'
      `),
    ]);

    return c.json({
      vectorDocuments: vectorCount.rows[0]?.count || 0,
      indexedTables: tableInfo.rows.filter((r) => r.hassearch).map((r) => r.tablename),
    });
  } catch (error) {
    return c.json({ error: "Failed to get stats" }, 500);
  }
});

/**
 * POST /api/search/init - Initialize search (setup)
 */
searchRoutes.post("/init", requireAdminRole, async (c) => {
  try {
    await initializeSearchExtensions();
    await createVectorTable();

    return c.json({ success: true, message: "Search initialized successfully" });
  } catch (error) {
    console.error("Init error:", error);
    return c.json({ error: "Failed to initialize search" }, 500);
  }
});
