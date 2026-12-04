/**
 * Datasets found by meaning: entries as knowledge passages (core migration 0099)
 * ============================================================================
 *
 * A dataset with `semanticSearch` on has each entry cut into passages by the core's knowledge service
 * (`ctx.knowledge`, collection = the dataset's id, source = the entry's id), in the dataset's search language.
 * `search-entries?mode=hybrid` then merges today's word ranking with the entries whose passages are closest in
 * meaning. Off by default: every entry written costs a call to the embeddings model.
 *
 * The passages hold the same text the word search already indexes (the title and the string and number values
 * of `data`, migration 0097), so a meaning match says nothing a word match could not. And a search never
 * returns a passage: it returns entry ids, which the route reads again under the caller's rules.
 *
 * Writes queue a job per entry (`datasets:knowledge`, deduplicated while it waits) so a request does not wait
 * for the model; turning the switch on, or an import, queues one job for the whole dataset.
 */

import type { KonContext, KonQueueJob } from "@kitsuden/shared";
import { and, asc, eq, gt } from "drizzle-orm";

import { dataEntries, dataSets } from "./datasets.schema";

export const KNOWLEDGE_QUEUE = "knowledge";
/** Entries one request may queue one by one; more than this and the whole dataset is reindexed in one job. */
const PER_ENTRY_JOBS = 100;
const PAGE = 200;

interface KnowledgeJob {
  datasetId: string;
  /** Absent: the whole dataset. */
  entryId?: string;
}

/** The text of an entry: its title, then each string or number value as `field: value`. */
export function entryText(entry: { title?: string | null; data?: unknown }): string {
  const lines: string[] = [];
  const walk = (value: unknown, path: string) => {
    if (typeof value === "string" && value.trim()) lines.push(`${path}: ${value.trim()}`);
    else if (typeof value === "number" && Number.isFinite(value)) lines.push(`${path}: ${value}`);
    else if (Array.isArray(value)) value.slice(0, 50).forEach((v) => walk(v, path));
    else if (value && typeof value === "object") {
      for (const [k, v] of Object.entries(value as Record<string, unknown>).slice(0, 200)) {
        walk(v, path ? `${path}.${k}` : k);
      }
    }
  };
  walk(entry.data, "");
  return lines.join("\n");
}

/** Queues the passages of some entries (or of the whole dataset) to be written again. Silent on an older host. */
export async function queueKnowledge(
  ctx: KonContext,
  datasetId: string,
  entryIds?: string[]
): Promise<void> {
  if (!ctx.knowledge || !ctx.queue) return;
  if (!entryIds || entryIds.length > PER_ENTRY_JOBS) {
    await ctx.queue.add<KnowledgeJob>(
      KNOWLEDGE_QUEUE,
      "dataset",
      { datasetId },
      { dedupeKey: `dataset:${datasetId}`, reason: "Reindex a dataset's passages" }
    );
    return;
  }
  for (const entryId of entryIds) {
    await ctx.queue.add<KnowledgeJob>(
      KNOWLEDGE_QUEUE,
      "entry",
      { datasetId, entryId },
      { dedupeKey: `entry:${entryId}`, reason: "Index an entry's passages" }
    );
  }
}

type Db = KonContext["db"]["instance"];

/** After a bulk write (an import): one job for the whole dataset, when it is searched by meaning. */
export async function queueKnowledgeIfSemantic(ctx: KonContext, datasetId: string): Promise<void> {
  if (!ctx.knowledge || !ctx.queue) return;
  const dataset = await datasetOf(ctx.db.instance, datasetId);
  if (dataset?.semanticSearch) await queueKnowledge(ctx, datasetId);
}

async function datasetOf(db: Db, id: string) {
  const [row] = await db
    .select({
      id: dataSets.id,
      semanticSearch: dataSets.semanticSearch,
      language: dataSets.searchLanguage,
    })
    .from(dataSets)
    .where(eq(dataSets.id, id))
    .limit(1);
  return row as { id: string; semanticSearch: boolean; language: string } | undefined;
}

async function indexEntry(
  ctx: KonContext,
  dataset: { id: string; language: string },
  entry: { id: string; title: string | null; data: unknown }
): Promise<void> {
  await ctx.knowledge!.index({
    collection: dataset.id,
    sourceId: entry.id,
    title: entry.title ?? "",
    text: entryText(entry),
    language: dataset.language,
  });
}

/** Runs a knowledge job: one entry, or every entry of a dataset in pages. Runs as the system. */
export async function runKnowledgeJob(
  ctx: KonContext,
  job: KnowledgeJob
): Promise<{ indexed: number }> {
  const knowledge = ctx.knowledge;
  if (!knowledge) return { indexed: 0 };
  const db = ctx.db.instance;
  const dataset = await datasetOf(db, job.datasetId);
  if (!dataset || !dataset.semanticSearch) {
    // Gone, or switched off: its passages go too.
    await knowledge.remove(job.datasetId, job.entryId);
    return { indexed: 0 };
  }
  if (job.entryId) {
    const [entry] = await db
      .select({ id: dataEntries.id, title: dataEntries.title, data: dataEntries.data })
      .from(dataEntries)
      .where(and(eq(dataEntries.id, job.entryId), eq(dataEntries.dataSetId, dataset.id)))
      .limit(1);
    if (!entry) {
      await knowledge.remove(dataset.id, job.entryId);
      return { indexed: 0 };
    }
    await indexEntry(ctx, dataset, entry as never);
    return { indexed: 1 };
  }
  await knowledge.remove(dataset.id);
  let indexed = 0;
  let after = "";
  for (;;) {
    const page = (await db
      .select({ id: dataEntries.id, title: dataEntries.title, data: dataEntries.data })
      .from(dataEntries)
      .where(
        after
          ? and(eq(dataEntries.dataSetId, dataset.id), gt(dataEntries.id, after))
          : eq(dataEntries.dataSetId, dataset.id)
      )
      .orderBy(asc(dataEntries.id))
      .limit(PAGE)) as Array<{ id: string; title: string | null; data: unknown }>;
    for (const entry of page) {
      await indexEntry(ctx, dataset, entry);
      indexed++;
    }
    if (page.length < PAGE) break;
    after = page[page.length - 1]!.id;
  }
  return { indexed };
}

/** Registers the queue handler. Called from the kon's startup; nothing on a host without `ctx.knowledge`. */
export function handleKnowledgeQueue(ctx: KonContext): void {
  if (!ctx.knowledge || !ctx.queue) return;
  ctx.queue.handle<KnowledgeJob>(
    KNOWLEDGE_QUEUE,
    async (job: KonQueueJob<KnowledgeJob>) => runKnowledgeJob(ctx, job.payload),
    { concurrency: 2 }
  );
}

/** Reciprocal rank fusion of entry ids: high in either list, or in both, comes first. */
export function fuseIds(lists: string[][]): string[] {
  const share = new Map<string, number>();
  for (const list of lists) {
    list.forEach((id, place) => share.set(id, (share.get(id) ?? 0) + 1 / (60 + place + 1)));
  }
  return [...share.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id);
}

/** Entry ids whose passages answer `q` by meaning (and by words, in the core's own merge), best first. */
export async function entriesByMeaning(
  ctx: KonContext,
  datasetId: string,
  q: string,
  limit: number
): Promise<string[]> {
  if (!ctx.knowledge || !q.trim()) return [];
  const hits = await ctx.knowledge.search({ collections: [datasetId], question: q, limit });
  return [...new Set(hits.map((h) => h.sourceId))];
}
