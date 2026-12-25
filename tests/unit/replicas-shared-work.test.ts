/**
 * Work several replicas share: the migration lock (lib/migration-lock.ts), one OAuth refresh pass
 * per window (lib/connections), one setup token for all (KITSUDEN_SETUP_TOKEN).
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { connectionsRefreshPass } from "../../apps/api/src/lib/connections";
import {
  ensureSetupToken,
  forgetSetupToken,
  setupTokenMatches,
  sharedSetupToken,
} from "../../apps/api/src/lib/first-run";
import {
  lockConnectionUrl,
  MIGRATION_LOCK_KEY,
  withMigrationLock,
  type LockClient,
} from "../../apps/api/src/lib/migration-lock";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  forgetSetupToken();
});

describe("the migration lock", () => {
  it("takes the lock on its own connection, runs, unlocks and closes", async () => {
    const calls: string[] = [];
    const client: LockClient = {
      query: async (text, values) => void calls.push(`${text} ${JSON.stringify(values)}`),
      end: async () => void calls.push("end"),
    };
    const result = await withMigrationLock(
      async () => {
        calls.push("migrate");
        return 7;
      },
      { url: "postgres://db/x", connect: async () => client }
    );
    expect(result).toBe(7);
    expect(calls).toEqual([
      `SELECT pg_advisory_lock($1::bigint) ["${MIGRATION_LOCK_KEY}"]`,
      "migrate",
      `SELECT pg_advisory_unlock($1::bigint) ["${MIGRATION_LOCK_KEY}"]`,
      "end",
    ]);
  });

  it("unlocks when the migration fails", async () => {
    const calls: string[] = [];
    const client: LockClient = {
      query: async (text) => void calls.push(text.split("(")[0]!),
      end: async () => void calls.push("end"),
    };
    await expect(
      withMigrationLock(
        async () => {
          throw new Error("bad file");
        },
        { url: "postgres://db/x", connect: async () => client }
      )
    ).rejects.toThrow("bad file");
    expect(calls).toEqual(["SELECT pg_advisory_lock", "SELECT pg_advisory_unlock", "end"]);
  });

  it("runs without a lock when there is no Postgres, or the lock connection fails", async () => {
    expect(await withMigrationLock(async () => "ran", { url: null })).toBe("ran");
    const warn = vi.fn();
    const ran = await withMigrationLock(async () => "ran", {
      url: "postgres://db/x",
      connect: async () => {
        throw new Error("refused");
      },
      warn,
    });
    expect(ran).toBe("ran");
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("running without it"));
  });

  it("prefers DATABASE_LOCK_URL, then DATABASE_LISTEN_URL, then DATABASE_URL", () => {
    expect(lockConnectionUrl({ DATABASE_URL: "postgres://pool/x" })).toBe("postgres://pool/x");
    expect(
      lockConnectionUrl({
        DATABASE_URL: "postgres://pool/x",
        DATABASE_LISTEN_URL: "postgres://direct/x",
      })
    ).toBe("postgres://direct/x");
    expect(
      lockConnectionUrl({
        DATABASE_LISTEN_URL: "postgres://direct/x",
        DATABASE_LOCK_URL: "postgresql://lock/x",
      })
    ).toBe("postgresql://lock/x");
    expect(lockConnectionUrl({ DATABASE_URL: "pglite://./data" })).toBeNull();
    expect(lockConnectionUrl({})).toBeNull();
  });
});

describe("the OAuth connections refresh", () => {
  it("runs on the replica that claims the five-minute window, and only there", async () => {
    const claimed = new Set<string>();
    const claim = async (key: string, at: Date) => {
      const id = `${key}@${at.toISOString()}`;
      if (claimed.has(id)) return false;
      claimed.add(id);
      return true;
    };
    const pass = vi.fn(async () => {});
    const at = new Date("2026-12-24T10:02:30Z");
    expect(await connectionsRefreshPass(at, claim, pass)).toBe(true);
    // Another replica, a minute later, same window.
    expect(await connectionsRefreshPass(new Date("2026-12-24T10:03:30Z"), claim, pass)).toBe(false);
    expect(pass).toHaveBeenCalledTimes(1);
    expect([...claimed]).toEqual(["connections-refresh@2026-12-24T10:00:00.000Z"]);
    // The next window runs again.
    expect(await connectionsRefreshPass(new Date("2026-12-24T10:05:00Z"), claim, pass)).toBe(true);
  });
});

describe("KITSUDEN_SETUP_TOKEN", () => {
  const token = "a-shared-setup-token-of-forty-characters";

  it("every replica accepts the token the operator set, and it is not printed", () => {
    vi.stubEnv("KITSUDEN_SETUP_TOKEN", token);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(ensureSetupToken()).toBeNull();
    expect(setupTokenMatches(token)).toBe(true);
    expect(setupTokenMatches("another")).toBe(false);
    expect(warn.mock.calls.flat().join(" ")).not.toContain(token);
  });

  it("a short one is ignored and a token is generated as before", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(sharedSetupToken({ KITSUDEN_SETUP_TOKEN: "short" })).toBeNull();
    vi.stubEnv("KITSUDEN_SETUP_TOKEN", "short");
    const generated = ensureSetupToken();
    expect(generated).toMatch(/^[A-Za-z0-9_-]{40,}$/);
    expect(setupTokenMatches(generated)).toBe(true);
  });
});
