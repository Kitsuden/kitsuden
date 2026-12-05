# Local AI: embeddings, semantic search and a second opinion

Kitsuden uses small **utility** models, never a large LLM, for three things.
All three talk to a model server over HTTP, so the model runs wherever you want
(the same machine, a GPU box) and the API stays light. No Rust, no native
inference inside the API process.

## 1. Embeddings

`apps/api/src/services/embeddings.ts`, by priority:

| Setting                                                       | Provider                                                                                                                              |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `EMBEDDINGS_URL` (+ `EMBEDDINGS_MODEL`, `EMBEDDINGS_API_KEY`) | any **OpenAI-compatible** `/v1/embeddings` server: Hugging Face text-embeddings-inference, Infinity, llama.cpp server, Ollama's `/v1` |
| `OPENAI_API_KEY`                                              | OpenAI (`text-embedding-3-small`, or `EMBEDDINGS_MODEL`)                                                                              |
| `OLLAMA_BASE_URL`                                             | Ollama                                                                                                                                |
| none                                                          | a deterministic test vector (same text → same vector). Fine for tests, useless for real search                                        |

Anthropic and DeepSeek have no embeddings API: with only their keys there is no provider, and
whatever needs one falls back (exact cache, lexical code search, memory by importance).

Everything in the API that embeds text uses this one provider: knowledge passages (`/api/search`,
datasets with semantic search, `ctx.knowledge` in kons), `defineModel` semantic search, agent memory, the LLM response cache, the
code graph's semantic search (`GET /api/code-graph/semantic`) and kons through `ctx.ai`. The
agent engine's customer-data guard therefore checks one host: with `EMBEDDINGS_URL` on this
machine, a run's texts reach the embeddings model unredacted even when an OpenAI key is set.

With `EMBEDDINGS_URL` the API sends a `dimensions` only when the caller asks for a size or
`EMBEDDINGS_DIMENSIONS` sets one; otherwise the model answers in its own size. Each vector
column has a fixed size:

| Column                         | Size                              | Filled by                                                                     |
| ------------------------------ | --------------------------------- | ----------------------------------------------------------------------------- |
| `knowledge_passages`           | 1536                              | [`ctx.knowledge`](../kons/knowledge.md), datasets, `/api/search`; zero-padded |
| `vector_documents`             | 384                               | deprecated (0099): no longer written or searched                              |
| `defineModel` semantic search  | its `dimensions` (384 by default) | `model-embeddings.ts`                                                         |
| `agent_memory` (agent engine)  | 1536                              | OpenAI asked for 1536; a smaller model is zero-padded (below)                 |
| `brain_notes.embedding_vector` | 384                               | the brain's own provider: `KITSUDEN_BRAIN_EMBEDDINGS` (lexical by default)    |

**Agent memory with a smaller model.** A 384 vector padded with zeros to 1536 has the same
cosine similarity to another padded vector as the originals, so a local model works for
memory without changing the column. A model larger than 1536 is refused (cutting it loses
meaning) and the memory is saved without a vector. Each vector stores its model in
`embedding_model` (migration 0098) and search compares only rows of the model in use: after
switching provider the old memories drop out of semantic search (they are still found by
importance) instead of ranking at random. Memories from before 0098 have no model and are
left to that fallback.

**Brain notes** keep their own switch, because a note stores the kind of its vector and a
lexical note is not comparable with a semantic one. To use the same local service:
`KITSUDEN_BRAIN_EMBEDDINGS=http`, `KITSUDEN_BRAIN_EMBEDDINGS_URL=http://127.0.0.1:8081/v1`,
`KITSUDEN_BRAIN_EMBEDDINGS_MODEL=paraphrase-multilingual-MiniLM-L12-v2`.

**What kons get** (`ctx.ai`): `embed(texts)` (batched), `embeddingModel()` and `rerank(query, texts)`.
`embeddingModel()` names the model in use (`<model>/<dimensions>`, learned once with one short embedding) and
how many tokens it reads: text-embeddings-inference says it at `GET /info`, OpenAI's models read 8191, and
`EMBEDDINGS_MAX_INPUT_TOKENS` overrides both. The core's knowledge passages ([`ctx.knowledge`](../kons/knowledge.md))
store the name next to each passage, compare a question only with passages of that model, and cut passages
to fit what the model reads.

**A reranker** (optional, `RERANK_URL`): a cross-encoder that reads the question and a passage together and
scores how related they are, which ranks better than comparing two vectors made apart. `rerank()` calls a
text-embeddings-inference server's `POST /rerank` (32 texts per request; the Cohere/Jina answer shape is
read too) and returns `null` without `RERANK_URL`. A knowledge search sends it the best twelve passages it found and
drops those scored under 0.02. Measured on a shop's help pages in Spanish (12 customer questions, 3
unrelated ones), with the local models below:

| Search (measured in kon-assistant, now core)    | Right passage first | Unrelated → nothing | Per question |
| ----------------------------------------------- | ------------------- | ------------------- | ------------ |
| before: 800-character passages, by meaning only | 10/12               | 2/3                 | ~150 ms      |
| passages sized to the model, meaning + words    | 12/12               | 2/3                 | ~170 ms      |
| the same, with the reranker                     | 11/12               | 3/3                 | ~450 ms      |

The reranker's one miss was "do I pay customs if I live in Tenerife?" (it does not know Tenerife is in the
Canary Islands); its gain is that an unrelated question reaches the model with no passages instead of the
closest wrong one. Text sent to `RERANK_URL` is customer text, like the embeddings: keep it on this machine.

## 2. Semantic search in `defineModel`

```ts
defineModel({
  name: "article",
  description: "An article that can be searched by meaning.",
  fields: { title: field.text({ required: true }), body: field.longText() },
  access: { read: "public", write: "staff" },
  semantics: { fields: ["title", "body"], dimensions: 768 },
});
```

- `makemigrations` adds `embedding vector(768)` and an HNSW index (cosine).
- Every create/update queues the row's embedding on the Postgres queue, in the
  same transaction; the worker computes it with the provider above.
- The model gains `search-articles` (`GET /articles/search?q=&limit=`), with
  the same access policy and RLS as listing, and a `score` per row. It is a
  normal operation: REST, OpenAPI, MCP tool and typed SDK method.
- `dimensions` must match the model your provider serves (OpenAI small: 1536;
  `nomic-embed-text`: 768; `all-MiniLM-L6-v2`: 384). Changing it later clears
  the embeddings (the migration warns).

## 3. A prompt-injection classifier, as a second opinion

With `INJECTION_CLASSIFIER_URL`, every new **proposal** (human approval) is sent
in the background to a text classifier (`POST { "inputs": "<text>" }`, answer
`{ label, score }` or a Hugging Face list of them). The verdict is stored with
the proposal and the reviewer sees a warning in the panel when it looks like
an injection.

It is the **second** layer, never the first: it does not approve or reject
anything, because a classifier misses things. Human approval of sensitive
actions remains the defence.

## Example: a local embeddings server

`docker-compose.local-ai.yml` at the repository root runs Hugging Face
text-embeddings-inference (CPU, pinned by digest) with
`sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2`: 384 dimensions, 50+
languages, no `query:`/`passage:` prefixes (the e5 models want them and the API does not
send them). It reads only the first **128 tokens** (about 90 words) of each text: the
server cuts the rest without an error, so a long page is found by its opening only.

```bash
docker compose -f docker-compose.local-ai.yml up -d   # first start downloads ~470 MB
```

```dotenv
EMBEDDINGS_URL=http://127.0.0.1:8081
```

For English-only content, `BAAI/bge-small-en-v1.5` (also 384) ranks better.

The reranker runs from the same file, with `--profile rerank`: `cross-encoder/mmarco-mMiniLMv2-L12-H384-v1`
(Apache-2.0, multilingual, ~470 MB, port 8082).

```bash
docker compose -f docker-compose.local-ai.yml --profile rerank up -d
```

```dotenv
RERANK_URL=http://127.0.0.1:8082
```

Measure before going further: if a local model is too slow on CPU, use a GPU
host for the model server rather than moving inference into the API.
