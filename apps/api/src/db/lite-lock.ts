/**
 * One process at a time on a lite database.
 *
 * PGlite is PostgreSQL inside the process: it has no server for a second process to connect to.
 * Two processes that open the same data folder each run their own PostgreSQL on the same files,
 * each with its own cache. What one writes the other does not see (an administrator created by
 * `kitsuden createadmin` while `kitsuden dev` runs could not sign in through it), and their
 * checkpoints overwrite each other's pages: that corrupts the folder.
 *
 * So the first process takes `<dataDir>.lock`, which holds its pid, and the next one is refused
 * with the reason until the first exits. A lock whose process is gone is stale and is taken over:
 * a crash or a kill does not leave the folder locked. The same pid may take it again
 * (`bun --watch` restarts in place).
 *
 * No step checks the lock's path and then acts on that path, which another process could have
 * changed in between:
 *   · taking it: the pid is written to a file of our own, then hard-linked to the lock's name.
 *     The link is atomic: of two processes, one gets the lock and the other EEXIST, and nobody
 *     reads a half-written lock. (Where the filesystem has no hard links, an O_EXCL create.)
 *   · taking over a stale lock, and releasing ours: the lock is first renamed to a private name
 *     (one process wins a rename), and what was moved is read there. If it turns out to belong to
 *     a live process, it is linked back.
 */
import { randomBytes } from "node:crypto";
import {
  closeSync,
  linkSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { resolve } from "node:path";

export class LiteDatabaseInUse extends Error {}

const NO_HARD_LINKS = new Set(["EPERM", "ENOTSUP", "ENOSYS", "EXDEV"]);

function code(e: unknown): string | undefined {
  return (e as NodeJS.ErrnoException).code;
}

function alive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // EPERM: it exists but belongs to someone else. Still alive.
    return code(e) === "EPERM";
  }
}

/** The pid in a lock file, read through one descriptor; NaN when it is gone or unreadable. */
function ownerOf(path: string): number {
  let fd: number;
  try {
    fd = openSync(path, "r");
  } catch {
    return NaN;
  }
  try {
    return Number(readFileSync(fd, "utf8").trim());
  } catch {
    return NaN;
  } finally {
    closeSync(fd);
  }
}

function forget(path: string): void {
  try {
    unlinkSync(path);
  } catch {
    // Already gone.
  }
}

/** A private name next to the lock, for one rename. */
function aside(file: string, what: string): string {
  return `${file}.${what}.${randomBytes(6).toString("hex")}`;
}

/**
 * Moves the lock aside and keeps it moved only if `keep(pid)` says so; otherwise links it back.
 * Returns the pid that was in it (NaN when there was no lock to move).
 */
function moveAside(file: string, keep: (owner: number) => boolean): number {
  const moved = aside(file, "moving");
  try {
    renameSync(file, moved);
  } catch (e) {
    if (code(e) === "ENOENT") return NaN;
    throw e;
  }
  const owner = ownerOf(moved);
  if (!keep(owner)) {
    try {
      linkSync(moved, file);
    } catch {
      // Another process took the lock meanwhile: it is that process's now.
    }
  }
  forget(moved);
  return owner;
}

/** Puts `mine` (a file holding our pid) at `file`; false when a lock is already there. */
function place(mine: string, file: string, pid: number): boolean {
  try {
    linkSync(mine, file);
    return true;
  } catch (e) {
    if (code(e) === "EEXIST") return false;
    if (!NO_HARD_LINKS.has(code(e) ?? "")) throw e;
  }
  try {
    writeFileSync(file, String(pid), { flag: "wx", mode: 0o600 });
    return true;
  } catch (e) {
    if (code(e) === "EEXIST") return false;
    throw e;
  }
}

function releaser(file: string, pid: number): () => void {
  let held = true;
  const release = () => {
    if (!held) return;
    held = false;
    // Removed only while it still holds our pid: a lock another process took is left alone.
    moveAside(file, (owner) => owner === pid);
  };
  process.once("exit", release);
  return release;
}

/** Takes the lock of `dataDir`, or throws LiteDatabaseInUse. Returns the function that frees it. */
export function lockLiteDatabase(dataDir: string, pid: number = process.pid): () => void {
  const file = `${resolve(dataDir)}.lock`;
  const mine = aside(file, String(pid));
  writeFileSync(mine, String(pid), { flag: "wx", mode: 0o600 });
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      if (place(mine, file, pid)) return releaser(file, pid);
      const owner = ownerOf(file);
      if (owner === pid) return releaser(file, pid);
      if (alive(owner)) {
        throw new LiteDatabaseInUse(
          `The lite database in ${dataDir} is open in another process (pid ${owner}). ` +
            `PGlite allows one process at a time: stop it (Ctrl+C on \`kitsuden dev\`), then run this again.`
        );
      }
      // Stale (its process is gone): move it aside, unless what is moved turns out to be a live
      // process's lock taken since we read it.
      moveAside(file, (moved) => !alive(moved) || moved === pid);
    }
  } finally {
    forget(mine);
  }
  throw new LiteDatabaseInUse(`Could not take the lock ${file}: another process keeps taking it.`);
}
