/**
 * Knowledge passages on Postgres with pgvector (services/knowledge.ts, migration 0099).
 *
 * A fake text-embeddings-inference gives 384-dimension vectors where words of one topic share an axis, says it
 * reads 128 tokens, and reranks by the same topics. What is checked: passages sized to the model with the model
 * stored, meaning and words merged, the source's language, owners and scopes kept apart, a failing provider
 * leaving the old passages, and the reranker dropping what is unrelated.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { sql } from "drizzle-orm";

import { db } from "../db";
import { resetEmbeddingModelInfo } from "../services/embeddings";
import {
  chunkText,
  indexSource,
  knowledgeStatus,
  passageSize,
  removeKnowledge,
  searchKnowledge,
} from "../services/knowledge";

import { isDatabaseAvailable } from "./setup";

const OWNER = `kon-test-${crypto.randomUUID().slice(0, 8)}`;
const OTHER = `${OWNER}-other`;
const TOPICS = [
  ["envio", "envios", "shipping", "paquete", "llega", "entrega", "mensajero"],
  ["garantia", "warranty", "roto", "estropeado", "averia", "reparacion"],
  ["devolucion", "devolver", "reembolso", "refund", "dinero"],
];
const plain = (t: string) => t.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
function topicOf(text: string): number {
  const words = plain(text).split(/[^a-z0-9]+/);
  return TOPICS.findIndex((group) => words.some((w) => group.includes(w)));
}
function topicVector(text: string): number[] {
  const v = new Array<number>(384).fill(0.001);
  const t = topicOf(text);
  if (t >= 0) v[t] = 1;
  return v;
}

let available = false;
let server: ReturnType<typeof Bun.serve> | null = null;
let modelName = "fake-mini";
let failEmbeddings = false;
const ENV = [
  "EMBEDDINGS_URL",
  "EMBEDDINGS_MODEL",
  "EMBEDDINGS_DIMENSIONS",
  "EMBEDDINGS_MAX_INPUT_TOKENS",
  "RERANK_URL",
  "OPENAI_API_KEY",
  "OLLAMA_BASE_URL",
] as const;
const saved: Record<string, string | undefined> = {};

beforeAll(async () => {
  available = await isDatabaseAvailable();
  if (!available) return;
  const table = (await db.execute(
    sql`SELECT to_regclass('public.knowledge_passages') IS NOT NULL AS ok`
  )) as unknown as { rows: Array<{ ok: boolean }> };
  if (!table.rows[0]?.ok) {
    available = false; // migration 0099 not applied here
    return;
  }
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname.endsWith("/info"))
        return Response.json({ model_id: modelName, max_input_length: 128 });
      if (url.pathname.endsWith("/rerank")) {
        const body = (await req.json()) as { query: string; texts: string[] };
        const asked = topicOf(body.query);
        return Response.json(
          body.texts.map((t, index) => ({
            index,
            score: asked >= 0 && topicOf(t) === asked ? 0.9 : 0.004,
          }))
        );
      }
      if (failEmbeddings) return Response.json({ error: "down" }, { status: 503 });
      const body = (await req.json()) as { input: string | string[] };
      const inputs = Array.isArray(body.input) ? body.input : [body.input];
      return Response.json({
        object: "list",
        model: modelName,
        data: inputs.map((t, index) => ({ object: "embedding", index, embedding: topicVector(t) })),
      });
    },
  });
  for (const k of ENV) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
  process.env.EMBEDDINGS_URL = `http://127.0.0.1:${server.port}`;
});

beforeEach(async () => {
  modelName = "fake-mini";
  failEmbeddings = false;
  delete process.env.RERANK_URL;
  process.env.EMBEDDINGS_URL = server ? `http://127.0.0.1:${server.port}` : "";
  resetEmbeddingModelInfo();
  if (!available) return;
  await db.execute(sql`DELETE FROM knowledge_passages WHERE owner IN (${OWNER}, ${OTHER})`);
});

afterAll(async () => {
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  resetEmbeddingModelInfo();
  server?.stop(true);
  if (!available) return;
  await db.execute(sql`DELETE FROM knowledge_passages WHERE owner IN (${OWNER}, ${OTHER})`);
});

const SHIPPING = [
  "Los pedidos salen del almacén de Valencia en 24 horas laborables.",
  "El mensajero entrega el paquete en la península en dos o tres días. Las islas Canarias tardan de cinco a siete días y pueden pagar aduanas.",
  "Si el paquete no llega en diez días, escríbenos con el número de pedido y lo buscamos con la empresa de transporte.",
].join("\n\n");
const WARRANTY =
  "Todos los relojes tienen dos años de garantía. La garantía no cubre golpes ni el agua si el reloj no es sumergible. El modelo KB-10 es sumergible hasta 50 metros.";
const RETURNS =
  "Tienes treinta días para la devolución. Te devolvemos el dinero en cinco días cuando recibimos el reloj.";

async function shop() {
  await indexSource(OWNER, {
    collection: "shop",
    sourceId: "shipping",
    title: "Envíos",
    text: SHIPPING.repeat(3),
    language: "spanish",
  });
  await indexSource(OWNER, {
    collection: "shop",
    sourceId: "warranty",
    title: "Garantía",
    text: WARRANTY,
    language: "spanish",
  });
  await indexSource(OWNER, {
    collection: "shop",
    sourceId: "returns",
    title: "Devoluciones",
    text: RETURNS,
    language: "spanish",
  });
}

const stored = async () =>
  (
    (await db.execute(sql`
      SELECT source_id, length(text) AS len, embedding_model, vector_dims(embedding) AS dims
        FROM knowledge_passages WHERE owner = ${OWNER} ORDER BY source_id, position`)) as unknown as {
      rows: Array<{
        source_id: string;
        len: number;
        embedding_model: string | null;
        dims: number | null;
      }>;
    }
  ).rows;

describe("cutting", () => {
  it("sizes passages to what the model reads, and never past it", () => {
    expect(passageSize(128)).toBe(320);
    expect(passageSize(null)).toBe(800);
    expect(passageSize(8191)).toBe(800);
    for (const p of chunkText(SHIPPING.repeat(4), 320)) expect(p.length).toBeLessThanOrEqual(320);
  });
});

describe("knowledge passages", () => {
  it("cuts to the model's 128 tokens and stores each vector padded, with its model", async () => {
    if (!available) return;
    const r = await indexSource(OWNER, {
      collection: "shop",
      sourceId: "shipping",
      title: "Envíos",
      text: SHIPPING.repeat(3),
    });
    expect(r).toMatchObject({ embedded: true, model: "fake-mini/384" });
    expect(r.passages).toBeGreaterThan(2);
    const rows = await stored();
    expect(rows).toHaveLength(r.passages);
    for (const row of rows) {
      expect(row.len).toBeLessThanOrEqual(320);
      expect(row.embedding_model).toBe("fake-mini/384");
      expect(row.dims).toBe(1536);
    }
  });

  it("finds by meaning a passage that shares no word with the question", async () => {
    if (!available) return;
    await shop();
    const hits = await searchKnowledge(OWNER, {
      collections: ["shop"],
      question: "¿Me devuelven el reembolso?",
    });
    expect(hits[0]?.sourceId).toBe("returns");
  });

  it("finds a product code by its letters, and stems words in the source's language", async () => {
    if (!available) return;
    await shop();
    const code = await searchKnowledge(OWNER, { collections: ["shop"], question: "KB-10" });
    expect(code[0]?.sourceId).toBe("warranty");
    // "aduana" is not in the topics, so only the Spanish stemmer ("aduanas" → "aduan") finds it.
    const stem = await searchKnowledge(OWNER, { collections: ["shop"], question: "aduana" });
    expect(stem[0]?.sourceId).toBe("shipping");
  });

  it("keeps owners apart, and scoped passages out of searches that do not name the scope", async () => {
    if (!available) return;
    await shop();
    await indexSource(OTHER, {
      collection: "shop",
      sourceId: "secret",
      text: "Garantía secreta de otro kon",
    });
    await indexSource(OWNER, {
      collection: "shop",
      sourceId: "attached",
      scope: "conversation-1",
      text: "La factura adjunta dice que la garantía del pedido 4471 empezó en marzo.",
    });
    const mine = await searchKnowledge(OWNER, {
      collections: ["shop"],
      question: "garantía",
      limit: 20,
    });
    expect(mine.map((h) => h.sourceId)).not.toContain("secret");
    expect(mine.map((h) => h.sourceId)).not.toContain("attached");
    const inConversation = await searchKnowledge(OWNER, {
      collections: ["shop"],
      question: "pedido 4471",
      scope: "conversation-1",
    });
    expect(inConversation[0]).toMatchObject({ sourceId: "attached", scope: "conversation-1" });
  });

  it("leaves the old passages when the provider fails, and replaces them when it works", async () => {
    if (!available) return;
    await shop();
    const before = (await stored()).filter((r) => r.source_id === "returns").length;
    failEmbeddings = true;
    await expect(
      indexSource(OWNER, { collection: "shop", sourceId: "returns", text: "Nuevo texto" })
    ).rejects.toThrow();
    expect((await stored()).filter((r) => r.source_id === "returns")).toHaveLength(before);
    failEmbeddings = false;
    await indexSource(OWNER, { collection: "shop", sourceId: "returns", text: "Nuevo texto" });
    expect((await stored()).filter((r) => r.source_id === "returns")).toHaveLength(1);
    expect(await removeKnowledge(OWNER, "shop", "returns")).toBe(1);
    expect((await stored()).filter((r) => r.source_id === "returns")).toHaveLength(0);
  });

  it("compares only the current model's vectors, and says which passages to reindex", async () => {
    if (!available) return;
    await shop();
    modelName = "other-mini";
    resetEmbeddingModelInfo();
    const status = await knowledgeStatus(OWNER, "shop");
    expect(status.model).toBe("other-mini/384");
    expect(status.stale).toBe(status.passages);
    // By meaning nothing matches (another model's vectors); by words "reembolso" still does.
    const hits = await searchKnowledge(OWNER, {
      collections: ["shop"],
      question: "¿Cuándo llega mi paquete?",
    });
    expect(hits.map((h) => h.sourceId)).not.toContain("returns");
  });

  it("searches by words alone without an embeddings provider", async () => {
    if (!available) return;
    delete process.env.EMBEDDINGS_URL;
    resetEmbeddingModelInfo();
    const r = await indexSource(OWNER, {
      collection: "shop",
      sourceId: "warranty",
      text: WARRANTY,
      language: "spanish",
    });
    expect(r).toMatchObject({ embedded: false, model: null });
    const hits = await searchKnowledge(OWNER, { collections: ["shop"], question: "sumergible" });
    expect(hits[0]?.sourceId).toBe("warranty");
  });

  it("lets the reranker drop what is unrelated", async () => {
    if (!available) return;
    await shop();
    process.env.RERANK_URL = `http://127.0.0.1:${server!.port}/rerank`;
    const related = await searchKnowledge(OWNER, {
      collections: ["shop"],
      question: "mi reloj está roto",
    });
    expect(related.length).toBeGreaterThan(0);
    expect(related.every((h) => h.sourceId === "warranty")).toBe(true);
    const unrelated = await searchKnowledge(OWNER, {
      collections: ["shop"],
      question: "¿qué tiempo hace en Madrid?",
    });
    expect(unrelated).toEqual([]);
  });

  it("refuses names that are not text and a language that is not a configuration name", async () => {
    await expect(
      indexSource(OWNER, { collection: "", sourceId: "x", text: "a" })
    ).rejects.toMatchObject({ code: "invalid" });
    await expect(
      indexSource(OWNER, { collection: "c", sourceId: "x", text: "a", language: "es'; DROP" })
    ).rejects.toMatchObject({ code: "invalid" });
  });
});
