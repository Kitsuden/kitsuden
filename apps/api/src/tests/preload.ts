/**
 * Every API test starts with empty rate-limit counters, and one secrets key
 * ============================================================================
 *
 * The integration suite runs in ONE process against one test Valkey, and requests
 * made with `app.request()` have no socket: unless a test sets an IP, they all count
 * as the same client. The limiter's buckets are per minute, so whether the suite hit
 * a 429 depended on its speed: on Windows a file took long enough for the window to
 * pass, on the Linux CI 73 files ran in 32 s and 28 tests got 429s that had
 * nothing to do with them. The tests that expect a 429 make all their requests
 * inside one test, so clearing before each test keeps them meaningful.
 *
 * Loaded by apps/api/bunfig.toml. It imports nothing from the API (the unit tests
 * replace modules with `mock.module`), and only touches a Valkey when NODE_ENV is
 * `test`: never one that may hold anything else.
 */
import { fileURLToPath } from "node:url";

import { afterAll, beforeEach } from "bun:test";
import { createClient } from "redis";

// The core ships no grimoire (they live in the kons repository), so the tests that activate
// one read it from a fixture: a grimoire with no kons and one theme.
if (process.env.NODE_ENV === "test") {
  process.env.KITSUDEN_GRIMOIRES_DIR ??= fileURLToPath(
    new URL("./fixtures/grimoires", import.meta.url)
  );
}

// One secrets key for the whole run, set before anything seals. The key is cached the first time
// something is encrypted; when a file sealed before another file set the variable, the cache held
// the BETTER_AUTH_SECRET-derived key while the environment named another one, and the rotation
// test (kon-foundations) read with a key nothing had been sealed with. Which file sealed first
// depended on the order of the run, so it failed on the CI and passed on a developer machine.
if (process.env.NODE_ENV === "test") {
  process.env.KITSUDEN_SECRETS_KEY ??= "test-suite-secrets-key-0123456789abcdef-0123456789";
}

const url = process.env.VALKEY_URL || process.env.REDIS_URL;
let client: ReturnType<typeof createClient> | null = null;
let unavailable = false;

async function connected() {
  if (!url || process.env.NODE_ENV !== "test" || unavailable) return null;
  if (client) return client;
  try {
    const c = createClient({ url, socket: { connectTimeout: 2000, reconnectStrategy: false } });
    c.on("error", () => {});
    await c.connect();
    client = c;
    return c;
  } catch {
    unavailable = true; // no Valkey: the limiter counts in memory, per app
    return null;
  }
}

// 90 s, not bun's default 5: the first test of a file runs this while the app it just
// imported is still starting (kons, queue workers, realtime) on the same event loop, and
// on Windows the connection alone waited 15 to 45 s. The test then failed as "a beforeEach/
// afterEach hook timed out" with nothing wrong in it (openapi-docs-http, 2026-11-18).
beforeEach(async () => {
  const c = await connected();
  if (!c) return;
  const keys: string[] = [];
  for await (const batch of c.scanIterator({ MATCH: "ratelimit:*", COUNT: 500 }))
    keys.push(...(Array.isArray(batch) ? batch : [batch]));
  if (keys.length) await c.del(keys);
}, 90_000);

afterAll(async () => {
  await client?.quit().catch(() => {});
});
