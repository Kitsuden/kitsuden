# Plan: knowledge in the core

Status: planned, 2026-12-04. Starts once the search-language work (`feat/search-language`) and
kon-chat's hybrid search (`feat/chat-hybrid-search` in kitsuden-kons) are in a PR.

## Why

Search by meaning is in two places today, and the good one sits in a kon:

| Where                                   | What it does                                                                                           | Problem                                                                                                                                                                                                                                      |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Core: `vector_documents`, `/api/search` | One vector per document, `VECTOR(384)`                                                                 | Filled only by hand (`POST /api/search/index`, admin). Nothing indexes datasets. The fixed size breaks with any provider that is not 384 (OpenAI is 1536). Long texts are read by their first 128 tokens only. Hybrid merge adds raw scores. |
| Core: `datasets__search-entries`        | Words only, per-dataset language (0097)                                                                | No meaning: "¿es sumergible?" never finds "resistente al agua".                                                                                                                                                                              |
| kon-chat: `chat_chunks`                 | Passages cut to the model, the model stored per vector, meaning + words fused (RRF), optional reranker | Only kon-chat can use it.                                                                                                                                                                                                                    |

A full agent (kon-agile, kon-dc, kon-crm's `assistant` tool group) will want to read the same
documents a chat bot reads. The search belongs in the core, once, for every kon and for datasets.

## What moves to the core

One table and one service. The code is kon-chat's `chat.knowledge.ts`, made generic.

### Table `knowledge_passages` (migration 0099)

```
id            uuid primary key
owner         text not null      -- 'datasets' or a kon id ('kon-chat'); set by the core, never by the caller
collection    text not null      -- a dataset id, a bot id: whatever the owner groups by
source_id     text not null      -- the entry or document the passage came from
position      int  not null
title         text
text          text not null
language      regconfig not null default 'simple'   -- the 0097 configs: kitsuden_es, kitsuden_en…
words         tsvector generated always as (to_tsvector(language, coalesce(title,'') || ' ' || text)) stored
embedding     vector(1536)       -- smaller models zero-padded, as agent_memory (0098)
embedding_model text             -- '<model>/<dims>'; search compares one model's rows
created_at    timestamptz
```

Indexes: HNSW on `embedding`, GIN on `words`, `(owner, collection, source_id)`. RLS on, like every
core table; kons never touch the table, only the service.

### Service `services/knowledge.ts`

- `passageSize(model)`, `chunkText`: from kon-chat (128 tokens → 320 characters, 800 without a limit).
- `index(owner, collection, sourceId, {title, text, language})`: embed first, then replace the
  source's passages, so a provider failure leaves the old ones.
- `remove(owner, collection, sourceId?)`, `reindex(owner, collection)`.
- `search(owner, collections[], question, {limit, language})`: meaning and words, fused by RRF;
  reranked when `RERANK_URL` is set; the thresholds measured for kon-chat (similarity 0.2,
  rerank 0.02, top 12). Words only without an embeddings provider.

### `ctx.knowledge` for kons

`ctx.knowledge.{index, remove, reindex, search}`, with `owner` fixed to the calling kon's id by the
module loader: a kon sees only its own passages. Optional in `KonContext`, like `ctx.ai`.

## What changes on top

1. **Datasets.** A dataset opts in (`semantic_search`, off by default: it costs embeddings). Entry
   writes queue an index job for the dataset's text fields. `datasets__search-entries` gains
   `mode=hybrid`: today's ranking (0097) fused with passages by RRF. Results are entry ids
   re-read through the normal access path, so RLS and per-dataset scopes still decide what an
   agent sees.
2. **kon-chat (now kon-assistant 2.0.0).** Its search calls `ctx.knowledge` (owner `kon-assistant`,
   collection = bot id, source = document id, scope = the conversation of an attachment).
   `chat_documents` stays (what each bot knows is a permission decision of the kon). Instead of
   copying `chat_chunks`, its migration 0005 adds `chat_documents.knowledge_indexed_at` and a
   `knowledge-move` job indexes the documents' original text again, 25 per job, after startup: the
   passages are then cut and embedded by the core's current model. `chat_chunks` is dropped in 3.0.
   Kons on a core without `ctx.knowledge` keep the kon's own search until then.
3. **`vector_documents` and `/api/search/index`.** Deprecated (docs/api-stability.md): `/api/search`
   reads passages; the old table is dropped after one version.
4. **`agent_memory`.** Not moved in this plan. Notes are short; revisit if long notes appear.

## What stays where

- **Core:** passages, embeddings, words, reranker, the search.
- **kon-chat / kon-assistant:** which documents each bot knows, who may talk to it, the widget,
  spending limits, handoff to a person.
- **kon-koe:** channels, inbox, contacts, conversations.
- **kon-crm:** its `assistant` tool group. Agents use it through MCP or through a team bot; kon-crm
  does not depend on kon-chat.

## Order

1. Migration 0099 + `services/knowledge.ts` + unit tests (port kon-chat's 13).
2. `ctx.knowledge` in `kon-api.ts` and the module loader; rebuild `@kitsuden/shared`.
3. kon-chat on `ctx.knowledge` + its copy migration; e2e on real pgvector and TEI must still give
   12/12 (11/12 and 3/3 with the reranker).
4. Datasets opt-in, index job, `mode=hybrid`; API tests on Postgres.
5. `/api/search` on passages, `vector_documents` deprecated.
6. Rename kon-chat: done as kon-assistant 2.0.0 (core migration 0101, `RENAMED_KONS`, kon.json
   `mount.formerPaths: ["/api/chat"]`). The old scopes are not accepted at runtime: 0101 rewrites the
   scopes, tools, toolsets and approval settings the core stores; scopes kept outside the core must
   be renamed by hand (kon-assistant's README, "Upgrading from kon-chat").

## Open questions for the owner

- ~~The kon-chat name.~~ kon-assistant.
- Datasets opt-in per dataset (proposed) or on for every dataset with text fields.
