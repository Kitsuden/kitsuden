/**
 * What kons learn from the core's embeddings provider (services/embeddings.ts)
 * ============================================================================
 *
 * `embeddingModelInfo`: the model in use (`<model>/<dimensions>`), so a kon stores it next to each vector and
 * never compares two models' vectors, and how many tokens it reads, so a kon cuts passages to fit (the local
 * multilingual model reads 128 and its server cuts the rest without an error).
 *
 * `rerank`: a cross-encoder's scores for a query and some texts, from `RERANK_URL`.
 *
 * A fake text-embeddings-inference stands behind `fetch`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const emb = await import("../../apps/api/src/services/embeddings");

const ENV = [
  "EMBEDDINGS_URL",
  "EMBEDDINGS_MODEL",
  "EMBEDDINGS_DIMENSIONS",
  "EMBEDDINGS_API_KEY",
  "EMBEDDINGS_MAX_INPUT_TOKENS",
  "RERANK_URL",
  "RERANK_API_KEY",
  "OPENAI_API_KEY",
  "OPENAI_MODEL",
  "ANTHROPIC_API_KEY",
  "DEEPSEEK_API_KEY",
  "OLLAMA_BASE_URL",
  "OLLAMA_MODEL",
] as const;
const saved: Record<string, string | undefined> = {};

type Call = {
  url: string;
  method: string;
  body: Record<string, unknown> | null;
  auth: string | null;
};
let calls: Call[] = [];

/** text-embeddings-inference: `/v1/embeddings` (384 dimensions), `/info` and `/rerank`. */
function fakeTei(
  options: {
    info?: boolean;
    rerank?: (query: string, texts: string[]) => unknown;
    failEmbeddings?: boolean;
  } = {}
) {
  calls = [];
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
    const headers = new Headers(init?.headers);
    calls.push({ url, method: init?.method ?? "GET", body, auth: headers.get("authorization") });
    const json = (value: unknown, status = 200) =>
      new Response(JSON.stringify(value), {
        status,
        headers: { "content-type": "application/json" },
      });
    if (url.endsWith("/v1/embeddings")) {
      if (options.failEmbeddings) return json({ error: "down" }, 503);
      const inputs = Array.isArray(body?.input) ? (body!.input as string[]) : [String(body?.input)];
      return json({
        model: "fake-mini",
        data: inputs.map((_, index) => ({ index, embedding: new Array(384).fill(0.1) })),
      });
    }
    if (url.endsWith("/info"))
      return options.info === false
        ? json({}, 404)
        : json({ model_id: "fake-mini", max_input_length: 128 });
    if (url.endsWith("/rerank") && options.rerank)
      return json(options.rerank(String(body?.query), body?.texts as string[]));
    return json({}, 404);
  });
}

beforeEach(() => {
  for (const k of ENV) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
  emb.resetEmbeddingModelInfo();
});
afterEach(() => {
  vi.unstubAllGlobals();
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

describe("embeddingModelInfo", () => {
  it("is null without a real provider (Anthropic has no embeddings)", async () => {
    process.env.ANTHROPIC_API_KEY = "sk-ant-test";
    expect(await emb.embeddingModelInfo()).toBeNull();
  });

  it("names the local model with its size and reads its token limit from /info, once", async () => {
    process.env.EMBEDDINGS_URL = "http://127.0.0.1:8081/v1";
    fakeTei();
    expect(await emb.embeddingModelInfo()).toEqual({ name: "fake-mini/384", maxInputTokens: 128 });
    expect(calls.map((c) => c.url)).toEqual([
      "http://127.0.0.1:8081/v1/embeddings",
      "http://127.0.0.1:8081/info",
    ]);
    await emb.embeddingModelInfo();
    expect(calls).toHaveLength(2);
  });

  it("takes the limit from EMBEDDINGS_MAX_INPUT_TOKENS, and has none from a server without /info", async () => {
    process.env.EMBEDDINGS_URL = "http://127.0.0.1:8081";
    fakeTei({ info: false });
    expect(await emb.embeddingModelInfo()).toEqual({ name: "fake-mini/384", maxInputTokens: null });
    process.env.EMBEDDINGS_MAX_INPUT_TOKENS = "256";
    expect(await emb.embeddingModelInfo()).toEqual({ name: "fake-mini/384", maxInputTokens: 256 });
  });

  it("does not remember a failure", async () => {
    process.env.EMBEDDINGS_URL = "http://127.0.0.1:8081";
    fakeTei({ failEmbeddings: true });
    await expect(emb.embeddingModelInfo()).rejects.toThrow("503");
    fakeTei();
    expect((await emb.embeddingModelInfo())?.name).toBe("fake-mini/384");
  });
});

describe("rerank", () => {
  it("is null without RERANK_URL", async () => {
    expect(await emb.rerank("q", ["a"])).toBeNull();
    expect(emb.hasReranker()).toBe(false);
  });

  it("returns text-embeddings-inference's scores in input order, with the key", async () => {
    process.env.RERANK_URL = "http://127.0.0.1:8082/rerank";
    process.env.RERANK_API_KEY = "local-key";
    fakeTei({
      rerank: (_q, texts) => texts.map((t, index) => ({ index, score: t.length / 10 })).reverse(),
    });
    expect(await emb.rerank("question", ["a", "bbb", "cc"])).toEqual([0.1, 0.3, 0.2]);
    expect(calls[0]).toMatchObject({
      url: "http://127.0.0.1:8082/rerank",
      method: "POST",
      auth: "Bearer local-key",
    });
    expect(calls[0]!.body).toMatchObject({
      query: "question",
      texts: ["a", "bbb", "cc"],
      truncate: true,
    });
  });

  it("reads the Cohere/Jina shape and sends at most 32 texts per request", async () => {
    process.env.RERANK_URL = "http://127.0.0.1:8082";
    fakeTei({
      rerank: (_q, texts) => ({
        results: texts.map((_, index) => ({ index, relevance_score: index })),
      }),
    });
    const texts = Array.from({ length: 40 }, (_, i) => `t${i}`);
    const scores = await emb.rerank("q", texts);
    expect(calls.map((c) => (c.body?.texts as string[]).length)).toEqual([32, 8]);
    expect(scores).toEqual([
      ...Array.from({ length: 32 }, (_, i) => i),
      ...Array.from({ length: 8 }, (_, i) => i),
    ]);
  });

  it("throws when a text has no score or the service fails, so the caller keeps its order", async () => {
    process.env.RERANK_URL = "http://127.0.0.1:8082";
    fakeTei({ rerank: () => [{ index: 0, score: 0.5 }] });
    await expect(emb.rerank("q", ["a", "b"])).rejects.toThrow("did not score every text");
    fakeTei();
    await expect(emb.rerank("q", ["a"])).rejects.toThrow("404");
  });
});
