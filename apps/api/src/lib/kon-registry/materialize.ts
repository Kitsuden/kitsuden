/**
 * Unpacking the panel's kons on this replica, verified again from the database's bytes
 * ============================================================================
 *
 * Every replica does this on its own: at startup (before the loader lists installed kons) and when
 * it hears of a new install. Before writing a file it checks, from what the database holds, the
 * package's SHA-256, the publisher's signature with the stored public key (and its signed comment
 * naming this kon, version, hash and content), and the content hash after parsing the archive
 * under the registry's hostile-archive rules. A folder already on disk is reused only if its files
 * hash to the signed content; anything else is replaced.
 *
 * What this protects against: a tampered or stale disk cache, a volume shared with something else,
 * corrupt bytes. What it does not: someone who can write to the database can replace both the
 * package and the key it is checked with (they already own the data the API serves).
 */
import { randomBytes } from "node:crypto";
import {
  closeSync,
  constants as fsConstants,
  existsSync,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
} from "node:fs";
import { join, relative, sep } from "node:path";

import { setRegistryKons } from "../installed-kons";

import { konDir, konsDir } from "./places";
import {
  editorKey,
  extract,
  filesFingerprint,
  keyIdOf,
  readPackage,
  readPublicKey,
  sha256,
  verifyPackage,
  type Index,
  type PackageFile,
} from "./registry-code";
import { registryKonRows, storedPackage, type StoredPackage } from "./store";

/** Checks a stored package and returns its files; throws with the reason. */
export function verifyStored(pkg: StoredPackage, manifest: unknown): PackageFile[] {
  const tgz = Buffer.isBuffer(pkg.tgz) ? pkg.tgz : Buffer.from(pkg.tgz);
  if (sha256(tgz) !== pkg.sha256) {
    throw new Error(`${pkg.konId}@${pkg.version}: the stored package's SHA-256 changed`);
  }
  const key = readPublicKey(pkg.publicKey);
  if (keyIdOf(key.keyId) !== pkg.keyId) {
    throw new Error(`${pkg.konId}@${pkg.version}: the stored public key is not ${pkg.keyId}`);
  }
  // The same check the client makes against the signed index, against what was recorded from it.
  const index = {
    kons: {
      [pkg.konId]: {
        owners: [pkg.keyId],
        versions: {
          [pkg.version]: {
            sha256: pkg.sha256,
            size: tgz.length,
            contentHash: pkg.contentHash,
            keyId: pkg.keyId,
            signature: "",
            tarball: "",
            manifest,
            publishedAt: "",
          },
        },
      },
    },
    publishers: { [pkg.keyId]: { name: "", publicKey: pkg.publicKey } },
    revokedKeys: [],
    advisories: [],
  } as unknown as Index;
  verifyPackage(index, pkg.konId, pkg.version, tgz, pkg.signature);
  editorKey(index, pkg.konId, index.kons[pkg.konId]!.versions[pkg.version]!);
  const files = readPackage(tgz);
  if (filesFingerprint(files) !== pkg.contentHash) {
    throw new Error(
      `${pkg.konId}@${pkg.version}: the package's files do not hash to the signed content`
    );
  }
  return files;
}

/**
 * Reads a file only if, once opened, it is still a regular file: it is opened without following a
 * link (where the system supports it) and checked through the same descriptor that is read, so it
 * cannot be swapped between the check and the read. `null` when it is not a regular file.
 */
function readRegularFile(path: string): Buffer | null {
  let fd: number;
  try {
    fd = openSync(path, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0));
  } catch {
    return null;
  }
  try {
    return fstatSync(fd).isFile() ? readFileSync(fd) : null;
  } finally {
    closeSync(fd);
  }
}

/** The content hash of a folder on disk, as the registry computes it; `null` if it has a link. */
export function folderFingerprint(dir: string): string | null {
  const files: PackageFile[] = [];
  const walk = (d: string): boolean => {
    for (const entry of readdirSync(d)) {
      const full = join(d, entry);
      const st = lstatSync(full);
      if (st.isSymbolicLink()) return false;
      if (st.isDirectory()) {
        if (!walk(full)) return false;
      } else if (st.isFile()) {
        const data = readRegularFile(full);
        if (!data) return false;
        files.push({ path: relative(dir, full).split(sep).join("/"), data });
      } else return false;
    }
    return true;
  };
  if (!walk(dir)) return null;
  return filesFingerprint(files);
}

/**
 * Puts the verified kon in its folder and returns the folder. Writes into a new folder next to it
 * and renames, so a half-written kon is never seen at the final path.
 */
export function materialize(pkg: StoredPackage, manifest: unknown): string {
  const dir = konDir(pkg.konId);
  if (existsSync(dir) && folderFingerprint(dir) === pkg.contentHash) return dir;
  const files = verifyStored(pkg, manifest);
  const tmp = join(konsDir(), `.${pkg.konId}.${randomBytes(6).toString("hex")}`);
  try {
    extract(files, tmp);
    rmSync(dir, { recursive: true, force: true });
    renameSync(tmp, dir);
  } catch (err) {
    rmSync(tmp, { recursive: true, force: true });
    throw err;
  }
  return dir;
}

/** Kons installed from the registry this replica could not unpack, and why. */
const broken = new Map<string, string>();

export function brokenRegistryKon(id: string): string | null {
  return broken.get(id) ?? null;
}

/**
 * Unpacks every finished registry install and hands the list to `listInstalledKons()`.
 * A kon that fails verification is left out (and its reason kept): it is not loaded.
 */
export async function materializeRegistryKons(): Promise<{
  ok: { id: string; path: string }[];
  failed: { id: string; reason: string }[];
}> {
  const ok: { id: string; path: string }[] = [];
  const failed: { id: string; reason: string }[] = [];
  let rows: Awaited<ReturnType<typeof registryKonRows>>;
  try {
    rows = await registryKonRows();
  } catch {
    // A database without migration 0104: nothing was installed this way.
    return { ok, failed };
  }
  broken.clear();
  for (const row of rows) {
    if (!row.enabled || !row.sha256) continue;
    try {
      const pkg = await storedPackage(row.sha256);
      if (!pkg) throw new Error(`${row.konId}: its package is missing from kon_packages`);
      ok.push({ id: row.konId, path: materialize(pkg, row.manifest) });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      broken.set(row.konId, reason);
      failed.push({ id: row.konId, reason });
      console.error(`  ✗ ${row.konId} (installed from the registry) is not loaded: ${reason}`);
    }
  }
  setRegistryKons(ok);
  return { ok, failed };
}
