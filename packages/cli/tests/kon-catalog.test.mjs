/**
 * `kitsuden kon search` over the kon catalog, and the warning of `kitsuden make kon` — with
 * the compiled CLI, on a fake kons repository (catalog.json + catalog/<id>.json) in a
 * temporary folder. No network: every run names its catalog or finds it on disk.
 *
 *   pnpm --filter @kitsuden/cli build && node --test tests/kon-catalog.test.mjs
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, describe, it } from "node:test";

const CLI = resolve(import.meta.dirname, "..", "dist", "index.js");

let base, kons, elsewhere;

function write(route, content) {
  mkdirSync(join(route, ".."), { recursive: true });
  writeFileSync(route, typeof content === "string" ? content : JSON.stringify(content, null, 2));
}

function cli(args, { cwd = elsewhere, env = {} } = {}) {
  return spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      FORCE_COLOR: "0",
      NO_COLOR: "1",
      KITSUDEN_KON_CATALOG: "",
      KITSUDEN_KON_REGISTRY: "",
      ...env,
    },
  });
}

before(() => {
  assert.ok(existsSync(CLI), "build the CLI first: pnpm --filter @kitsuden/cli build");
  base = mkdtempSync(join(tmpdir(), "kitsuden-kon-catalog-"));
  kons = join(base, "my-kons");
  elsewhere = join(base, "elsewhere");
  mkdirSync(elsewhere, { recursive: true });
  mkdirSync(join(kons, "kons"), { recursive: true });
  write(join(kons, "catalog.json"), {
    spec: 1,
    kons: [
      {
        id: "kon-booking",
        name: "Booking",
        description: "Reservations of rooms, tables and services with availability",
        maturity: "beta",
        version: "1.4.0",
        keywords: ["reservations", "appointments"],
        details: "catalog/kon-booking.json",
      },
      {
        id: "kon-conta",
        name: "Conta",
        description: "Accounting: ledger, invoices and taxes",
        maturity: "experimental",
        version: "0.3.0",
        details: "catalog/kon-conta.json",
      },
      {
        id: "kon-crm",
        name: "CRM",
        description: "Contacts, companies and deals; a booking link per contact",
        maturity: "beta",
        version: "1.3.1",
        details: "../../outside.json",
      },
    ],
  });
  write(join(kons, "catalog", "kon-booking.json"), {
    id: "kon-booking",
    operations: [
      {
        id: "list-slots",
        method: "GET",
        path: "/booking/slots",
        summary: "Free slots in a calendar",
      },
      { id: "create-booking", method: "POST", path: "/booking", summary: "Book a slot" },
    ],
  });
  write(join(kons, "catalog", "kon-conta.json"), {
    id: "kon-conta",
    operations: [
      { id: "issue-invoice", method: "POST", path: "/conta/invoices", summary: "Issue an invoice" },
    ],
  });
});

after(() => {
  if (base) rmSync(base, { recursive: true, force: true });
});

describe("kitsuden kon search (kon catalog)", () => {
  it("inside a kons repository, finds its catalog and ranks by the words matched", () => {
    const r = cli(["kon", "search", "booking", "calendar", "--json"], { cwd: join(kons, "kons") });
    assert.equal(r.status, 0, r.stderr + r.stdout);
    const out = JSON.parse(r.stdout);
    assert.deepEqual(out.words, ["booking", "calendar"]);
    assert.equal(out.kons[0].id, "kon-booking");
    assert.equal(out.kons[0].matchedWords, 2);
    assert.ok(out.kons[0].matchingOperations.some((o) => o.id === "list-slots"));
    // The CRM only says "booking" in its description: after the booking kon.
    assert.equal(out.kons[1].id, "kon-crm");
  });

  it("--catalog takes a folder, and an operation's summary is enough to match", () => {
    const r = cli(["kon", "search", "invoice", "--catalog", kons]);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.match(r.stdout, /kon-conta/);
    assert.match(r.stdout, /POST \/conta\/invoices/);
    assert.doesNotMatch(r.stdout, /kon-booking/);
  });

  it("a details path outside the catalog's folder is not read", () => {
    write(join(base, "outside.json"), {
      operations: [{ id: "leak", summary: "secretword" }],
    });
    const r = cli(["kon", "search", "secretword", "--catalog", kons, "--json"]);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.deepEqual(JSON.parse(r.stdout).kons, []);
  });

  it("nothing matches: says to build a new kon", () => {
    const r = cli(["kon", "search", "spaceship", "--catalog", kons]);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.match(r.stdout, /No kon matches/);
  });

  it("KITSUDEN_KON_CATALOG=off with no registry is an error that says what to pass", () => {
    const r = cli(["kon", "search", "booking"], { env: { KITSUDEN_KON_CATALOG: "off" } });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /--catalog/);
  });
});

describe("kitsuden make kon warns about kons in the catalog", () => {
  it("a kon with the same name: warns, and still writes the new one", () => {
    const dir = join(base, "new-booking");
    const r = cli(["make", "kon", "booking", "--standalone", dir], {
      env: { KITSUDEN_KON_CATALOG: join(kons, "catalog.json") },
    });
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.match(r.stderr, /kon-booking already exists in the kon catalog/);
    assert.match(r.stderr, /kitsuden kon add booking/);
    assert.ok(existsSync(join(dir, "kons", "kon-booking", "kon.json")));
  });

  it("a name a kon has among its keywords: lists it as close", () => {
    const dir = join(base, "new-appointments");
    const r = cli(["make", "kon", "appointments", "--standalone", dir], {
      env: { KITSUDEN_KON_CATALOG: kons },
    });
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.match(r.stderr, /look close/);
    assert.match(r.stderr, /kon-booking/);
    assert.doesNotMatch(r.stderr, /kon-crm/);
  });

  it("an unreachable catalog is skipped in silence", () => {
    const dir = join(base, "new-notes");
    const r = cli(["make", "kon", "notes", "--standalone", dir], {
      env: { KITSUDEN_KON_CATALOG: join(base, "missing", "catalog.json") },
    });
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.doesNotMatch(r.stderr, /catalog/);
  });
});
