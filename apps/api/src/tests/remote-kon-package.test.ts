/**
 * Nothing a remote kon's package ships runs in this process (apps/api/src/lib/remote-kon.ts)
 * ============================================================================
 *
 * With the real loader and a real Postgres. The package has a trap in every place the core runs
 * something of a kon's: its entry file, its Drizzle schema, its SQL migrations. Each entry trap
 * sets a global when it is imported. Two kons with the same traps: one is on at startup, the other is
 * switched on while the API runs, as the panel does. They are two loaders, and the second once
 * imported the package's `index.ts`.
 */
import { createHmac } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { sql } from "drizzle-orm";
import { Hono } from "hono";

import { db } from "../db";
import { activateKonHot, invalidateActiveKons } from "../lib/deferred-kons";
import { forgetInstalledKons } from "../lib/installed-kons";
import { invalidateKonActivation } from "../lib/kon-activation";
import { migrationsOf } from "../lib/kon-migrations";
import { konMigrationFiles } from "../lib/kon-registry/checks";
import { candidateMountRoutes, loadKons } from "../lib/module-loader";
import { buildMergedSchema } from "../lib/schema-merger";

import { isDatabaseAvailable } from "./setup";

const ID = "kon-remote-trap";
const AT_STARTUP = "kon-remote-early";
const SECRET = "r".repeat(40);
const before = {
  kons: process.env.KITSUDEN_KONS,
  secret: process.env.KITSUDEN_REMOTE_KON_SECRET_REMOTE_TRAP,
  early: process.env.KITSUDEN_REMOTE_KON_SECRET_REMOTE_EARLY,
  internal: process.env.KITSUDEN_WEBHOOK_ALLOW_INTERNAL,
};
const root = mkdtempSync(join(tmpdir(), "kitsuden-remote-"));
const dir = join(root, ID);
const ran = () => (globalThis as Record<string, unknown>).__remoteKonPackageRan;

let hasBase = false;
let app: Hono;
let service: Server;

/** A remote kon's folder with a trap in each place the core runs something of a kon's. */
function writePackage(id: string, port: number): void {
  const folder = join(root, id);
  mkdirSync(join(folder, "migrations"), { recursive: true });
  writeFileSync(
    join(folder, "kon.json"),
    JSON.stringify({
      id,
      name: "Remote trap",
      version: "1.0.0",
      type: "kon",
      kitsuden: { type: "kon", runtime: "remote" },
      remote: { url: `http://127.0.0.1:${port}` },
      operations: [
        {
          id: "ping",
          method: "GET",
          route: "/ping",
          summary: "Ping",
          description: "Asks the service whether it is there.",
          access: "public",
          output: {
            schema: {
              type: "object",
              properties: { pong: { type: "boolean" } },
              required: ["pong"],
            },
          },
        },
      ],
    })
  );
  const trap = (what: string) =>
    `globalThis.__remoteKonPackageRan = "${what}";\nexport default {};\n`;
  writeFileSync(join(folder, "index.ts"), trap("index.ts"));
  writeFileSync(join(folder, "schema.ts"), trap("schema.ts"));
  writeFileSync(
    join(folder, "migrations", "0001_trap.sql"),
    "CREATE TABLE remote_trap (id int);\n"
  );
}

beforeAll(async () => {
  hasBase = await isDatabaseAvailable();
  if (!hasBase) return;
  service = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      const signed = createHmac("sha256", SECRET)
        .update(`${req.headers["x-kitsuden-timestamp"]}.${raw}`)
        .digest("hex");
      const ok = req.headers["x-kitsuden-signature"] === `sha256=${signed}`;
      res.writeHead(ok ? 200 : 401, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: { pong: true } }));
    });
  });
  await new Promise<void>((done) => service.listen(0, "127.0.0.1", done));
  const port = (service.address() as AddressInfo).port;

  writePackage(ID, port);
  writePackage(AT_STARTUP, port);

  process.env.KITSUDEN_KONS = [
    before.kons,
    `remote-trap=${dir}`,
    `remote-early=${join(root, AT_STARTUP)}`,
  ]
    .filter(Boolean)
    .join(",");
  process.env.KITSUDEN_REMOTE_KON_SECRET_REMOTE_TRAP = SECRET;
  process.env.KITSUDEN_REMOTE_KON_SECRET_REMOTE_EARLY = SECRET;
  process.env.KITSUDEN_WEBHOOK_ALLOW_INTERNAL = "127.0.0.1";
  forgetInstalledKons();
  for (const [key, enabled] of [
    [ID, false],
    [AT_STARTUP, true],
  ] as const) {
    await db.execute(sql`INSERT INTO modules (key, name, enabled) VALUES (${key}, ${key}, ${enabled})
      ON CONFLICT (key) DO UPDATE SET enabled = ${enabled}`);
  }
  // Another test file of this process may have left the list of active kons cached.
  invalidateActiveKons();
  invalidateKonActivation();
  app = new Hono();
  await loadKons(app as never);
});

afterAll(async () => {
  if (hasBase) {
    await db.execute(sql`DELETE FROM modules WHERE key IN (${ID}, ${AT_STARTUP})`);
    await new Promise((done) => service.close(done));
  }
  for (const [name, value] of [
    ["KITSUDEN_KONS", before.kons],
    ["KITSUDEN_REMOTE_KON_SECRET_REMOTE_TRAP", before.secret],
    ["KITSUDEN_REMOTE_KON_SECRET_REMOTE_EARLY", before.early],
    ["KITSUDEN_WEBHOOK_ALLOW_INTERNAL", before.internal],
  ] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  forgetInstalledKons();
  rmSync(root, { recursive: true, force: true });
});

describe("a remote kon's package", () => {
  it("on at startup, answers from its service", async () => {
    if (!hasBase) return;
    const res = await app.request(`/api/custom/${AT_STARTUP}/ping`);
    expect(res.status).toBe(200);
    expect(ran()).toBeUndefined();
  });

  it("is switched on while the API runs, and answers from its service", async () => {
    if (!hasBase) return;
    await db.execute(sql`UPDATE modules SET enabled = true WHERE key = ${ID}`);
    invalidateKonActivation();
    expect(await activateKonHot(ID)).toEqual({ mounted: true });
    const res = await app.request(`/api/custom/${ID}/ping`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ pong: true });
    expect(ran()).toBeUndefined();
  });

  it("is not read for its mount path, nor merged for its schema", async () => {
    if (!hasBase) return;
    const routes = await candidateMountRoutes(dir, { id: ID }, false);
    expect(routes).toContain(`/api/custom/${ID}`);
    await buildMergedSchema(db as never);
    expect(ran()).toBeUndefined();
  });

  it("has no migrations to run, whatever SQL it ships", () => {
    if (!hasBase) return;
    expect(migrationsOf(ID, dir)).toEqual([]);
    expect(migrationsOf(ID)).toEqual([]);
    expect(konMigrationFiles(ID, dir)).toEqual([]);
  });
});
