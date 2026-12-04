/**
 * Agent memory with a local embeddings model, on Postgres with pgvector.
 *
 * `agent_memory.embedding` is vector(1536). The engine asked every provider for 1536: a
 * 384-dimension local model (docker-compose.local-ai.yml) refused, and OpenAI was asked
 * with the chat model, so memories were saved without a vector and search always fell
 * back to importance. Now a smaller vector is zero-padded, each row stores its model
 * (`embedding_model`, migration 0098) and search compares only rows of the model in use.
 *
 * A fake OpenAI-compatible service gives 384-dimension vectors where words of one topic
 * share an axis.
 */

import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { sql } from "drizzle-orm";

import { db } from "../db";
import { getRelevantMemories, saveConversationMemory } from "../services/agent-engine";

import { isDatabaseAvailable } from "./setup";

const AGENT = `agent-memvec-${crypto.randomUUID().slice(0, 8)}`;
const MODEL = "fake-mini/384";
const TOPICS = [
  ["sword", "blade", "espada"],
  ["bread", "bake", "pan"],
  ["abyss", "floor", "abismo"],
];
function topicVector(text: string): number[] {
  const v = new Array<number>(384).fill(0.001);
  const words = text.toLowerCase().split(/\W+/);
  TOPICS.forEach((group, axis) => {
    if (words.some((w) => group.includes(w))) v[axis] = 1;
  });
  return v;
}
const padded = (v: number[]) => `[${[...v, ...new Array(1536 - v.length).fill(0)].join(",")}]`;

let available = false;
let server: ReturnType<typeof Bun.serve> | null = null;
const ENV = ["EMBEDDINGS_URL", "EMBEDDINGS_MODEL", "EMBEDDINGS_DIMENSIONS"] as const;
const saved: Record<string, string | undefined> = {};
const asked: Array<Record<string, unknown>> = [];

beforeAll(async () => {
  available = await isDatabaseAvailable();
  if (!available) return;
  const hasVector = (await db.execute(
    sql`SELECT 1 FROM information_schema.columns WHERE table_name = 'agent_memory' AND column_name = 'embedding'`
  )) as unknown as { rows: unknown[] };
  if (hasVector.rows.length === 0) {
    available = false; // no pgvector in this database
    return;
  }
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const body = (await req.json()) as { input: string | string[] };
      asked.push(body as Record<string, unknown>);
      const inputs = Array.isArray(body.input) ? body.input : [body.input];
      return Response.json({
        object: "list",
        model: "fake-mini",
        data: inputs.map((t, index) => ({ object: "embedding", index, embedding: topicVector(t) })),
      });
    },
  });
  for (const k of ENV) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
  process.env.EMBEDDINGS_URL = `http://127.0.0.1:${server.port}`;
  await db.execute(
    sql`INSERT INTO agent_identities (id, name) VALUES (${AGENT}, 'memvec') ON CONFLICT DO NOTHING`
  );
});

afterAll(async () => {
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  server?.stop(true);
  if (!available) return;
  await db.execute(sql`DELETE FROM agent_memory WHERE agent_id = ${AGENT}`);
  await db.execute(sql`DELETE FROM agent_identities WHERE id = ${AGENT}`);
});

const rows = async () =>
  (
    (await db.execute(sql`
      SELECT summary, embedding_model, vector_dims(embedding) AS dims
        FROM agent_memory WHERE agent_id = ${AGENT} ORDER BY created_at`)) as unknown as {
      rows: Array<{ summary: string; embedding_model: string | null; dims: number | null }>;
    }
  ).rows;

describe("agent memory with a 384-dimension local model", () => {
  it("saves each memory with a padded vector and its model, asking no size", async () => {
    if (!available) return;
    await saveConversationMemory(
      AGENT,
      "s1",
      "Where did I leave the legendary sword?",
      "In the vault."
    );
    await saveConversationMemory(
      AGENT,
      "s1",
      "How long should I bake the bread?",
      "Forty minutes."
    );
    await saveConversationMemory(AGENT, "s1", "Which abyss floor has the boss?", "The twelfth.");

    const saved_ = await rows();
    expect(saved_).toHaveLength(3);
    for (const r of saved_) {
      expect(r.embedding_model).toBe(MODEL);
      expect(Number(r.dims)).toBe(1536);
    }
    expect(asked.every((b) => !("dimensions" in b))).toBe(true);
  }, 30_000); // the first write opens the pool and loads the engine

  it("finds the memory by meaning, first", async () => {
    if (!available) return;
    const found = await getRelevantMemories(AGENT, "what about my blade?");
    expect(found[0]?.summary).toContain("legendary sword");
  });

  it("compares only rows of the model in use, and leaves out expired ones", async () => {
    if (!available) return;
    const sword = padded(topicVector("sword"));
    await db.execute(sql`
      INSERT INTO agent_memory (agent_id, memory_type, category, content, summary, embedding, embedding_model)
      VALUES
        (${AGENT}, 'conversation', 'conversation', '{}'::jsonb, 'OTHER-MODEL sword', ${sword}::vector, 'text-embedding-3-small/1536'),
        (${AGENT}, 'conversation', 'conversation', '{}'::jsonb, 'LEGACY sword', ${sword}::vector, NULL)`);
    await db.execute(sql`
      INSERT INTO agent_memory (agent_id, memory_type, category, content, summary, embedding, embedding_model, valid_until)
      VALUES (${AGENT}, 'conversation', 'conversation', '{}'::jsonb, 'EXPIRED sword', ${sword}::vector, ${MODEL}, NOW() - interval '1 day')`);

    const found = await getRelevantMemories(AGENT, "sword");
    const summaries = found.map((m) => m.summary ?? "");
    expect(summaries[0]).toContain("legendary sword");
    expect(summaries.some((s) => /OTHER-MODEL|LEGACY|EXPIRED/.test(s))).toBe(false);
  });

  it("with the service down: saved without a vector, and found by importance", async () => {
    if (!available) return;
    const url = process.env.EMBEDDINGS_URL;
    process.env.EMBEDDINGS_URL = "http://127.0.0.1:9"; // nothing listens there
    try {
      await saveConversationMemory(AGENT, "s2", "Offline question about bread", "Offline answer.");
      const last = (await rows()).at(-1);
      expect(last?.summary).toContain("Offline question");
      expect(last?.embedding_model).toBeNull();
      expect(last?.dims).toBeNull();
      expect((await getRelevantMemories(AGENT, "bread")).length).toBeGreaterThan(0);
    } finally {
      process.env.EMBEDDINGS_URL = url;
    }
  });
});
