/**
 * Dataset search in the dataset's language (migration 0097)
 * ============================================================================
 *
 * The rows of a dataset are indexed and searched with the dataset's `searchLanguage`,
 * accents folded, and a text search answers by relevance with `match {score, fragment}`.
 * Before, every dataset was indexed in English, keys of `data` counted as words, and
 * the search endpoint only compared the title with ILIKE.
 *
 * Real SQL on PGlite with its `unaccent` extension, the migration file as written.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { PGlite } from "@electric-sql/pglite";
import { unaccent } from "@electric-sql/pglite/contrib/unaccent";
import { respondError } from "@kitsuden/engine";
import { drizzle } from "drizzle-orm/pglite";
import { Hono } from "hono";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createTestKonContext } from "../../apps/api/src/lib/test-kon-context";
import { registerDatasetsPolicy } from "../../packages/core/datasets/datasets.policy";
import { createDatasetsRouter } from "../../packages/core/datasets/datasets.routes";
import {
  defaultSearchLanguage,
  isSearchLanguage,
} from "../../packages/core/datasets/datasets.search";

const ADMIN = { id: "u-admin", role: "admin" };
const EDITOR = { id: "u-editor", role: "editor" };

let client: PGlite;
let app: Hono;
let SPANISH = "";
let ENGLISH = "";

async function request(
  method: string,
  route: string,
  user: Record<string, unknown> | null,
  bodyValue?: unknown
): Promise<{ status: number; body: any }> {
  const res = await app.request(route, {
    method,
    headers: {
      "content-type": "application/json",
      ...(user ? { "x-test-user": JSON.stringify(user) } : {}),
    },
    body: bodyValue === undefined ? undefined : JSON.stringify(bodyValue),
  });
  const text = await res.text();
  let body: any = text;
  try {
    body = JSON.parse(text);
  } catch {
    /* text */
  }
  return { status: res.status, body };
}

async function entry(ds: string, title: string, data: unknown): Promise<string> {
  return (
    await client.query<{ id: string }>(
      `INSERT INTO data_entries (title, data_set_id, data) VALUES ($1, $2, $3) RETURNING id`,
      [title, ds, JSON.stringify(data)]
    )
  ).rows[0].id;
}

const search = (ds: string, query: string) => request("GET", `/${ds}/search?${query}`, ADMIN);

beforeEach(() => registerDatasetsPolicy());

afterAll(async () => {
  await client?.close();
});

beforeAll(async () => {
  client = new PGlite({ extensions: { unaccent } });
  await client.exec(`
    CREATE TABLE data_sets (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      name VARCHAR(200) NOT NULL,
      slug VARCHAR(200) NOT NULL UNIQUE,
      description TEXT,
      icon VARCHAR(50),
      kon_id VARCHAR(100),
      kon_settings JSONB,
      schema JSONB DEFAULT '[]',
      display_config JSONB,
      policy_json JSONB,
      workflow_json JSONB,
      content_config JSONB,
      source_name VARCHAR(300),
      source_url TEXT,
      source_license TEXT,
      source_version VARCHAR(60),
      fetched_at TIMESTAMPTZ,
      source_caveats JSONB DEFAULT '[]',
      semantic_search BOOLEAN NOT NULL DEFAULT false, -- 0099
      created_at TIMESTAMPTZ DEFAULT now(),
      updated_at TIMESTAMPTZ DEFAULT now()
    );
    CREATE TABLE data_entries (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      title VARCHAR(500) NOT NULL,
      data_set_id UUID NOT NULL REFERENCES data_sets(id) ON DELETE CASCADE,
      data JSONB NOT NULL DEFAULT '{}',
      owner_id TEXT,
      status VARCHAR(50) DEFAULT 'published',
      sort_order INTEGER DEFAULT 0,
      thumbnail_id UUID,
      created_at TIMESTAMPTZ DEFAULT now(),
      updated_at TIMESTAMPTZ DEFAULT now(),
      created_by_id TEXT,
      updated_by_id TEXT,
      search_vector tsvector
    );
    -- What 0022 leaves: the trigger, whose function 0097 replaces.
    CREATE FUNCTION data_entries_search_update() RETURNS trigger AS $$
    BEGIN RETURN NEW; END; $$ LANGUAGE plpgsql;
    CREATE TRIGGER data_entries_search_trigger BEFORE INSERT OR UPDATE ON data_entries
      FOR EACH ROW EXECUTE FUNCTION data_entries_search_update();
  `);
  await client.exec(
    readFileSync(
      join(__dirname, "../../apps/api/src/db/migrations/0097_dataset_search_language.sql"),
      "utf8"
    )
  );
  await client.exec(
    readFileSync(
      join(__dirname, "../../packages/core/datasets/migrations/0001_calculated_fields.sql"),
      "utf8"
    )
  );

  const db = drizzle(client);
  const requireAuth = async (c: any, next: any) =>
    c.get("user") ? next() : c.json({ error: "Unauthorized" }, 401);
  const requireRole = (roles: string[]) => async (c: any, next: any) =>
    roles.includes(c.get("user")?.role) ? next() : c.json({ error: "Forbidden" }, 403);
  const ctx = createTestKonContext({
    db: { instance: db } as any,
    auth: { requireAuth, requireRole, optionalAuth: requireAuth } as any,
  });

  app = new Hono();
  app.onError((err, c) => respondError(c, err));
  app.use("*", async (c, next) => {
    const raw = c.req.header("x-test-user");
    c.set("user" as never, (raw ? JSON.parse(raw) : null) as never);
    await next();
  });
  app.route("/", createDatasetsRouter(ctx));

  const created = await request("POST", "/", ADMIN, {
    name: "Guías",
    slug: "guias",
    searchLanguage: "spanish",
    policyJson: { readAccess: "public", writeAccess: "admin", enableRLS: false },
  });
  expect(created.status).toBe(201);
  SPANISH = created.body.id;

  ENGLISH = (
    await request("POST", "/", ADMIN, {
      name: "Running",
      slug: "running",
      policyJson: { readAccess: "public", writeAccess: "admin", enableRLS: false },
    })
  ).body.id;

  await entry(SPANISH, "Guía de personajes", {
    rarity: "legendaria",
    texto: "Construcción del personaje y armas para el abismo",
  });
  await entry(SPANISH, "Equipos del abismo", { rarity: "épica", texto: "Mejores equipos" });
  await entry(SPANISH, "Abismo: todos los pisos", { rarity: "legendaria", texto: "Mapa" });
  await entry(ENGLISH, "Corriendo por la torre", { note: "speedrun" });
});

describe("the dataset's search language", () => {
  it("is stored when the dataset is created, and the default comes from the installation", async () => {
    const got = await request("GET", `/${SPANISH}`, ADMIN);
    expect(got.body.searchLanguage).toBe("spanish");
    const english = await request("GET", `/${ENGLISH}`, ADMIN);
    expect(english.body.searchLanguage).toBe(defaultSearchLanguage());
  });

  it("only takes a known PostgreSQL configuration", async () => {
    expect(isSearchLanguage("spanish")).toBe(true);
    expect(isSearchLanguage("klingon")).toBe(false);
    const r = await request("POST", "/", ADMIN, {
      name: "X",
      slug: "x",
      searchLanguage: "klingon",
    });
    expect(r.status).toBe(400);
  });

  it("is changed only by whoever may change the policy, since it re-indexes every row", async () => {
    const r = await request("PATCH", `/${ENGLISH}`, EDITOR, { searchLanguage: "spanish" });
    expect(r.status).toBe(403);
  });

  it("re-indexes the rows when it changes", async () => {
    // English does not stem "corriendo" to the root of "correr"; Spanish does.
    expect((await search(ENGLISH, "q=correr")).body.total).toBe(0);
    const r = await request("PATCH", `/${ENGLISH}`, ADMIN, { searchLanguage: "spanish" });
    expect(r.status).toBe(200);
    const after = await search(ENGLISH, "q=correr");
    expect(after.body.data.map((d: any) => d.title)).toEqual(["Corriendo por la torre"]);
  });
});

describe("text search", () => {
  it("folds accents and stems in the dataset's language", async () => {
    const r = await search(SPANISH, "q=guia%20personaje");
    expect(r.status).toBe(200);
    expect(r.body.data.map((d: any) => d.title)).toEqual(["Guía de personajes"]);
  });

  it("finds the values of data, not its keys", async () => {
    const values = await search(SPANISH, "q=construcciones");
    expect(values.body.data.map((d: any) => d.title)).toEqual(["Guía de personajes"]);
    expect((await search(SPANISH, "q=rarity")).body.total).toBe(0);
  });

  it("answers by relevance, each row with its score and the passage that matched", async () => {
    const r = await search(SPANISH, "q=abismo");
    expect(r.body.total).toBe(3);
    // In the title (weight A) before in a value (weight B).
    expect(r.body.data.at(-1).title).toBe("Guía de personajes");
    for (const d of r.body.data) {
      expect(d.match.score).toBeGreaterThan(0);
      expect(d.match.fragment.toLowerCase()).toContain("abismo");
    }
  });

  it("still finds half a word in the title", async () => {
    const r = await search(SPANISH, "q=perso");
    expect(r.body.data.map((d: any) => d.title)).toEqual(["Guía de personajes"]);
    expect(r.body.data[0].match.score).toBe(0);
  });

  it("takes web search syntax", async () => {
    const r = await search(SPANISH, "q=abismo%20-mapa");
    expect(r.body.data.map((d: any) => d.title).sort()).toEqual([
      "Equipos del abismo",
      "Guía de personajes",
    ]);
  });

  it("with fields=match returns only id, title, status and match", async () => {
    const r = await search(SPANISH, "q=abismo&fields=match");
    expect(r.status).toBe(200);
    for (const d of r.body.data) {
      expect(Object.keys(d).sort()).toEqual(["id", "match", "status", "title"]);
    }
  });

  it("without q, rows come whole and without match, as before", async () => {
    const r = await search(SPANISH, "limit=10");
    expect(r.body.total).toBe(3);
    expect(r.body.data[0].data).toBeTruthy();
    expect(r.body.data[0].match).toBeUndefined();
  });

  it("counts a facet without its own filter but with the text query", async () => {
    // Before, with q the facet found its filter by position: the rarity facet kept the
    // rarity filter and dropped the text query instead.
    const r = await search(SPANISH, "q=abismo&filters=rarity:legendaria&facets=rarity");
    expect(r.body.total).toBe(2);
    const counts = Object.fromEntries(r.body.facets[0].values.map((v: any) => [v.value, v.count]));
    expect(counts).toEqual({ legendaria: 2, épica: 1 });
  });
});
