/**
 * Lite mode lets one process at a time open a data folder (apps/api/src/db/lite-lock.ts): a second
 * PGlite on the same files neither sees the first one's writes nor keeps from overwriting them.
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { LiteDatabaseInUse, lockLiteDatabase } from "../../apps/api/src/db/lite-lock";

const tmp = mkdtempSync(join(tmpdir(), "lite-lock-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

/** What the lock leaves next to the data folder besides the lock itself: nothing. */
const leftovers = () => readdirSync(tmp).filter((f) => /\.lock\./.test(f));

describe("lockLiteDatabase", () => {
  it("takes the folder, refuses a second live process, and frees it", () => {
    const data = join(tmp, "a");
    const release = lockLiteDatabase(data);
    expect(readFileSync(`${data}.lock`, "utf8")).toBe(String(process.pid));

    // The parent of this test runner is alive and is not us.
    expect(() => lockLiteDatabase(data, process.ppid)).toThrow(LiteDatabaseInUse);
    expect(() => lockLiteDatabase(data, process.ppid)).toThrow(/one process at a time/);

    release();
    expect(existsSync(`${data}.lock`)).toBe(false);
    lockLiteDatabase(data, process.ppid)();
    expect(leftovers()).toEqual([]);
  });

  it("takes over a lock whose process is gone, or its own", () => {
    const data = join(tmp, "b");
    writeFileSync(`${data}.lock`, "2147483646");
    const release = lockLiteDatabase(data);
    expect(readFileSync(`${data}.lock`, "utf8")).toBe(String(process.pid));
    // `bun --watch` restarts in the same process: the same pid takes it again.
    lockLiteDatabase(data)();
    release();
    expect(leftovers()).toEqual([]);
  });

  it("does not remove a lock another process took after it", () => {
    const data = join(tmp, "c");
    const release = lockLiteDatabase(data);
    writeFileSync(`${data}.lock`, String(process.ppid));
    release();
    expect(readFileSync(`${data}.lock`, "utf8")).toBe(String(process.ppid));
    expect(leftovers()).toEqual([]);
  });

  it("takes over an empty or garbled lock (a crash while writing)", () => {
    const data = join(tmp, "d");
    writeFileSync(`${data}.lock`, "");
    lockLiteDatabase(data)();
    expect(existsSync(`${data}.lock`)).toBe(false);
    expect(leftovers()).toEqual([]);
  });
});
