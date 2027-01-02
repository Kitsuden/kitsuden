/**
 * Lite mode: a statement stuck behind PGlite's single connection is logged with the stack that started it,
 * instead of the API hanging in silence.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../apps/api/src/db", async (importOriginal) => importOriginal());

const { watchLiteConnection, LITE_STUCK_MS } = await import("../../apps/api/src/db");

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("watchLiteConnection", () => {
  it("logs a statement that waits too long, once, and never one that finishes", async () => {
    vi.useFakeTimers();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    let release!: () => void;
    const client = {
      query: vi.fn((_sql: string) => new Promise((r) => (release = () => r({ rows: [] })))),
      exec: vi.fn(async (_sql: string) => []),
      transaction: vi.fn(async () => undefined),
    };
    watchLiteConnection(client as never);

    await client.exec("SELECT 1");
    const stuck = client.query("SELECT * FROM koe_members");
    await vi.advanceTimersByTimeAsync(LITE_STUCK_MS - 1);
    expect(error).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2);
    expect(error).toHaveBeenCalledTimes(1);
    expect(String(error.mock.calls[0]![0])).toMatch(
      /only connection[\s\S]*SELECT \* FROM koe_members/
    );
    release();
    await stuck;
    await vi.advanceTimersByTimeAsync(LITE_STUCK_MS * 2);
    expect(error).toHaveBeenCalledTimes(1);
  });

  it("names the transaction that holds the connection, and a statement issued from inside it", async () => {
    vi.useFakeTimers();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    let release!: () => void;
    const client = {
      query: vi.fn((_sql: string) => new Promise((r) => (release = () => r({ rows: [] })))),
      exec: vi.fn(async (_sql: string) => []),
      transaction: vi.fn(async (body: () => Promise<unknown>) => body()),
    };
    watchLiteConnection(client as never);

    const done = client.transaction(async () => {
      await Promise.resolve();
      return client.query("SELECT inside");
    });
    await vi.advanceTimersByTimeAsync(1);
    // Another request, behind it: it waits too, but it is not the culprit.
    const innerRelease = release;
    const behind = client.query("SELECT behind");
    await vi.advanceTimersByTimeAsync(LITE_STUCK_MS + 1);

    const logged = error.mock.calls.map((c) => String(c[0]));
    expect(logged).toHaveLength(2);
    const inside = logged.find((m) => m.includes("SELECT inside"))!;
    const other = logged.find((m) => m.includes("SELECT behind"))!;
    expect(inside).toMatch(/issued from inside a transaction/);
    expect(inside).toMatch(/held for \d+s by a transaction started here/);
    expect(other).not.toMatch(/issued from inside a transaction/);
    expect(other).toMatch(/held for \d+s by a transaction started here/);
    innerRelease();
    release();
    await Promise.all([done, behind]);
  });
});
