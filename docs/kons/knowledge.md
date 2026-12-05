# Kon knowledge: one search over a kon's own texts

`ctx.knowledge` lets a kon index its own texts (a bot's documents, a wiki's
pages, a help centre) and search them by meaning and by words, the same way
the core searches datasets and `/api/search`. The kon gives text; the core
cuts it into passages, embeds them with the configured provider, keeps the
words in the text's language, and merges both searches. A kon never handles
vectors, models or SQL.

It is optional: an older core has no `ctx.knowledge`, and a kon that must run
there keeps its own search for that case.

## What a kon sees

Every passage belongs to an **owner**, which the core sets to the kon's id
when it builds the kon's context (`lib/kon-setup.ts`). A kon cannot name
another owner, so it reads and writes only its own passages. The table
(`knowledge_passages`, migration 0099) is system-only under row-level
security: nobody reads it through the API. Whatever the kon returns to a
caller is its own decision, after its own authorization.

Inside a kon, passages are grouped in **collections** (what the kon groups
by: a bot, a space) and come from **sources** (a document, a record). A
**scope** narrows a source to the searches that name it, for example a file
attached to one conversation.

## The calls

```ts
// Index (or re-index: the same collection + sourceId replaces its passages).
await ctx.knowledge?.index({
  collection: botId,
  sourceId: documentId,
  title: "Returns policy",
  text,
  language: "spanish", // PostgreSQL text search config; default "simple"
  scope: null, // or a conversation id
});

// Search one or more collections.
const hits = await ctx.knowledge?.search({
  collections: [botId],
  question: "¿Puedo devolver un reloj?",
  scope: conversationId, // also passages with this scope
});
// → [{ collection, sourceId, scope, title, text, score }], best first

await ctx.knowledge?.remove(botId, documentId); // one source
await ctx.knowledge?.remove(botId); // the whole collection
await ctx.knowledge?.status(botId); // { passages, sources, stale, model }
```

Errors carry `code`: `invalid` (a name or language that is not valid) or
`too-much` (a text of more than 2,000 passages: split it). A provider that
fails to embed throws and leaves the old passages in place.

## How a search works

1. **Passages sized to the model.** A passage is about as long as the
   embeddings model reads (three characters per token, between 200 and 800
   characters), cut at paragraph and sentence boundaries with 15% overlap.
   The local multilingual model reads 128 tokens; its server would cut the
   rest without an error.
2. **By meaning.** The question is embedded and compared only with passages
   embedded by the same model (`embedding_model` is `<model>/<dimensions>`
   on every passage). Vectors of two models are not comparable, even of the
   same size. Without an embeddings provider this step is skipped: a made-up
   vector would look like a match.
3. **By words.** Full-text search in the source's language, accents folded
   (`kitsuden_<language>` configurations, migration 0097). A passage must
   share at least 30% of the question's words. This is what finds a product
   code or a rare name.
4. **Merged by place** (reciprocal rank fusion, k = 60), twenty candidates
   from each side.
5. **Reranked** when the core has a reranking model (`RERANK_URL`): the best
   twelve are read together with the question, put in order, and those it
   finds unrelated are dropped. A question about something the texts do not
   cover gets nothing, not the closest wrong passage.

`status().stale` counts passages made by another model than the current one:
after changing the embeddings model, re-index those sources.

## Datasets and `/api/search`

The core uses the same passages for itself:

- **Datasets** with `semanticSearch` switched on (per dataset, off by default)
  are indexed in the background (queue `datasets:knowledge`) when an entry is
  created, changed, deleted, restored or imported. `GET …/search?mode=hybrid`
  merges the dataset's own filters and words with the passages, and every hit
  is read again through the caller's access.
- **`/api/search`** keeps its documents under the owner `core-search`. The old
  `vector_documents` table (fixed 384 dimensions, filled only by hand) is
  deprecated and no longer searched.

## Moving a kon onto it

A kon that had its own chunks and vectors (kon-assistant, formerly kon-chat):

1. When `ctx.knowledge` exists, index into it on every write and search it;
   keep the old path only when it is absent.
2. Index every existing source once (a startup or queue step that marks what
   it moved), and keep the old tables one version so a rollback still works.
3. Drop the old tables in the next major version.
