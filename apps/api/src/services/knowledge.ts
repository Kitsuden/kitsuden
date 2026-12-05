/**
 * Knowledge: passages every kon and every dataset search the same way
 * ============================================================================
 *
 * A text is cut into passages along paragraph and sentence boundaries, with a little overlap so an idea split
 * across two passages is found from either. A passage is as long as the embeddings model reads: the local
 * multilingual model reads 128 tokens and its server cuts the rest without an error. Without that number, 800
 * characters.
 *
 * A question is searched two ways and the two lists are merged by place (reciprocal rank fusion):
 *   - by meaning, with the core's embeddings provider: the closest passages made by the model in use. Each passage
 *     stores the model that embedded it; two models' vectors are not comparable, even of the same size.
 *   - by words, in the source's language (`kitsuden_<language>` from 0097, accents folded): a product code, a
 *     reference or a rare name is found by its letters, where meaning misses it.
 * With a reranking model (`RERANK_URL`) the best twelve are put in order by reading the question and each
 * passage together, and those it finds unrelated are dropped. Without an embeddings provider the words alone
 * decide: a made-up vector would look like a match.
 *
 * Measured with kon-chat, where this was born, on a shop's help pages in Spanish (12 questions and 3 unrelated):
 * one vector per document found the right page first 10/12 times; passages and both searches 12/12; with the
 * reranker 11/12, and the 3 unrelated questions got nothing instead of a wrong page (docs/agents/local-ai.md).
 *
 * Who sees what: `owner` is a kon id or `datasets`, set by the core (`ctx.knowledge` is bound to the kon in
 * lib/kon-setup.ts). Every statement runs as the system, after the caller was authorized by whoever calls
 * this: the table is system-only (migration 0099).
 */

import { sql, type SQL } from "drizzle-orm";

import { asSystem, theRequestDb } from "../../../../packages/engine/src/rls-request";
import { db } from "../db";

import {
  embeddingModelInfo,
  generateEmbeddings,
  hasRealEmbeddingProvider,
  hasReranker,
  rerank,
} from "./embeddings";

/** The column's size: smaller models are zero-padded, as agent_memory does (0098). */
export const KNOWLEDGE_DIMENSIONS = 1536;
const TARGET = 800;
/** Characters per token, low on purpose: Spanish runs about four with the multilingual tokenizers, numbers fewer. */
const CHARS_PER_TOKEN = 3;
/** The title goes before each passage when it is embedded, cut to this. */
const TITLE_IN_VECTOR = 60;
const MIN_PASSAGE = 200;
/** About what a model reads before a question: more, shorter passages when they are short. */
const CONTEXT_CHARS = 3200;
/** Passages each search brings to the merge and to the reranker. */
const CANDIDATES = 20;
/** The usual constant of reciprocal rank fusion: a passage's share is 1 / (60 + its place). */
const RRF_K = 60;
/** One insert per source: a 640 KB text at the local model's size. Longer texts are split by the caller. */
export const MAX_PASSAGES_PER_SOURCE = 2000;
const MAX_COLLECTIONS = 50;
/** A passage found by words must share at least this part of the question's words. */
const WORD_COVERAGE = 0.3;
/**
 * Below this cosine a passage is not taken as related by meaning. Measured with the local multilingual model:
 * right passages scored 0.30 to 0.82, but an unrelated question ("the weather in Madrid") reached 0.47, so no cut
 * separates them; the words and the reranker do that work.
 */
const MIN_SIMILARITY = 0.2;
/**
 * Below this a reranker's score (0 to 1 with text-embeddings-inference) means unrelated. Measured with
 * mmarco-mMiniLMv2: the best passage for an unrelated question scored 0.001 to 0.015, right ones mostly 0.06 to
 * 1.0 but one 0.032. 0.05 dropped it.
 */
const MIN_RELEVANCE = 0.02;
/** Passages the reranker reads: about 70 ms each on a CPU, so the best of the merged list only. */
const RERANKED = 12;

const LANGUAGE = /^[a-z][a-z_]{1,19}$/;

export class KnowledgeError extends Error {
  constructor(
    message: string,
    readonly code: "invalid" | "too-much"
  ) {
    super(message);
    this.name = "KnowledgeError";
  }
}

/** How long a passage may be for a model that reads `maxInputTokens`. */
export function passageSize(maxInputTokens: number | null | undefined): number {
  if (!maxInputTokens) return TARGET;
  return Math.max(
    MIN_PASSAGE,
    Math.min(TARGET, maxInputTokens * CHARS_PER_TOKEN - TITLE_IN_VECTOR - 4)
  );
}

/** Paragraphs first, then sentences, then hard cuts: a passage ends where a reader would pause. */
export function chunkText(text: string, target: number = TARGET): string[] {
  const overlap = Math.round(target * 0.15);
  const clean = text.replace(/\r\n?/g, "\n").trim();
  if (!clean) return [];
  const pieces: string[] = [];
  for (const paragraph of clean.split(/\n\s*\n/)) {
    if (paragraph.length <= target) pieces.push(paragraph.trim());
    else {
      for (const sentence of paragraph.split(/(?<=[.!?])\s+/)) {
        for (let i = 0; i < sentence.length; i += target)
          pieces.push(sentence.slice(i, i + target).trim());
      }
    }
  }
  const chunks: string[] = [];
  let current = "";
  for (const piece of pieces.filter(Boolean)) {
    if (current && current.length + piece.length + 2 > target) {
      chunks.push(current);
      const carried = current.slice(-overlap).replace(/^\S*\s/, "");
      // The carried tail and the next piece must still fit, or the passage outgrows what the model reads.
      current =
        carried && carried.length + piece.length + 2 <= target ? `${carried}\n\n${piece}` : piece;
    } else current = current ? `${current}\n\n${piece}` : piece;
  }
  if (current) chunks.push(current);
  return chunks;
}

/** Words too common to tell passages apart, in Spanish, English and Portuguese (accents already removed). */
const STOPWORDS = new Set(
  (
    "que los las del por con para una uno unos unas como mas pero sus este esta esto estos estas ese esa eso hay son fue ser han muy sin " +
    "sobre entre cuando donde cual cuales quien cuanto cuanta cuantos cuantas puedo puede tiene tengo hacer hago estan todo toda todos " +
    "tambien porque nos les ella ellos usted ustedes mis tus algo alguna alguno " +
    "the and for are was were what which who whom how why when where can could does did has have had with from this that these those " +
    "there their your you our but not any all into about will would should please its " +
    "nao sim umas dos das seu sua seus suas essa isso isto ele elas eles voce voces qual quais quanto tem ter sao pelo pela"
  ).split(" ")
);

/** The words of a question that can tell passages apart: no accents, no common words, short ones only with a digit. */
export function questionWords(text: string): string[] {
  return [
    ...new Set(
      text
        .toLowerCase()
        .normalize("NFD")
        .replace(/[̀-ͯ]/g, "")
        .split(/[^a-z0-9]+/)
        .filter((w) => (w.length > 2 || /\d/.test(w)) && !STOPWORDS.has(w))
    ),
  ].slice(0, 32);
}

/**
 * The text whose words are indexed. Postgres reads `KB-10` as the word `kb` and the signed number `-10`, so a
 * question with `10` or `KB 10` would miss the product code: a hyphen between a letter or digit and a digit is
 * read as a space. A minus sign after a space (`-10 °C`) is left alone.
 */
export const wordsText = (title: string, text: string): string =>
  `${title} ${text}`.replace(/([\p{L}\p{N}])-(?=\p{N})/gu, "$1 ");

const textForVector = (title: string, passage: string) =>
  title ? `${title.slice(0, TITLE_IN_VECTOR)}\n\n${passage}` : passage;

const literal = (v: number[]) => `[${v.map((x) => (Number.isFinite(x) ? x : 0)).join(",")}]`;

function padded(vector: number[]): number[] {
  if (vector.length > KNOWLEDGE_DIMENSIONS) {
    throw new Error(
      `The embeddings model gives ${vector.length} dimensions; knowledge passages hold ${KNOWLEDGE_DIMENSIONS}`
    );
  }
  return vector.length === KNOWLEDGE_DIMENSIONS
    ? vector
    : [...vector, ...new Array<number>(KNOWLEDGE_DIMENSIONS - vector.length).fill(0)];
}

/** The model that embeds now; null without a real provider. A failure to learn it is a failure to embed. */
async function currentModel(): Promise<{ name: string; maxInputTokens: number | null } | null> {
  if (!hasRealEmbeddingProvider()) return null;
  return embeddingModelInfo();
}

type Rows = { rows?: Record<string, unknown>[] } | Record<string, unknown>[];
const rowsOf = (r: unknown): Record<string, unknown>[] =>
  Array.isArray(r) ? (r as Record<string, unknown>[]) : ((r as Rows & { rows?: [] }).rows ?? []);

const requestDb = theRequestDb(db);
const runSql = (query: SQL) => asSystem(async () => rowsOf(await requestDb.execute(query)));

function checkName(what: string, value: unknown, max = 255): string {
  if (typeof value !== "string" || value.length === 0 || value.length > max) {
    throw new KnowledgeError(`${what} must be a text of 1 to ${max} characters`, "invalid");
  }
  return value;
}

function checkLanguage(value: unknown): string {
  if (value === undefined || value === null || value === "") return "simple";
  if (typeof value !== "string" || !LANGUAGE.test(value)) {
    throw new KnowledgeError(
      "language must be a text search configuration name (english, spanish, simple…)",
      "invalid"
    );
  }
  return value;
}

// ─── Writing ─────────────────────────────────────────────────────────────────

export interface KnowledgeSource {
  collection: string;
  sourceId: string;
  title?: string;
  text: string;
  /** NULL or absent: every search of the collection finds it. A value: only searches that name it. */
  scope?: string | null;
  /** PostgreSQL text search configuration of the text (0097): `english`, `spanish`, … Default `simple`. */
  language?: string;
}

export interface Indexed {
  passages: number;
  /** Whether the passages got vectors: false without an embeddings provider (words only). */
  embedded: boolean;
  /** `<model>/<dimensions>` that made the vectors, or null. */
  model: string | null;
}

/**
 * Replaces a source's passages. Embeds first, so a provider that fails leaves the old passages in place; then one
 * statement deletes and inserts, so a reader never sees the source half-written.
 */
export async function indexSource(owner: string, source: KnowledgeSource): Promise<Indexed> {
  checkName("owner", owner, 100);
  const collection = checkName("collection", source.collection);
  const sourceId = checkName("sourceId", source.sourceId);
  const scope = source.scope == null ? null : checkName("scope", source.scope);
  const language = checkLanguage(source.language);
  if (typeof source.text !== "string") throw new KnowledgeError("text must be a text", "invalid");
  const title = typeof source.title === "string" ? source.title.slice(0, 500) : "";

  const model = await currentModel();
  const passages = chunkText(source.text, passageSize(model?.maxInputTokens));
  if (passages.length > MAX_PASSAGES_PER_SOURCE) {
    throw new KnowledgeError(
      `A source holds at most ${MAX_PASSAGES_PER_SOURCE} passages; this text makes ${passages.length}. Split it.`,
      "too-much"
    );
  }
  const vectors =
    model && passages.length
      ? (await generateEmbeddings(passages.map((p) => textForVector(title, p)))).map(padded)
      : null;

  const gone = sql`DELETE FROM knowledge_passages
     WHERE owner = ${owner} AND collection = ${collection} AND source_id = ${sourceId}`;
  if (passages.length === 0) {
    await runSql(gone);
    return { passages: 0, embedded: false, model: null };
  }
  const values = sql.join(
    passages.map((text, position) => {
      const vector = vectors?.[position];
      return sql`(${owner}, ${collection}, ${sourceId}, ${scope}, ${position}, ${title}, ${text}, ${language},
        to_tsvector(kitsuden_search_config(${language}), ${wordsText(title, text)}),
        ${vector ? sql`${literal(vector)}::vector` : sql`NULL`}, ${vector ? model!.name : null})`;
    }),
    sql`, `
  );
  await runSql(sql`WITH gone AS (${gone})
    INSERT INTO knowledge_passages
      (owner, collection, source_id, scope, position, title, text, language, words, embedding, embedding_model)
    VALUES ${values}`);
  return { passages: passages.length, embedded: !!vectors, model: vectors ? model!.name : null };
}

/** Drops a source's passages, or a whole collection's without `sourceId`. Returns how many went. */
export async function removeKnowledge(
  owner: string,
  collection: string,
  sourceId?: string
): Promise<number> {
  checkName("owner", owner, 100);
  checkName("collection", collection);
  const rows = await runSql(sql`WITH gone AS (
      DELETE FROM knowledge_passages
       WHERE owner = ${owner} AND collection = ${collection}
         ${sourceId === undefined ? sql`` : sql`AND source_id = ${checkName("sourceId", sourceId)}`}
       RETURNING 1)
    SELECT count(*)::int AS n FROM gone`);
  return Number(rows[0]?.n ?? 0);
}

export interface KnowledgeStatus {
  passages: number;
  sources: number;
  /** Passages whose vector is not the current model's (or that have none while a provider exists): reindex them. */
  stale: number;
  /** The model that embeds now, or null. */
  model: string | null;
}

/** How a collection stands against the model in use: what a "reindex" button needs to know. */
export async function knowledgeStatus(owner: string, collection: string): Promise<KnowledgeStatus> {
  checkName("owner", owner, 100);
  checkName("collection", collection);
  const model = await currentModel().catch(() => null);
  const rows = await runSql(sql`SELECT count(*)::int AS passages,
        count(DISTINCT source_id)::int AS sources,
        count(*) FILTER (WHERE ${model?.name ?? null}::text IS NOT NULL
                           AND embedding_model IS DISTINCT FROM ${model?.name ?? null})::int AS stale
      FROM knowledge_passages WHERE owner = ${owner} AND collection = ${collection}`);
  return {
    passages: Number(rows[0]?.passages ?? 0),
    sources: Number(rows[0]?.sources ?? 0),
    stale: Number(rows[0]?.stale ?? 0),
    model: model?.name ?? null,
  };
}

// ─── Searching ───────────────────────────────────────────────────────────────

export interface KnowledgeQuery {
  collections: string[];
  question: string;
  /** Also passages with this scope (a conversation's attachments). Without it, only unscoped passages. */
  scope?: string | null;
  /** How many to return. Default: what fits in about 3,200 characters, 4 to 8. */
  limit?: number;
}

export interface KnowledgeHit {
  collection: string;
  sourceId: string;
  scope: string | null;
  title: string;
  text: string;
  /** The reranker's score when there is one; otherwise the merged share or the single list's score. */
  score: number;
}

interface Candidate extends KnowledgeHit {
  id: string;
}

const toCandidate = (x: Record<string, unknown>): Candidate => ({
  id: String(x.id),
  collection: String(x.collection),
  sourceId: String(x.source_id),
  scope: x.scope == null ? null : String(x.scope),
  title: String(x.title ?? ""),
  text: String(x.text),
  score: Number(x.score),
});

/** Reciprocal rank fusion: a passage high in either list, or present in both, comes first. */
function fuse(lists: Candidate[][]): Candidate[] {
  const merged = new Map<string, Candidate>();
  for (const list of lists) {
    list.forEach((c, place) => {
      const share = 1 / (RRF_K + place + 1);
      const had = merged.get(c.id);
      merged.set(c.id, had ? { ...had, score: had.score + share } : { ...c, score: share });
    });
  }
  return [...merged.values()].sort((a, b) => b.score - a.score);
}

/** The passages for a question among an owner's collections: by meaning and by words, merged, then reranked. */
export async function searchKnowledge(
  owner: string,
  query: KnowledgeQuery
): Promise<KnowledgeHit[]> {
  checkName("owner", owner, 100);
  if (!Array.isArray(query.collections) || query.collections.length === 0) return [];
  if (query.collections.length > MAX_COLLECTIONS) {
    throw new KnowledgeError(`At most ${MAX_COLLECTIONS} collections per search`, "invalid");
  }
  const collections = query.collections.map((c) => checkName("collection", c));
  const question = typeof query.question === "string" ? query.question.slice(0, 2000) : "";
  if (!question.trim()) return [];
  const scope = query.scope == null ? null : checkName("scope", query.scope);

  const model = await currentModel().catch(() => null);
  const limit =
    query.limit && query.limit > 0
      ? Math.min(50, Math.floor(query.limit))
      : Math.max(4, Math.min(8, Math.round(CONTEXT_CHARS / passageSize(model?.maxInputTokens))));
  const inCollections = sql`p.owner = ${owner}
      AND p.collection IN (${sql.join(
        collections.map((c) => sql`${c}`),
        sql`, `
      )})
      AND (p.scope IS NULL ${scope ? sql`OR p.scope = ${scope}` : sql``})`;

  const meaning = async (): Promise<Candidate[]> => {
    if (!model) return [];
    const [raw] = await generateEmbeddings([question]);
    if (!raw) return [];
    const vector = literal(padded(raw));
    const rows = await runSql(sql`SELECT p.id, p.collection, p.source_id, p.scope, p.title, p.text,
          1 - (p.embedding <=> ${vector}::vector) AS score
        FROM knowledge_passages p
       WHERE ${inCollections} AND p.embedding IS NOT NULL AND p.embedding_model = ${model.name}
       ORDER BY p.embedding <=> ${vector}::vector
       LIMIT ${CANDIDATES}`);
    return rows.map(toCandidate).filter((c) => c.score >= MIN_SIMILARITY);
  };

  const words = async (): Promise<Candidate[]> => {
    const asked = questionWords(question);
    if (asked.length === 0) return [];
    const list = sql`ARRAY[${sql.join(
      asked.map((w) => sql`${w}`),
      sql`, `
    )}]::text[]`;
    // The share of the question's words a passage holds, each word stemmed in the passage's own language; words
    // the language drops (its stop words) do not count against it.
    const rows = await runSql(sql`SELECT p.id, p.collection, p.source_id, p.scope, p.title, p.text,
          (SELECT count(*) FROM unnest(${list}) w
            WHERE numnode(plainto_tsquery(kitsuden_search_config(p.language), w)) > 0
              AND p.words @@ plainto_tsquery(kitsuden_search_config(p.language), w))::float
          / NULLIF((SELECT count(*) FROM unnest(${list}) w
            WHERE numnode(plainto_tsquery(kitsuden_search_config(p.language), w)) > 0), 0) AS score
        FROM knowledge_passages p
       WHERE ${inCollections}
         AND p.words @@ to_tsquery(kitsuden_search_config(p.language), ${asked.join(" | ")})
       ORDER BY score DESC NULLS LAST
       LIMIT ${CANDIDATES * 5}`);
    return rows
      .map(toCandidate)
      .filter((c) => c.score >= WORD_COVERAGE)
      .slice(0, CANDIDATES);
  };

  const [byMeaning, byWords] = await Promise.all([meaning(), words()]);
  // One list alone keeps its own scores; two are merged by place, since a cosine and a share of words do not compare.
  let ranked =
    byMeaning.length && byWords.length
      ? fuse([byMeaning, byWords])
      : byMeaning.length
        ? byMeaning
        : byWords;
  ranked = ranked.slice(0, CANDIDATES);

  if (ranked.length > 1 && hasReranker()) {
    ranked = ranked.slice(0, RERANKED);
    try {
      const scores = await rerank(
        question,
        ranked.map((c) => textForVector(c.title, c.text))
      );
      if (scores && scores.length === ranked.length) {
        ranked = ranked
          .map((c, i) => ({ ...c, score: scores[i]! }))
          .filter((c) => c.score >= MIN_RELEVANCE)
          .sort((a, b) => b.score - a.score);
      }
    } catch {
      // A reranker that fails leaves the merged order: an answer from good passages beats no answer.
    }
  }
  return ranked.slice(0, limit).map(({ id: _id, ...hit }) => hit);
}
