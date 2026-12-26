/**
 * Installing a kon from the panel (docs/kons/one-click-install.md), end to end on PGlite
 * ============================================================================
 *
 * A real signed registry is built in a temp folder with the CLI's own publish code (keys made
 * for this run, never written to the repository), then:
 *
 *   · the plan verifies and checks without running kon code, and refuses what a panel install
 *     cannot do (npm packages the image lacks, a non-transactional migration);
 *   · installing needs the plan's exact hashes, applies the migrations, and the kon answers
 *     through the catch-all on an app that has ALREADY served requests, with its rate limit;
 *     an unknown path still gets the same 404;
 *   · a plan installs once;
 *   · a migration that fails leaves no table, no record and no mount;
 *   · tampered package bytes in the database are refused before anything is unpacked;
 *   · removing takes the routes out at once and keeps the tables;
 *   · an AGENT asking to install gets a proposal (202) even with approvals switched off.
 *
 * kitsuden-test: needs-no-kons
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const pg = new PGlite();
const testDb = drizzle(pg);
const audit: { action: string; success: boolean }[] = [];
const proposals: unknown[] = [];

vi.mock("../../apps/api/src/db", () => ({ db: testDb, isPgMem: false }));
vi.mock("../../apps/api/src/lib/logger", () => ({
  logger: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {}, child: () => ({}) },
}));
vi.mock("../../apps/api/src/services/agent-audit", async (original) => ({
  ...((await original()) as object),
  registerAgentAction: async (e: { action: string; success: boolean }) => {
    audit.push({ action: e.action, success: e.success });
  },
}));
// The panel's two caches of what kons exist (its screens come from them): a mount or a removal
// must drop both, or the kon's screens show up only after they expire or a restart.
const panelCacheDrops: string[] = [];
vi.mock("../../apps/api/src/services/admin-registry", () => ({
  clearAdminRegistryCache: () => panelCacheDrops.push("registry"),
}));
vi.mock("../../apps/api/src/services/scanner", async (original) => ({
  ...((await original()) as object),
  clearPackageScanCache: () => panelCacheDrops.push("scan"),
}));
vi.mock("../../apps/api/src/lib/approvals", async (original) => ({
  ...((await original()) as object),
  createProposal: async (d: unknown) => {
    proposals.push(d);
    return { proposal: { id: "proposal-1", status: "pending" }, next: true };
  },
  proposalProblem: () => ({ code: "KITSUDEN_E_APPROVAL_REQUIRED", proposal: { id: "proposal-1" } }),
}));

const ROOT = resolve(__dirname, "../..");
const MIGRATIONS = join(ROOT, "apps/api/src/db/migrations");
const sig = await import("../../packages/cli/src/registry/signature");
const pub = await import("../../packages/cli/src/registry/publish");
const { KONS_SDK_VERSION } = await import("@kitsuden/shared");

// A temp registry outside the repo; the API's work folder inside it (gitignored `.kitsuden/`), so
// the kon's `import "hono"` resolves like it would in the image.
const base = mkdtempSync(join(tmpdir(), "kitsuden-one-click-"));
const registryDir = join(base, "registry");
const work = join(ROOT, "apps/api/.kitsuden", `test-one-click-${process.pid}`);

const registryKeys = sig.generateKeys();
const publisherKeys = sig.generateKeys();

function write(path: string, content: string | object) {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, typeof content === "string" ? content : JSON.stringify(content, null, 2));
}

/** A kon folder: kon.json, index.js (a kon definition) and its migrations. */
function makeKon(
  id: string,
  o: { sql?: string; tables?: string[]; npm?: Record<string, string>; rateLimit?: number } = {}
) {
  const dir = join(base, "src", id);
  const bare = id.replace(/^kon-/, "");
  write(join(dir, "kon.json"), {
    id,
    name: `Kon ${bare}`,
    description: `The ${bare} test kon`,
    version: "1.0.0",
    sdk: KONS_SDK_VERSION,
    kitsuden: ">=0.0.0",
    license: "MIT",
    author: "Test Publisher",
    repository: "https://example.com/kon.git",
    permissions: { scopes: [], hosts: [], sensitive: [] },
    tables: o.tables ?? [],
    mount: { path: `/api/${bare}` },
  });
  write(join(dir, "package.json"), {
    name: `@test/${id}`,
    version: "1.0.0",
    type: "module",
    ...(o.npm ? { dependencies: o.npm } : {}),
  });
  write(
    join(dir, "index.js"),
    `import { Hono } from "hono";
export const kon = {
  id: ${JSON.stringify(id)},
  sdk: ${KONS_SDK_VERSION},
  mountPath: ${JSON.stringify(`/api/${bare}`)},
  rateLimits: ${o.rateLimit ? JSON.stringify([{ path: "/limited", limit: o.rateLimit, window: 60 }]) : "[]"},
  createRouter() {
    const r = new Hono();
    r.get("/", (c) => c.json({ kon: ${JSON.stringify(id)} }));
    r.get("/limited", (c) => c.json({ ok: true }));
    return r;
  },
};
`
  );
  if (o.sql) write(join(dir, "migrations", "0001_init.sql"), o.sql);
  return dir;
}

function publishKon(dir: string) {
  return pub.publish({
    dir,
    registryDir,
    registryName: "test",
    key: sig.readSecretKey(publisherKeys.secretKey),
    recordKey: sig.readSecretKey(registryKeys.secretKey),
  });
}

let plan: typeof import("../../apps/api/src/lib/kon-registry/plan");
let install: typeof import("../../apps/api/src/lib/kon-registry/install");
let hot: typeof import("../../apps/api/src/lib/hot-kons");
let store: typeof import("../../apps/api/src/lib/kon-registry/store");
let materialize: typeof import("../../apps/api/src/lib/kon-registry/materialize");
const who = { userId: "admin-1" };
const app = new Hono();

async function tableExists(name: string): Promise<boolean> {
  const r = await pg.query(`SELECT 1 FROM information_schema.tables WHERE table_name = $1`, [name]);
  return r.rows.length > 0;
}

beforeAll(async () => {
  mkdirSync(registryDir, { recursive: true });
  // The registry: one good kon, one whose migration fails, one that needs npm packages.
  publishKon(
    makeKon("kon-hello", {
      tables: ["hello_notes"],
      sql: "CREATE TABLE hello_notes (id serial PRIMARY KEY, body text NOT NULL);",
      rateLimit: 2,
    })
  );
  publishKon(
    makeKon("kon-broken", {
      tables: ["broken_items"],
      sql: "CREATE TABLE broken_items (id int);\nSELECT 1 / 0;",
    })
  );
  publishKon(makeKon("kon-needs-npm", { npm: { "left-pad-that-does-not-exist": "^1.0.0" } }));
  publishKon(
    makeKon("kon-concurrent", { sql: "CREATE INDEX CONCURRENTLY x ON hello_notes (body);" })
  );

  process.env.KITSUDEN_KON_REGISTRY_URL = pathToFileURL(join(registryDir, "index.json")).href;
  process.env.KITSUDEN_KON_REGISTRY_KEY = registryKeys.publicKey;
  process.env.KITSUDEN_KON_REGISTRY_NAME = "test";
  process.env.KITSUDEN_KON_REGISTRY_DIR = work;
  process.env.RATE_LIMIT_ENABLED = "true";

  // The core tables these steps touch, with their real DDL.
  await pg.exec(`CREATE TABLE auth_users (id text PRIMARY KEY);
    INSERT INTO auth_users (id) VALUES ('admin-1');
    CREATE TABLE modules (
      key varchar(100) PRIMARY KEY, name varchar(200) NOT NULL, description text,
      icon varchar(50), category varchar(100), enabled boolean NOT NULL DEFAULT false,
      grimoire_id varchar(100), settings jsonb DEFAULT '{}', sidebar_path varchar(200),
      sidebar_icon varchar(50), sidebar_badge varchar(50),
      created_at timestamptz NOT NULL DEFAULT now());`);
  await pg.exec(readFileSync(join(MIGRATIONS, "0009_installed_kons.sql"), "utf8"));
  await pg.exec(readFileSync(join(MIGRATIONS, "0104_kon_registry_install.sql"), "utf8"));

  plan = await import("../../apps/api/src/lib/kon-registry/plan");
  install = await import("../../apps/api/src/lib/kon-registry/install");
  hot = await import("../../apps/api/src/lib/hot-kons");
  store = await import("../../apps/api/src/lib/kon-registry/store");
  materialize = await import("../../apps/api/src/lib/kon-registry/materialize");

  app.get("/api/health", (c) => c.json({ ok: true }));
  hot.registerHotKonDispatcher(app);
  app.notFound((c) => c.json({ error: "Not found", path: c.req.path }, 404));
  // The route table is frozen from here on: everything below is mounted without a restart.
  expect((await app.request("/api/health")).status).toBe(200);
}, 120_000);

afterAll(async () => {
  hot.stopHotKonSync();
  rmSync(base, { recursive: true, force: true });
  rmSync(work, { recursive: true, force: true });
  await pg.close();
});

describe("plan", () => {
  it("verifies and describes the kon, without running its code", async () => {
    const p = await plan.makePlan({ kon: "hello" }, "admin-1", { taken: () => [] });
    expect(p.installable).toBe(true);
    expect(p.kons.map((k) => `${k.id}@${k.version}`)).toEqual(["kon-hello@1.0.0"]);
    const k = p.kons[0]!;
    expect(k.publisher).toBe("Test Publisher");
    expect(k.keyId).toBe(publisherKeys.keyId);
    expect(k.tables).toEqual(["hello_notes"]);
    expect(k.mount).toBe("/api/hello");
    expect(p.accept).toEqual({ "kon-hello@1.0.0": k.sha256 });
    // The verified bytes are in the database now, for every replica.
    expect(await store.storedPackage(k.sha256)).not.toBeNull();
    // Nothing installed, no table.
    expect(await store.registryKonRows()).toEqual([]);
    expect(await tableExists("hello_notes")).toBe(false);
  });

  it("refuses npm packages the image does not have", async () => {
    const p = await plan.makePlan({ kon: "kon-needs-npm" }, "admin-1", { taken: () => [] });
    expect(p.installable).toBe(false);
    expect(p.problems.join("\n")).toMatch(/left-pad-that-does-not-exist/);
  });

  it("refuses a migration that cannot run in one transaction", async () => {
    const p = await plan.makePlan({ kon: "kon-concurrent" }, "admin-1", { taken: () => [] });
    expect(p.installable).toBe(false);
    expect(p.problems.join("\n")).toMatch(/CONCURRENTLY/i);
  });

  it("refuses a mount another route already serves", async () => {
    const p = await plan.makePlan({ kon: "kon-hello" }, "admin-1", {
      taken: () => ["/api/hello"],
    });
    expect(p.installable).toBe(false);
  });

  it("reads the registry key from the path of its .pub file", async () => {
    // What `kitsuden kon keygen` writes and what an operator has at hand (or a mounted secret).
    const pub = join(base, "registry.pub");
    writeFileSync(pub, registryKeys.publicKey);
    const saved = process.env.KITSUDEN_KON_REGISTRY_KEY;
    process.env.KITSUDEN_KON_REGISTRY_KEY = pub;
    try {
      const p = await plan.makePlan({ kon: "kon-hello" }, "admin-1", { taken: () => [] });
      expect(p.installable).toBe(true);
    } finally {
      process.env.KITSUDEN_KON_REGISTRY_KEY = saved;
    }
  });

  it("a kon removed after loading at startup says to restart, not that it overlaps itself", async () => {
    const activation = await import("../../apps/api/src/lib/kon-activation");
    activation.markKonRemoved("kon-hello");
    try {
      // Its old routes still hold the mount in this process.
      const p = await plan.makePlan({ kon: "kon-hello" }, "admin-1", {
        taken: () => ["/api/hello"],
      });
      expect(p.installable).toBe(false);
      expect(p.problems.join("\n")).toMatch(/removed while the API was running.*Restart the API/);
      expect(p.problems.join("\n")).not.toMatch(/overlaps/);
    } finally {
      activation.markKonRemoved("kon-hello", false);
    }
  });

  it("refuses an index signed by another registry key", async () => {
    const other = sig.generateKeys();
    const saved = process.env.KITSUDEN_KON_REGISTRY_KEY;
    process.env.KITSUDEN_KON_REGISTRY_KEY = other.publicKey;
    try {
      await expect(plan.makePlan({ kon: "kon-hello" }, "admin-1")).rejects.toMatchObject({
        status: 502,
        reason: "verification_failed",
      });
    } finally {
      process.env.KITSUDEN_KON_REGISTRY_KEY = saved;
    }
  });
});

describe("install", () => {
  it("needs exactly the reviewed hashes", async () => {
    const p = await plan.makePlan({ kon: "kon-hello" }, "admin-1", { taken: () => [] });
    await expect(
      install.installPlan(p.id, { "kon-hello@1.0.0": "0".repeat(64) }, who)
    ).rejects.toMatchObject({ reason: "plan_mismatch" });
    await expect(install.installPlan(p.id, {}, who)).rejects.toMatchObject({
      reason: "plan_mismatch",
    });
  });

  it("installs, migrates and serves the kon on an app that already served requests", async () => {
    const p = await plan.makePlan({ kon: "kon-hello" }, "admin-1", { taken: () => [] });
    panelCacheDrops.length = 0;
    const r = await install.installPlan(p.id, p.accept, who);
    // The panel lists the kon's screens at once (found by trying the panel end to end).
    await vi.waitFor(() => expect(panelCacheDrops).toEqual(["scan", "registry"]));
    expect(r.kons).toEqual([
      expect.objectContaining({ id: "kon-hello", mounted: true, enabled: true }),
    ]);
    expect(r.applied).toEqual(["kon-hello/0001_init.sql"]);
    expect(await tableExists("hello_notes")).toBe(true);
    const [row] = await store.registryKonRows();
    expect(row).toMatchObject({ konId: "kon-hello", enabled: true, sha256: p.kons[0]!.sha256 });

    const res = await app.request("/api/hello");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ kon: "kon-hello" });
    // The same 404 as before for a path no kon claims.
    const missing = await app.request("/api/nothing-here");
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ error: "Not found" });
    expect(audit).toContainEqual({ action: "kon_installed", success: true });

    // A plan installs once.
    await expect(install.installPlan(p.id, p.accept, who)).rejects.toMatchObject({
      reason: "plan_used",
    });
  });

  it("applies the kon's declared rate limit from its first request", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 3; i++) {
      statuses.push(
        (
          await app.request("/api/hello/limited", {
            headers: { "x-forwarded-for": "198.51.100.9" },
          })
        ).status
      );
    }
    expect(statuses.slice(0, 2)).toEqual([200, 200]);
    expect(statuses[2]).toBe(429);
  });

  it("a failed migration leaves no table, no record and no mount", async () => {
    const p = await plan.makePlan({ kon: "kon-broken" }, "admin-1", { taken: () => [] });
    expect(p.installable).toBe(true);
    await expect(install.installPlan(p.id, p.accept, who)).rejects.toMatchObject({
      reason: "migration_failed",
    });
    expect(await tableExists("broken_items")).toBe(false);
    expect((await store.registryKonRows()).map((r) => r.konId)).toEqual(["kon-hello"]);
    expect((await app.request("/api/broken")).status).toBe(404);
    expect(audit).toContainEqual({ action: "kon_install_failed", success: false });
  });

  it("refuses tampered package bytes in the database", async () => {
    const [row] = await store.registryKonRows();
    const pkg = (await store.storedPackage(row!.sha256!))!;
    const tampered = Buffer.from(pkg.tgz);
    tampered[tampered.length - 20] ^= 0xff;
    expect(() => materialize.verifyStored({ ...pkg, tgz: tampered }, row!.manifest)).toThrow();
    expect(() => materialize.verifyStored(pkg, row!.manifest)).not.toThrow();
  });
});

describe("remove", () => {
  it("takes the routes out at once and keeps the tables", async () => {
    const routes = await import("../../apps/api/src/lib/kon-routes");
    expect(routes.konMountPath("kon-hello")).toBe("/api/hello");
    panelCacheDrops.length = 0;
    const r = await install.removeRegistryKon("kon-hello", who);
    await vi.waitFor(() => expect(panelCacheDrops).toContain("registry"));
    expect(r).toMatchObject({ id: "kon-hello", removed: true, tablesKept: ["hello_notes"] });
    expect((await app.request("/api/hello")).status).toBe(404);
    // Out of the route catalog too: the API's 404 handler would otherwise answer 405 "this path
    // exists" for it (found by trying the panel end to end).
    expect(routes.konMountPath("kon-hello")).toBeNull();
    expect(routes.suggestRoutes("GET", "/api/hello").allow).toEqual([]);
    expect(await tableExists("hello_notes")).toBe(true);
    expect(await store.registryKonRows()).toEqual([]);
    expect(audit).toContainEqual({ action: "kon_removed", success: true });
  });

  it("a kon removed while hot-mounted installs again with no restart, finding its tables", async () => {
    // It gave its mount back, so the restart message is for kons loaded at startup only.
    const p = await plan.makePlan({ kon: "kon-hello" }, "admin-1", { taken: () => [] });
    expect(p.installable).toBe(true);
    const r = await install.installPlan(p.id, p.accept, who);
    expect(r.applied).toEqual([]);
    expect((await app.request("/api/hello")).status).toBe(200);
    await install.removeRegistryKon("kon-hello", who);
  });
});

describe("an agent", () => {
  it("gets a proposal for an install, even with approvals switched off", async () => {
    const { konRegistryOperations } = await import("../../apps/api/src/routes/kon-registry");
    const op = konRegistryOperations.find((o) => o.id === "install-kon-plan")!;
    const vars: Record<string, unknown> = {
      agent: { agentId: "agent-1", agentName: "Bot", scopes: ["admin"] },
      user: { id: "agent-1", role: "agent" },
    };
    let answered: { body: unknown; status: number } | null = null;
    const c = {
      get: (k: string) => vars[k],
      env: {},
      req: { method: "POST", path: "/api/kon-registry/plans/x/install", header: () => undefined },
      json: (body: unknown, status = 200) => {
        answered = { body, status };
        return new Response(JSON.stringify(body), { status });
      },
    };
    await (op as unknown as { handle: (i: unknown, x: unknown) => Promise<unknown> }).handle(
      { params: { id: "x" }, body: { accept: {} } },
      { c }
    );
    expect(answered).toMatchObject({ status: 202, body: { code: "KITSUDEN_E_APPROVAL_REQUIRED" } });
    expect(proposals).toHaveLength(1);
    expect(proposals[0]).toMatchObject({ reason: "sensitive", operationId: "install-kon-plan" });
  });

  it("a person asking about a plan that does not exist gets 404, not 500", async () => {
    expect(await store.readPlan("not-a-uuid")).toBeNull();
    await expect(install.installPlan("not-a-uuid", {}, who)).rejects.toMatchObject({ status: 404 });
  });
});
