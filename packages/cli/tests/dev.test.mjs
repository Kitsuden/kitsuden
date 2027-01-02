/**
 * `kitsuden dev` — when it opens the admin panel in the browser, and how it waits for the server.
 *
 *   pnpm --filter @kitsuden/cli build && node --test tests/dev.test.mjs
 *
 * Nothing is spawned and no browser is opened: the decisions are pure functions
 * (`shouldOpenPanel`, `waitUntilLive`, `panelShipped`) so that they can be checked here.
 */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, describe, it } from "node:test";
import { pathToFileURL } from "node:url";

const { localAddress, panelShipped, shouldOpenPanel, waitUntilLive } = await import(
  pathToFileURL(resolve(import.meta.dirname, "..", "dist", "commands", "dev.js")).href
);

const dirs = [];
after(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

describe("shouldOpenPanel", () => {
  const yes = { panel: true, isTTY: true, env: {}, open: true };

  it("opens for a person at a terminal, when the package ships the panel", () => {
    assert.equal(shouldOpenPanel(yes), true);
    // commander leaves `open` undefined only if the flag is not registered: still a yes.
    assert.equal(shouldOpenPanel({ panel: true, isTTY: true, env: {} }), true);
  });

  it("never without a panel: there is nothing at / to open", () => {
    assert.equal(shouldOpenPanel({ ...yes, panel: false }), false);
  });

  it("never with --no-open", () => {
    assert.equal(shouldOpenPanel({ ...yes, open: false }), false);
  });

  it("never when stdout is not a terminal (a pipe, a log file, a process manager)", () => {
    assert.equal(shouldOpenPanel({ ...yes, isTTY: false }), false);
    assert.equal(shouldOpenPanel({ ...yes, isTTY: undefined }), false);
  });

  it("never in CI; an empty CI counts as unset", () => {
    assert.equal(shouldOpenPanel({ ...yes, env: { CI: "true" } }), false);
    assert.equal(shouldOpenPanel({ ...yes, env: { CI: "1" } }), false);
    assert.equal(shouldOpenPanel({ ...yes, env: { CI: "" } }), true);
  });
});

describe("localAddress", () => {
  it("is an address of this machine, whatever name the server binds to", () => {
    for (const host of ["", "localhost", " LOCALHOST ", "127.0.0.1", "0.0.0.0", "::", "[::]"])
      assert.equal(localAddress(host, "3000"), "http://localhost:3000", host);
    assert.equal(localAddress("::1", "4010"), "http://[::1]:4010");
  });

  it("is null for another host, or a port that is not one: nothing is requested or opened", () => {
    for (const host of ["192.168.1.20", "example.com", "localhost@example.com", "localhost/x"])
      assert.equal(localAddress(host, "3000"), null, host);
    for (const port of ["", "0", "65536", "3000@example.com", "3000/x", "-1", "3e3"])
      assert.equal(localAddress("localhost", port), null, port);
  });
});

describe("waitUntilLive", () => {
  /** A clock that only moves when the code under test sleeps. */
  function clock() {
    let t = 0;
    const sleeps = [];
    return {
      now: () => t,
      sleep: async (ms) => {
        sleeps.push(ms);
        t += ms;
      },
      sleeps,
    };
  }

  it("polls every 500 ms until /live answers, through refused connections and 503s", async () => {
    const c = clock();
    const asked = [];
    const answers = [new Error("ECONNREFUSED"), { ok: false }, { ok: true }];
    const live = await waitUntilLive("http://localhost:3000/live", {
      ...c,
      fetch: async (url) => {
        asked.push(url);
        const a = answers.shift();
        if (a instanceof Error) throw a;
        return a;
      },
    });
    assert.equal(live, true);
    assert.deepEqual(asked, Array(3).fill("http://localhost:3000/live"));
    assert.deepEqual(c.sleeps, [500, 500]);
  });

  it("gives up quietly after 120 s", async () => {
    const c = clock();
    let calls = 0;
    const live = await waitUntilLive("http://localhost:3000/live", {
      ...c,
      fetch: async () => {
        calls++;
        throw new Error("ECONNREFUSED");
      },
    });
    assert.equal(live, false);
    assert.equal(c.now(), 120_000);
    assert.equal(calls, 241);
  });

  it("stops as soon as the server process has exited", async () => {
    const c = clock();
    let calls = 0;
    const live = await waitUntilLive("http://localhost:3000/live", {
      ...c,
      stopped: () => calls >= 2,
      fetch: async () => {
        calls++;
        throw new Error("ECONNREFUSED");
      },
    });
    assert.equal(live, false);
    assert.equal(calls, 2);
  });

  it("does not ask at all when the server is already gone", async () => {
    let calls = 0;
    const live = await waitUntilLive("http://localhost:3000/live", {
      ...clock(),
      stopped: () => true,
      fetch: async () => {
        calls++;
        return { ok: true };
      },
    });
    assert.equal(live, false);
    assert.equal(calls, 0);
  });
});

describe("panelShipped", () => {
  it("is true only when the server package has dist/panel/index.html", () => {
    const pkg = mkdtempSync(join(tmpdir(), "kitsuden-dev-"));
    dirs.push(pkg);
    mkdirSync(join(pkg, "bin"), { recursive: true });
    const bin = join(pkg, "bin", "kitsuden-server.mjs");
    writeFileSync(bin, "");
    assert.equal(panelShipped(bin), false);
    mkdirSync(join(pkg, "dist", "panel"), { recursive: true });
    assert.equal(panelShipped(bin), false);
    writeFileSync(join(pkg, "dist", "panel", "index.html"), "<!doctype html>");
    assert.equal(panelShipped(bin), true);
  });
});
