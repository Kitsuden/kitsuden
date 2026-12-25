/**
 * Where a replica keeps the kons installed from the panel (its cache; the database holds the truth)
 * ============================================================================
 *
 *   apps/api/.kitsuden/kons/<id>/            the unpacked, verified kon the API imports
 *   apps/api/.kitsuden/registry-staging/     the plan step's extraction folders (removed after)
 *   apps/api/.kitsuden/kons-cache/           the client's package cache
 *
 * Why there: `apps/api/.kitsuden` is writable in the image, and module resolution walks up from
 * `.kitsuden/kons/<id>` through `apps/api/node_modules` and the root `node_modules`, so a kon finds
 * the packages the image already has.
 *
 * Why the folder is named by the kon's id and not its version: the migration history records a
 * kon's files as `<id>/<file>` from that folder's name, the same as a kon under `packages/kons/<id>`.
 * A versioned name would make a restart see them as never applied.
 *
 * `KITSUDEN_KON_REGISTRY_DIR` moves the whole tree (tests; a deployment that mounts a volume there).
 */
import { join, resolve } from "node:path";

import { konIdOf, serverRoot } from "../installed-kons";

export function registryWorkDir(): string {
  const set = process.env.KITSUDEN_KON_REGISTRY_DIR;
  return set ? resolve(set) : join(serverRoot(), "apps", "api", ".kitsuden");
}

export function konsDir(): string {
  return join(registryWorkDir(), "kons");
}

export function konDir(id: string): string {
  const konId = konIdOf(id);
  if (!/^kon-[a-z0-9]+(-[a-z0-9]+)*$/.test(konId)) throw new Error(`not a kon id: ${id}`);
  return join(konsDir(), konId);
}

export function stagingRoot(): string {
  return join(registryWorkDir(), "registry-staging");
}

export function packageCacheDir(): string {
  return join(registryWorkDir(), "kons-cache", "registry");
}
