/**
 * One embeddings provider for the whole API (services/embeddings.ts)
 * ============================================================================
 *
 * The LLM response cache and the code graph had their own OpenAI-only client, so a local
 * service at EMBEDDINGS_URL never reached them, and the agent engine's customer-data guard
 * had to assume OpenAI too. The common provider itself asked OpenAI for embeddings from the
 * chat model (`gpt-4o-mini`), and counted Anthropic as a provider that then threw. Agent
 * memory asked a 384-dimension local model for 1536 and was refused every time.
 *
 * These tests stand a fake OpenAI-compatible service behind `fetch`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// agent-engine imports the database; nothing here touches it.
vi.mock("../../apps/api/src/db", () => ({ db: {} }));

const emb = await import("../../apps/api/src/services/embeddings");
// Loaded here, not inside a test: the first import of these graphs takes longer than a test may.
const { getLlmCache, resetLlmCacheForTests } =
  await import("../../apps/api/src/services/llm-cache");
const { embeddingHosts } = await import("../../apps/api/src/services/agent-engine");

const ENV = [
  "EMBEDDINGS_URL",
  "EMBEDDINGS_MODEL",
  "EMBEDDINGS_DIMENSIONS",
  "EMBEDDINGS_API_KEY",
  "OPENAI_API_KEY",
  "OPENAI_MODEL",
  "OPENAI_BASE_URL",
  "ANTHROPIC_API_KEY",
  "DEEPSEEK_API_KEY",
  "OLLAMA_BASE_URL",
  "OLLAMA_MODEL",
  "VALKEY_URL",
  "REDIS_URL",
] as const;
const saved: Record<string, string | undefined> = {};

/** Words that mean the same thing share an axis; the rest is a tiny constant. */
const TOPICS = [
  ["sword", "espada", "blade"],
  ["bread", "pan", "bake"],
  ["abyss", "abismo", "floor"],
];
function topicVector(text: string, size: number): number[] {
  const v = new Array<number>(size).fill(0.001);
  const words = text.toLowerCase().split(/\W+/);
  TOPICS.forEach((group, axis) => {
    if (words.some((w) => group.includes(w))) v[axis] = 1;
  });
  return v;
}

type Call = { url: string; body: Record<string, unknown> };
let calls: Call[] = [];

/** A fake `/v1/embeddings` that answers `size` dimensions, shuffled to test the order. */
function fakeService(size: number, model = "fake/multilingual-mini") {
  calls = [];
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    calls.push({ url, body });
    const inputs = Array.isArray(body.input) ? (body.input as string[]) : [String(body.input)];
    const data = inputs.map((t, index) => {
      const vector = topicVector(t, size);
      // The OpenAI SDK asks for base64 floats by default.
      const embedding =
        body.encoding_format === "base64"
          ? Buffer.from(new Float32Array(vector).buffer).toString("base64")
          : vector;
      return { object: "embedding", index, embedding };
    });
    return new Response(
      JSON.stringify({
        object: "list",
        model: body.model === "default" ? model : body.model,
        data: data.reverse(),
        usage: { prompt_tokens: 1, total_tokens: 1 },
      }),
      { status: 200, headers: { "content-type": "application/json" } }
    );
  });
}

const cosine = (a: number[], b: number[]) => {
  let d = 0;
  let x = 0;
  let y = 0;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    d += (a[i] ?? 0) * (b[i] ?? 0);
    x += (a[i] ?? 0) ** 2;
    y += (b[i] ?? 0) ** 2;
  }
  return d / Math.sqrt(x * y);
};

beforeEach(() => {
  for (const k of ENV) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
});
afterEach(() => {
  vi.unstubAllGlobals();
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

describe("which provider", () => {
  it("Anthropic or DeepSeek alone is no provider: the mock answers instead of every call throwing", async () => {
    for (const key of ["ANTHROPIC_API_KEY", "DEEPSEEK_API_KEY"] as const) {
      process.env[key] = "sk-test";
      expect(emb.embeddingsTarget().kind, key).toBe("mock");
      expect(emb.hasRealEmbeddingProvider(), key).toBe(false);
      expect(await emb.generateEmbedding("hola"), key).toHaveLength(1536);
      delete process.env[key];
    }
  });

  it("Anthropic for chat and Ollama for embeddings: Ollama embeds", () => {
    process.env.ANTHROPIC_API_KEY = "sk-test";
    process.env.OLLAMA_BASE_URL = "http://127.0.0.1:11434";
    const t = emb.embeddingsTarget();
    expect(t.kind).toBe("ollama");
    expect(t.url).toBe("http://127.0.0.1:11434");
  });

  it("OpenAI embeds with an embeddings model, never the chat model", async () => {
    process.env.OPENAI_API_KEY = "sk-test";
    process.env.OPENAI_MODEL = "gpt-4o-mini";
    process.env.OPENAI_BASE_URL = "http://openai.fake.test/v1";
    fakeService(1536);
    const v = await emb.generateEmbedding("legendary sword");
    expect(v).toHaveLength(1536);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("http://openai.fake.test/v1/embeddings");
    expect(calls[0].body.model).toBe("text-embedding-3-small");

    process.env.EMBEDDINGS_MODEL = "text-embedding-3-large";
    expect(emb.embeddingsTarget().model).toBe("text-embedding-3-large");
  });

  it("a local service wins over an OpenAI key", () => {
    process.env.OPENAI_API_KEY = "sk-test";
    process.env.EMBEDDINGS_URL = "http://127.0.0.1:8081";
    expect(emb.embeddingsTarget()).toMatchObject({ kind: "http", url: "http://127.0.0.1:8081" });
  });
});

describe("a local service", () => {
  beforeEach(() => {
    process.env.EMBEDDINGS_URL = "http://127.0.0.1:8081/";
  });

  it("several texts go in batches of 32 and come back in input order", async () => {
    fakeService(384);
    const texts = Array.from({ length: 70 }, (_, i) =>
      i % 2 ? `bread number ${i}` : `sword number ${i}`
    );
    const out = await emb.generateEmbeddings(texts);
    expect(calls.map((c) => (c.body.input as string[]).length)).toEqual([32, 32, 6]);
    expect(calls.every((c) => c.url === "http://127.0.0.1:8081/v1/embeddings")).toBe(true);
    expect(out).toHaveLength(70);
    // The service answered each batch reversed; the order is the input's.
    out.forEach((v, i) => expect(v[i % 2 ? 1 : 0], `text ${i}`).toBe(1));
  });

  it("a memory vector: the model's own size, zero-padded to the column, with its model", async () => {
    fakeService(384);
    const { vector, model } = await emb.embeddingForColumn("espada legendaria", 1536);
    expect(calls[0].body).not.toHaveProperty("dimensions");
    expect(vector).toHaveLength(1536);
    expect(vector.slice(384).every((x) => x === 0)).toBe(true);
    expect(model).toBe("fake/multilingual-mini/384");

    // Padding keeps the similarity of the originals.
    const a = topicVector("espada legendaria", 384);
    const b = topicVector("legendary sword and bread", 384);
    const padded = (await emb.embeddingForColumn("legendary sword and bread", 1536)).vector;
    expect(cosine(vector, padded)).toBeCloseTo(cosine(a, b), 10);
  });

  it("a model larger than the column is refused, not cut; with no provider there is no vector", async () => {
    fakeService(2048);
    await expect(emb.embeddingForColumn("sword", 1536)).rejects.toThrow(/2048 dimensions/);
    delete process.env.EMBEDDINGS_URL;
    await expect(emb.embeddingForColumn("sword", 1536)).rejects.toThrow(/No embeddings provider/);
  });

  it("the LLM cache turns semantic with it, and hits a rephrasing", async () => {
    fakeService(384);
    resetLlmCacheForTests();
    try {
      const cache = await getLlmCache();
      await cache.store_("agent-1:openai", "where is the legendary sword", {
        content: "In the vault.",
        model: "m",
        tokensIn: 10,
        tokensOut: 3,
      });
      const hit = await cache.lookup("agent-1:openai", "legendary blade location");
      expect(hit?.hit).toBe("semantic");
      expect(hit?.content).toBe("In the vault.");
      expect(calls.some((c) => c.url === "http://127.0.0.1:8081/v1/embeddings")).toBe(true);
      expect(await cache.lookup("agent-1:openai", "how do I bake bread")).toBeNull();
    } finally {
      resetLlmCacheForTests();
    }
  });
});

describe("the customer-data guard checks the one host embeddings reach", () => {
  it("a local service with an OpenAI key set: only the local host", async () => {
    process.env.OPENAI_API_KEY = "sk-test";
    process.env.EMBEDDINGS_URL = "http://127.0.0.1:8081";
    expect(embeddingHosts()).toEqual(["127.0.0.1"]);

    delete process.env.EMBEDDINGS_URL;
    expect(embeddingHosts()).toEqual(["api.openai.com"]);

    delete process.env.OPENAI_API_KEY;
    process.env.ANTHROPIC_API_KEY = "sk-test";
    expect(embeddingHosts()).toEqual([]);
  });
});
