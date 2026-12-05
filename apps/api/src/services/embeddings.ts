/**
 * ═══════════════════════════════════════════════════════════════════════════
 * Embeddings Service — Kitsuden Agents Engine
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * The one embeddings provider of the API. Everything that turns text into a vector goes
 * through here (search, models with semantics, agent memory, the LLM cache, the code
 * graph, kons through `ctx.ai`), so the egress guard knows the one host they reach.
 *
 *   - A LOCAL service compatible with the OpenAI API if EMBEDDINGS_URL exists
 *     (text-embeddings-inference, Infinity, llama.cpp server, Ollama /v1…):
 *     utility models on your machine, with no keys or Rust.
 *     EMBEDDINGS_MODEL picks the model; EMBEDDINGS_API_KEY, if needed.
 *   - OpenAI (text-embedding-3-small, default 1536 dims) if OPENAI_API_KEY exists.
 *   - Ollama if OLLAMA_BASE_URL/OLLAMA_MODEL exists.
 *
 * Anthropic and DeepSeek have no embeddings API: with only their keys there is no
 * provider. Before, they counted as one and every embedding threw.
 *
 * Falls back to a deterministic mock only if no provider is configured,
 * so as not to break local development without keys.
 */

import {
  createLLMProvider,
  getDefaultProviderConfig,
  OpenAIProvider,
  providerBaseUrl,
} from "./llm";
import type { LLMConfig } from "./llm";

export interface EmbeddingConfig {
  provider?: "openai" | "ollama";
  model?: string;
  dimensions?: number;
  apiKey?: string;
  baseUrl?: string;
}

const DEFAULT_DIMENSIONS = 1536;

/**
 * Longest text that reaches a provider (about the 8191 tokens of
 * text-embedding-3-small): more would be refused, and it would be paid for.
 */
export const MAX_EMBEDDING_INPUT_CHARS = 32_000;

/**
 * The mock costs dimensions x bytes on the event loop, with no `await`: 100 KB
 * took 6.7 s. It is not a real embedding, so a long text gains nothing from it.
 */
const MAX_MOCK_INPUT_BYTES = 4_096;

/** Texts per request to a local service (text-embeddings-inference takes 32 by default). */
const HTTP_BATCH = 32;
/** Texts per request to OpenAI (its limit is 2,048 inputs and 300k tokens). */
const OPENAI_BATCH = 256;

/** Where embeddings go when nobody names a provider. */
export type EmbeddingsTarget =
  | { kind: "http"; url: string; model: string }
  | { kind: "openai" | "ollama"; url: string; model: string | undefined; config: LLMConfig }
  | { kind: "mock"; url: null; model: "mock" };

/**
 * The provider the default path uses, read from the environment on every call.
 *
 * The embeddings model is not the chat model: OpenAI was asked for embeddings from
 * `gpt-4o-mini` (OPENAI_MODEL) and refused every one. `EMBEDDINGS_MODEL` names it; without
 * it OpenAI uses text-embedding-3-small. Ollama keeps its configured model as before.
 */
export function embeddingsTarget(): EmbeddingsTarget {
  const url = process.env.EMBEDDINGS_URL?.trim();
  if (url) return { kind: "http", url, model: process.env.EMBEDDINGS_MODEL || "default" };

  const byDefault = getDefaultProviderConfig();
  const config: LLMConfig | null =
    byDefault?.provider === "openai" || byDefault?.provider === "ollama"
      ? byDefault
      : process.env.OLLAMA_BASE_URL || process.env.OLLAMA_MODEL
        ? {
            provider: "ollama",
            model: process.env.OLLAMA_MODEL || "llama3.2",
            baseUrl: process.env.OLLAMA_BASE_URL,
          }
        : null;
  if (!config) return { kind: "mock", url: null, model: "mock" };

  if (config.provider === "openai") {
    return {
      kind: "openai",
      url: providerBaseUrl(config),
      model: process.env.EMBEDDINGS_MODEL || "text-embedding-3-small",
      config,
    };
  }
  return {
    kind: "ollama",
    url: providerBaseUrl(config),
    model: process.env.EMBEDDINGS_MODEL || config.model,
    config,
  };
}

/** `EMBEDDINGS_DIMENSIONS`, when it is a positive integer. */
function dimensionsFromEnv(): number | undefined {
  const n = Number(process.env.EMBEDDINGS_DIMENSIONS);
  return Number.isInteger(n) && n > 0 ? n : undefined;
}

/** `EMBEDDINGS_URL` without a trailing `/` or `/v1`. */
function httpBase(): string {
  return (process.env.EMBEDDINGS_URL ?? "").trim().replace(/\/+$/, "").replace(/\/v1$/, "");
}

function httpHeaders(apiKey: string | undefined): Record<string, string> {
  return {
    "content-type": "application/json",
    ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
  };
}

/**
 * An OpenAI-compatible embeddings service (`POST {url}/v1/embeddings`), for one text or
 * several, in input order. Returns the model the service says it used.
 *
 * `dimensions` goes only when the caller asked for a size, or `EMBEDDINGS_DIMENSIONS` sets
 * one. Sending the 1536 default made a 384-dimension local model (what `vector_documents`
 * holds) refuse every request: the model's own size is the answer.
 */
async function embeddingsOverHttp(
  input: string[],
  dimensions?: number
): Promise<{ vectors: number[][]; model: string }> {
  const res = await fetch(`${httpBase()}/v1/embeddings`, {
    method: "POST",
    headers: httpHeaders(process.env.EMBEDDINGS_API_KEY),
    body: JSON.stringify({
      input: input.length === 1 ? input[0] : input,
      model: process.env.EMBEDDINGS_MODEL || "default",
      ...(dimensions ? { dimensions } : {}),
    }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`EMBEDDINGS_URL responded ${res.status}`);
  const body = (await res.json()) as {
    model?: unknown;
    data?: Array<{ embedding?: number[]; index?: number }>;
  };
  const vectors: number[][] = [];
  (body.data ?? []).forEach((d, i) => {
    vectors[typeof d.index === "number" ? d.index : i] = d.embedding as number[];
  });
  if (vectors.length !== input.length || [...vectors].some((v) => !Array.isArray(v))) {
    throw new Error("EMBEDDINGS_URL did not return one data[].embedding per input");
  }
  const model =
    typeof body.model === "string" && body.model ? body.model : process.env.EMBEDDINGS_MODEL;
  return { vectors, model: model || "default" };
}

/** One text through the default path, with the model that made the vector. */
async function embedWithTarget(
  text: string,
  target: Exclude<EmbeddingsTarget, { kind: "mock" }>,
  dimensions: number | undefined
): Promise<{ vector: number[]; model: string }> {
  if (target.kind === "http") {
    const { vectors, model } = await embeddingsOverHttp([text], dimensions);
    return { vector: vectors[0], model };
  }
  const provider = createLLMProvider(target.config);
  const vector = await provider.embed(text, { model: target.model, dimensions });
  return { vector, model: target.model ?? target.kind };
}

/**
 * Generates an embedding for the given text.
 */
export async function generateEmbedding(
  fullText: string,
  config?: EmbeddingConfig
): Promise<number[]> {
  const text = fullText.slice(0, MAX_EMBEDDING_INPUT_CHARS);
  const dimensions = config?.dimensions || getDefaultDimensions(config?.provider);

  // Explicit configuration
  if (config?.provider) {
    const provider = createLLMProvider({
      provider: config.provider,
      model: config.model,
      apiKey: config.apiKey,
      baseUrl: config.baseUrl,
    });
    return provider.embed(text, { model: config.model, dimensions });
  }

  const target = embeddingsTarget();
  if (target.kind === "mock") {
    console.warn("[embeddings] No embeddings provider configured. Returning deterministic mock.");
    return generateMockEmbedding(text, dimensions);
  }
  // A local service answers in its own size unless a size is asked for (see above).
  const size = target.kind === "http" ? config?.dimensions || dimensionsFromEnv() : dimensions;
  return (await embedWithTarget(text, target, size)).vector;
}

/**
 * Several texts at once, in input order, through the default path: batched requests to a
 * local service or OpenAI, one by one to Ollama. Without a provider, mock vectors.
 */
export async function generateEmbeddings(
  fullTexts: string[],
  options: { dimensions?: number } = {}
): Promise<number[][]> {
  const texts = fullTexts.map((t) => t.slice(0, MAX_EMBEDDING_INPUT_CHARS));
  if (texts.length === 0) return [];
  const target = embeddingsTarget();

  if (target.kind === "mock") {
    console.warn("[embeddings] No embeddings provider configured. Returning deterministic mocks.");
    return texts.map((t) => generateMockEmbedding(t, options.dimensions || DEFAULT_DIMENSIONS));
  }

  const out: number[][] = [];
  if (target.kind === "http") {
    const size = options.dimensions || dimensionsFromEnv();
    for (let i = 0; i < texts.length; i += HTTP_BATCH) {
      out.push(...(await embeddingsOverHttp(texts.slice(i, i + HTTP_BATCH), size)).vectors);
    }
    return out;
  }

  const dimensions = options.dimensions || getDefaultDimensions(target.kind);
  const provider = createLLMProvider(target.config);
  if (provider instanceof OpenAIProvider) {
    for (let i = 0; i < texts.length; i += OPENAI_BATCH) {
      out.push(
        ...(await provider.embedMany(texts.slice(i, i + OPENAI_BATCH), {
          model: target.model,
          dimensions,
        }))
      );
    }
    return out;
  }
  for (const text of texts)
    out.push(await provider.embed(text, { model: target.model, dimensions }));
  return out;
}

/**
 * An embedding for a pgvector column of a fixed size (`agent_memory.embedding` is 1536),
 * with the name of the model that made it.
 *
 * OpenAI is asked for the column's size. Any other provider answers in its model's size
 * (a 384-dimension local model refuses a request for 1536), and a shorter vector is padded
 * with zeros: cosine similarity between padded vectors is the same as between the
 * originals, so search still works as long as every vector compared came from the same
 * model. That is what `model` is for: store it next to the vector and compare only rows
 * of the same model. A longer vector is refused rather than cut, since cutting a model
 * that was not trained for it throws away meaning.
 *
 * Throws when there is no real provider: a mock vector would look like a match.
 */
export async function embeddingForColumn(
  fullText: string,
  columnDimensions: number
): Promise<{ vector: number[]; model: string }> {
  const target = embeddingsTarget();
  if (target.kind === "mock") throw new Error("No embeddings provider configured");
  const text = fullText.slice(0, MAX_EMBEDDING_INPUT_CHARS);
  const size =
    target.kind === "openai"
      ? columnDimensions
      : target.kind === "http"
        ? dimensionsFromEnv()
        : undefined;
  const { vector, model } = await embedWithTarget(text, target, size);
  if (vector.length > columnDimensions) {
    throw new Error(
      `The embeddings model gives ${vector.length} dimensions; the column holds ${columnDimensions}`
    );
  }
  const padded =
    vector.length === columnDimensions
      ? vector
      : [...vector, ...new Array<number>(columnDimensions - vector.length).fill(0)];
  return { vector: padded, model: `${model}/${vector.length}` };
}

/** The model that embeds now, and how much of a text it reads. */
export interface EmbeddingModelInfo {
  /** `<model>/<dimensions>`, the name agent memory stores next to its vectors. */
  name: string;
  /** Tokens of a text the model reads; the rest is cut. `null` when the server does not say. */
  maxInputTokens: number | null;
}

const modelInfo = new Map<string, Promise<EmbeddingModelInfo>>();

/** `EMBEDDINGS_MAX_INPUT_TOKENS`, when it is a positive integer. */
function maxTokensFromEnv(): number | undefined {
  const n = Number(process.env.EMBEDDINGS_MAX_INPUT_TOKENS);
  return Number.isInteger(n) && n > 0 ? n : undefined;
}

/** text-embeddings-inference says its limit at `GET /info`; other servers have no such route. */
async function maxTokensOf(
  target: Exclude<EmbeddingsTarget, { kind: "mock" }>
): Promise<number | null> {
  if (target.kind === "openai") return 8191;
  if (target.kind !== "http") return null;
  try {
    const res = await fetch(`${httpBase()}/info`, {
      headers: httpHeaders(process.env.EMBEDDINGS_API_KEY),
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) return null;
    const n = Number(((await res.json()) as { max_input_length?: unknown }).max_input_length);
    return Number.isInteger(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

async function learnModel(
  target: Exclude<EmbeddingsTarget, { kind: "mock" }>
): Promise<EmbeddingModelInfo> {
  let model: string;
  let dimensions: number;
  if (target.kind === "http") {
    const probe = await embeddingsOverHttp(["kitsuden"], dimensionsFromEnv());
    model = probe.model;
    dimensions = probe.vectors[0].length;
  } else {
    const [vector] = await generateEmbeddings(["kitsuden"]);
    model = target.model ?? target.kind;
    dimensions = vector.length;
  }
  return {
    name: `${model}/${dimensions}`,
    maxInputTokens: maxTokensFromEnv() ?? (await maxTokensOf(target)),
  };
}

/**
 * Which model `generateEmbeddings` uses now, for whoever stores vectors and must not compare two
 * models' vectors (the same size does not make them comparable), and how many tokens it reads, for
 * whoever cuts documents into passages: the local multilingual model reads 128 and the server cuts
 * the rest without an error.
 *
 * Learned once per provider with one short embedding (the model and its size) and, from
 * text-embeddings-inference, `GET /info` (its token limit). `EMBEDDINGS_MAX_INPUT_TOKENS` overrides the
 * limit, and is the only source for other servers. `null` without a real provider. A failure is not
 * remembered: the next call asks again.
 */
export async function embeddingModelInfo(): Promise<EmbeddingModelInfo | null> {
  const target = embeddingsTarget();
  if (target.kind === "mock") return null;
  const key = `${target.kind}|${target.url}|${target.model}|${dimensionsFromEnv() ?? ""}|${maxTokensFromEnv() ?? ""}`;
  let info = modelInfo.get(key);
  if (!info) {
    info = learnModel(target).catch((err: unknown) => {
      modelInfo.delete(key);
      throw err;
    });
    modelInfo.set(key, info);
  }
  return info;
}

/** For tests: forget what was learned about the models. */
export function resetEmbeddingModelInfo(): void {
  modelInfo.clear();
}

/** Texts per request to a reranker (text-embeddings-inference takes 32 by default). */
const RERANK_BATCH = 32;

/** Whether `RERANK_URL` names a reranking service. */
export function hasReranker(): boolean {
  return !!process.env.RERANK_URL?.trim();
}

/**
 * How relevant each text is to the query, from a reranking model (a cross-encoder reads the query
 * and the text together, which ranks better than comparing two vectors made apart). Higher is more
 * relevant; with text-embeddings-inference the scores run from 0 to 1. In input order.
 *
 * `RERANK_URL` is a text-embeddings-inference server serving a reranker (`POST {url}/rerank`);
 * `RERANK_API_KEY`, if it needs one. Servers that answer `{ results: [{ index, relevance_score }] }`
 * (the Cohere/Jina shape) are read too. `null` when there is no `RERANK_URL`: the caller keeps
 * its own order. Throws when the service fails, so the caller can fall back.
 */
export async function rerank(query: string, texts: string[]): Promise<number[] | null> {
  const url = process.env.RERANK_URL?.trim();
  if (!url) return null;
  if (texts.length === 0) return [];
  const base = url.replace(/\/+$/, "").replace(/\/rerank$/, "");
  const scores: number[] = [];
  for (let start = 0; start < texts.length; start += RERANK_BATCH) {
    const batch = texts.slice(start, start + RERANK_BATCH);
    const res = await fetch(`${base}/rerank`, {
      method: "POST",
      headers: httpHeaders(process.env.RERANK_API_KEY),
      body: JSON.stringify({
        query: query.slice(0, MAX_EMBEDDING_INPUT_CHARS),
        texts: batch.map((t) => t.slice(0, MAX_EMBEDDING_INPUT_CHARS)),
        truncate: true,
      }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new Error(`RERANK_URL responded ${res.status}`);
    const body = (await res.json()) as unknown;
    const list = Array.isArray(body)
      ? body
      : Array.isArray((body as { results?: unknown })?.results)
        ? (body as { results: unknown[] }).results
        : null;
    if (!list) throw new Error("RERANK_URL did not answer a list of scores");
    const got = new Array<number>(batch.length).fill(Number.NaN);
    for (const item of list as Array<{
      index?: unknown;
      score?: unknown;
      relevance_score?: unknown;
    }>) {
      const score = typeof item.score === "number" ? item.score : item.relevance_score;
      if (
        typeof item.index === "number" &&
        item.index >= 0 &&
        item.index < batch.length &&
        typeof score === "number"
      ) {
        got[item.index] = score;
      }
    }
    if (got.some(Number.isNaN)) throw new Error("RERANK_URL did not score every text");
    scores.push(...got);
  }
  return scores;
}

/**
 * Returns the default dimensions per provider.
 */
function getDefaultDimensions(provider?: string): number {
  switch (provider) {
    case "openai":
      return 1536; // text-embedding-3-small
    case "ollama":
      return 768; // nomic-embed-text
    default:
      return DEFAULT_DIMENSIONS;
  }
}

/**
 * Generates a deterministic mock embedding from a simple hash.
 * Useful for tests and development without API keys.
 */
export function generateMockEmbedding(text: string, dimensions = DEFAULT_DIMENSIONS): number[] {
  const encoder = new TextEncoder();
  const bytes = encoder.encode(text).subarray(0, MAX_MOCK_INPUT_BYTES);

  const embedding: number[] = [];
  for (let i = 0; i < dimensions; i++) {
    let value = 0;
    for (let j = 0; j < bytes.length; j++) {
      value += Math.sin((i + 1) * (bytes[j] + 1) * 0.123) * Math.cos((j + 1) * 0.456);
    }
    embedding.push(Number(value.toFixed(6)));
  }

  return embedding;
}

/**
 * Checks whether a real embeddings provider is configured (one that can embed: Anthropic
 * and DeepSeek cannot).
 */
export function hasRealEmbeddingProvider(): boolean {
  return embeddingsTarget().kind !== "mock";
}
