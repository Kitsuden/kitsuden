/**
 * One process at a time on a lite database.
 *
 * PGlite is PostgreSQL inside the process: it has no server for a second process to connect to.
 * Two processes that open the same data folder each run their own PostgreSQL on the same files,
 * each with its own cache. What one writes the other does not see (an administrator created by
 * `kitsuden createadmin` while `kitsuden dev` runs could not sign in through it), and their
 * checkpoints overwrite each other's pages: that corrupts the folder.
 *
 * So the first process takes `<dataDir>.lock` (created with O_EXCL, holding its pid) and the next
 * one is refused with the reason, until the first exits. A lock whose process is gone is stale and
 * is taken over: a crash or a kill does not leave the folder locked. The same pid may take it
 * again (`bun --watch` restarts in place).
 */
import { closeSync, openSync, readFileSync, unlinkSync, writeSync } from "node:fs";
import { resolve } from "node:path";

export class LiteDatabaseInUse extends Error {}

function alive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // EPERM: it exists but belongs to someone else. Still alive.
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Takes the lock of `dataDir`, or throws LiteDatabaseInUse. Returns the function that frees it. */
export function lockLiteDatabase(dataDir: string, pid: number = process.pid): () => void {
  const file = `${resolve(dataDir)}.lock`;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(file, "wx");
      writeSync(fd, String(pid));
      closeSync(fd);
      let held = true;
      const release = () => {
        if (!held) return;
        held = false;
        try {
          if (readFileSync(file, "utf8").trim() === String(pid)) unlinkSync(file);
        } catch {
          // Already gone.
        }
      };
      process.once("exit", release);
      return release;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      let owner = NaN;
      try {
        owner = Number(readFileSync(file, "utf8").trim());
      } catch {
        // Removed between open and read: try again.
      }
      if (owner !== pid && alive(owner)) {
        throw new LiteDatabaseInUse(
          `The lite database in ${dataDir} is open in another process (pid ${owner}). ` +
            `PGlite allows one process at a time: stop it (Ctrl+C on \`kitsuden dev\`), then run this again.`
        );
      }
      // Stale (its process is gone) or ours: take it over.
      try {
        unlinkSync(file);
      } catch {
        // Someone else removed it first.
      }
    }
  }
  throw new LiteDatabaseInUse(`Could not take the lock ${file}: another process keeps taking it.`);
}
