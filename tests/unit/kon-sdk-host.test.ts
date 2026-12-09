/**
 * `@kitsuden/kon-sdk`: a kon gets the server's own engine, through the host slot
 * ============================================================================
 *
 * The SDK holds no implementation. The server registers its engine on
 * `globalThis[Symbol.for("kitsuden.kon-sdk.host")]` before importing any kon
 * (apps/api/src/lib/kon-engine-alias.ts), and `packages/kon-sdk/index.js` reads every
 * name from there. What is guarded:
 *
 *   · the order: the API registers the host before it seeds and loads the kons;
 *   · the identity: an error a kon throws is `instanceof` the server's `AppError`, and
 *     the kon's `queue`/`asSystem` are the server's (no second engine, PR #60);
 *   · the failure: with no host, importing the SDK says what is wrong;
 *   · the contract: `index.js` exports exactly the values `src/index.ts` declares,
 *     all of them exist in the engine, and the declarations name no repo path.
 */

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { beforeAll, describe, expect, it } from "vitest";

import * as engine from "../../packages/engine/index";
import { KON_SDK_HOST_KEY, konSdkHost } from "../../packages/engine/kon-sdk-host";

const ROOT = join(__dirname, "..", "..");
const SDK = join(ROOT, "packages", "kon-sdk");

/** Value (not type) names `src/index.ts` exports, with `a as b` read as `b`. */
function declaredValueNames(): string[] {
  const source = readFileSync(join(SDK, "src", "index.ts"), "utf8").replace(
    /\/\*[\s\S]*?\*\//g,
    ""
  );
  const names: string[] = [];
  for (const m of source.matchAll(/export\s+(type\s+)?\{([^}]*)\}\s*from/g)) {
    if (m[1]) continue;
    for (const part of m[2]!.split(",")) {
      const clean = part.trim();
      if (!clean || clean.startsWith("type ")) continue;
      names.push(
        clean
          .split(/\s+as\s+/)
          .pop()!
          .trim()
      );
    }
  }
  return names.sort();
}

/** Names `index.js` exports. */
function runtimeNames(): string[] {
  const source = readFileSync(join(SDK, "index.js"), "utf8");
  return [...source.matchAll(/^export const (\w+) = take\("(\w+)"\);$/gm)]
    .map((m) => {
      expect(m[1], `index.js: ${m[1]} must read take("${m[1]}")`).toBe(m[2]);
      return m[1]!;
    })
    .sort();
}

/** Imports the SDK in a clean Node process, with no host. */
function importWithoutHost(entry: "index.js" | "zod.js", after = "") {
  const url = pathToFileURL(join(SDK, entry)).href;
  return spawnSync(
    process.execPath,
    ["--input-type=module", "-e", `const m = await import(${JSON.stringify(url)});${after}`],
    { cwd: SDK, encoding: "utf8", timeout: 60_000 }
  );
}

describe("@kitsuden/kon-sdk: the host registers before any kon is imported", () => {
  it("the API registers the host before it seeds or loads a kon", () => {
    const source = readFileSync(join(ROOT, "apps", "api", "src", "index.ts"), "utf8");
    const at = (needle: string) => {
      const i = source.indexOf(needle);
      expect(i, `apps/api/src/index.ts must contain ${needle}`).toBeGreaterThan(-1);
      return i;
    };
    const registration = at("shareEngineWithKons();");
    for (const later of [
      "await seedModules()",
      "await loadModules(app)",
      'await import("./lib/grimoire-lifecycle")',
      "initializeKons(createKonContext()",
    ]) {
      expect(registration, `the host must be registered before ${later}`).toBeLessThan(at(later));
    }
  });

  it("shareEngineWithKons registers the engine as host, under Node too", async () => {
    const { shareEngineWithKons } = await import("../../apps/api/src/lib/kon-engine-alias");
    // Under Node (vitest) there are no Bun runtime plugins: the alias is off, the host is not.
    expect(shareEngineWithKons()).toBe(false);
    const host = konSdkHost();
    expect(host).toBeDefined();
    expect(host!.protocol).toBe(1);
    expect(host!.exports.AppError).toBe(engine.AppError);
    expect((globalThis as Record<symbol, unknown>)[KON_SDK_HOST_KEY]).toBe(host);
  });
});

describe("@kitsuden/kon-sdk: a kon gets the server's engine", () => {
  beforeAll(async () => {
    const { registerEngineAsKonSdkHost } = await import("../../apps/api/src/lib/kon-engine-alias");
    registerEngineAsKonSdkHost();
  });

  it("an error a kon throws is instanceof the server's AppError", async () => {
    const kon = await import("./fixtures/kon-on-sdk/index");
    let caught: unknown;
    try {
      kon.failAsKon();
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(engine.AppError);
    expect((caught as InstanceType<typeof engine.AppError>).status).toBe(404);
    // The server's error envelope recognizes it as its own (not a generic 500).
    expect(engine.toErrorEnvelope(caught, {}).status).toBe(404);
  });

  it("the kon's classes and functions are the server's, not a copy", async () => {
    const { fromSdk } = await import("./fixtures/kon-on-sdk/index");
    expect(fromSdk.AppError).toBe(engine.AppError);
    expect(fromSdk.PermanentError).toBe(engine.PermanentError);
    expect(fromSdk.asSystem).toBe(engine.asSystem);
    expect(fromSdk.queue).toBe(engine.queue);
    expect(fromSdk.defineKonSdk).toBe(engine.defineKonSdk);
    expect(fromSdk.defineOperation).toBe(engine.defineOperation);
    expect(fromSdk.z).toBe(engine.z);
  });

  it("every name of the SDK is the engine's value of the same name", async () => {
    const sdk = (await import("@kitsuden/kon-sdk")) as Record<string, unknown>;
    for (const name of runtimeNames()) {
      expect(name in engine, `the engine does not export ${name}`).toBe(true);
      expect(sdk[name], name).toBe((engine as Record<string, unknown>)[name]);
    }
  });
});

describe("@kitsuden/kon-sdk: without a host", () => {
  it("importing the SDK fails with a message that says what to do", () => {
    const r = importWithoutHost("index.js");
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("@kitsuden/kon-sdk: no Kitsuden host is registered");
    expect(r.stderr).toContain("registerKonSdkHost");
  });

  it("the zod entry needs no host: it falls back to the installed zod", () => {
    const r = importWithoutHost(
      "zod.js",
      'console.log(typeof m.z.object === "function" && m.z.string().parse("x") === "x" ? "ok" : "no");'
    );
    expect(r.stderr).toBe("");
    expect(r.stdout.trim()).toBe("ok");
  });

  it("a name an older server lacks becomes a function that explains itself", () => {
    const url = pathToFileURL(join(SDK, "index.js")).href;
    const r = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `globalThis[Symbol.for("kitsuden.kon-sdk.host")] = { protocol: 1, version: "0.0.1-old", exports: {} };
         const m = await import(${JSON.stringify(url)});
         try { m.repo(); } catch (e) { console.log(e.message); }`,
      ],
      { encoding: "utf8", timeout: 60_000 }
    );
    expect(r.stdout).toContain('(0.0.1-old) does not provide "repo"');
  });
});

describe("@kitsuden/kon-sdk: the contract", () => {
  it("index.js exports exactly the values src/index.ts declares", () => {
    expect(runtimeNames()).toEqual(declaredValueNames());
  });

  it("covers every engine value the kons use", () => {
    // Measured on Kitsuden/kitsuden-kons origin/main (2026-12-09): 48 values + 7 types
    // imported from "@kitsuden/engine" by kons/*, plus validateRequest/validated.
    const usedByKons = [
      "AppError", "ErrorCode", "Mailer", "PermanentError", "actsAsUserIn", "agentCan",
      "agentCanInKon", "asSystem", "attemptSql", "authorize", "background", "button", "can",
      "defineGate", "defineKonSdk", "defineOperation", "definePolicy", "defineSyncedState",
      "eqEnum", "heading", "isAgent", "isEffectiveAdmin", "isEffectiveStaff",
      "isInvalidInputSyntax", "isUuid", "layout", "link", "mail", "mailTable", "messageOf",
      "modelOperations", "modelTable", "neighbors", "operationsRouter", "panel", "paragraph",
      "parseOrThrow", "postgresInputError", "queue", "registerModelPolicies", "repo",
      "requireUser", "respondError", "searchUnknownFields", "sqlstateOf", "unlinkAll",
      "validateAgainstFields", "withSavepoint",
    ]; // prettier-ignore
    expect(usedByKons).toHaveLength(48);
    const names = new Set(runtimeNames());
    expect(usedByKons.filter((n) => !names.has(n))).toEqual([]);
    const source = readFileSync(join(SDK, "src", "index.ts"), "utf8");
    for (const type of [
      "AnyOperation",
      "AuthzUser",
      "QueueJob",
      "KonRouteContext",
      "Mailable",
      "SentMessage",
      "MailDriver",
    ]) {
      expect(source, `src/index.ts must export the type ${type}`).toMatch(
        new RegExp(`export type \\{[^}]*\\b${type}\\b`)
      );
    }
  });

  it("the declaration check rejects relative paths and apps/api, accepts the peers", async () => {
    const { declarationProblems } = (await import(
      pathToFileURL(join(SDK, "scripts", "build-types.mjs")).href
    )) as { declarationProblems: (text: string, file?: string) => string[] };
    expect(declarationProblems(`import { SQL } from 'drizzle-orm';\nimport type { Context } from "hono";\nimport { z } from "zod";`)).toEqual([]); // prettier-ignore
    expect(declarationProblems(`import { db } from "../../../apps/api/src/db";`).join()).toMatch(/relative path/); // prettier-ignore
    expect(declarationProblems(`export type X = import("@kitsuden/engine").Foo;`).join()).toMatch(/only drizzle-orm/); // prettier-ignore
    expect(declarationProblems(`/** see apps/api/src/db */\nexport {};`)).toEqual([]);

    // The published file, if it was built (the release builds it: prepack).
    const dts = join(SDK, "dist", "index.d.ts");
    if (existsSync(dts)) expect(declarationProblems(readFileSync(dts, "utf8"))).toEqual([]);
  });
});
