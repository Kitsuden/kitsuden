-- 0098 — Which embeddings model made each agent memory's vector
-- ═══════════════════════════════════════════════════════════════════════════════
--
-- `agent_memory.embedding` is vector(1536). The engine now fills it from the API's one
-- embeddings provider (services/embeddings.ts): OpenAI at 1536, or a local service such
-- as the 384-dimension model of docker-compose.local-ai.yml, zero-padded to 1536 (cosine
-- similarity between padded vectors equals the originals').
--
-- Vectors of two models share no space. After switching provider the old rows would rank
-- at random in semantic search and, being a non-empty result, hide the fallback by
-- importance. So each vector records its model ("<model>/<dimensions>") and search
-- compares only rows of the model in use. Rows from before this migration keep NULL and
-- are left out of semantic search: until now the engine asked for embeddings with the chat
-- model (OpenAI refused) or got none, so the vectors they hold are mostly the mock's.

ALTER TABLE agent_memory ADD COLUMN IF NOT EXISTS embedding_model text;

COMMENT ON COLUMN agent_memory.embedding_model IS
'Model that made `embedding`, as "<model>/<dimensions>". Semantic search compares only rows of the model in use. NULL: no vector, or one from before 0098.';
