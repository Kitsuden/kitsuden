/**
 * Where the panel's kon installs are recorded (migration 0104)
 * ============================================================================
 *
 *   installed_kons (source `registry`)  one row per installed kon: its lockfile entry
 *   kon_packages                         the verified package bytes, by SHA-256
 *   kon_install_plans                    what an administrator reviewed, for a few minutes
 *   kon_registry_state                   the highest index serial seen, and the revocations found
 *
 * All of it is read and written without an RLS context (the tables are system-only), after the
 * operation's own admin check.
 */
import { and, eq, inArray, sql } from "drizzle-orm";

import { db } from "../../db";
import { installedKons, konInstallPlans, konPackages, konRegistryState } from "../../db/schema";

import type { InstallPlan } from "./plan-types";
import type { Blocking, LockInput, NormalizedManifest, PreparedKon } from "./registry-code";

/** Minutes a reviewed plan stays valid. */
export const PLAN_MINUTES = 15;

export interface RegistryKonRow {
  konId: string;
  version: string;
  registry: string | null;
  sha256: string | null;
  contentHash: string | null;
  keyId: string | null;
  requestedRange: string | null;
  manifest: unknown;
  /** `false` while the install is still running (or after it failed half way). */
  enabled: boolean;
  installedAt: Date;
}

/** Every kon installed from a registry, finished or not. */
export async function registryKonRows(): Promise<RegistryKonRow[]> {
  return db
    .select({
      konId: installedKons.konId,
      version: installedKons.version,
      registry: installedKons.registry,
      sha256: installedKons.sha256,
      contentHash: installedKons.contentHash,
      keyId: installedKons.keyId,
      requestedRange: installedKons.requestedRange,
      manifest: installedKons.manifest,
      enabled: installedKons.enabled,
      installedAt: installedKons.installedAt,
    })
    .from(installedKons)
    .where(eq(installedKons.source, "registry"));
}

/**
 * The CLI's lockfile, read from the database: what is installed from this registry (the
 * baseline of the permission diff and the pins), and the serial floor.
 */
export async function lockView(registry: string): Promise<Blocking> {
  const rows = (await registryKonRows()).filter((r) => r.registry === registry && r.sha256);
  const packages = rows.length
    ? await db
        .select({ sha256: konPackages.sha256, publicKey: konPackages.publicKey })
        .from(konPackages)
        .where(
          inArray(
            konPackages.sha256,
            rows.map((r) => r.sha256!)
          )
        )
    : [];
  const keys = new Map(packages.map((p) => [p.sha256, p.publicKey]));
  const [state] = await db
    .select()
    .from(konRegistryState)
    .where(eq(konRegistryState.registry, registry));
  const kons: Record<string, LockInput> = {};
  for (const r of rows) {
    const manifest = r.manifest as NormalizedManifest;
    kons[r.konId] = {
      version: r.version,
      registry,
      tarball: "",
      sha256: r.sha256!,
      contentHash: r.contentHash ?? "",
      keyId: r.keyId,
      signed: true,
      license: manifest?.license ?? null,
      ...(r.requestedRange ? { requested: r.requestedRange } : {}),
      dependencies: manifest?.dependencies ?? {},
      manifest,
      ...(keys.get(r.sha256!) ? { publicKey: keys.get(r.sha256!)! } : {}),
    };
  }
  return {
    lockfileVersion: 1,
    registries: state
      ? { [registry]: { url: state.url, keyId: state.keyId, serial: state.serial } }
      : {},
    kons,
  };
}

/** Raises the serial floor; never lowers it. */
export async function raiseSerial(
  registry: string,
  url: string,
  keyId: string | null,
  serial: number
): Promise<void> {
  await db
    .insert(konRegistryState)
    .values({ registry, url, keyId, serial, checkedAt: new Date() })
    .onConflictDoUpdate({
      target: konRegistryState.registry,
      set: {
        url,
        keyId,
        serial: sql`GREATEST(${konRegistryState.serial}, ${serial})`,
        checkedAt: new Date(),
      },
    });
}

/** Stores a verified package (content-addressed: storing it twice is a no-op). */
export async function savePackage(p: PreparedKon, publicKey: string): Promise<void> {
  if (!p.signature || !p.lockInput.keyId) {
    throw new Error(`${p.choice.id}@${p.choice.version}: unsigned packages are never stored`);
  }
  await db
    .insert(konPackages)
    .values({
      sha256: p.lockInput.sha256,
      konId: p.choice.id,
      version: p.choice.version,
      tgz: p.tgz,
      signature: p.signature,
      keyId: p.lockInput.keyId,
      publicKey,
      contentHash: p.lockInput.contentHash,
    })
    .onConflictDoNothing();
}

export interface StoredPackage {
  sha256: string;
  konId: string;
  version: string;
  tgz: Buffer;
  signature: string;
  keyId: string;
  publicKey: string;
  contentHash: string;
}

export async function storedPackage(sha256: string): Promise<StoredPackage | null> {
  const [row] = await db.select().from(konPackages).where(eq(konPackages.sha256, sha256));
  return (row as StoredPackage | undefined) ?? null;
}

export async function savePlan(plan: InstallPlan, who: string | null): Promise<void> {
  await db.insert(konInstallPlans).values({
    id: plan.id,
    createdBy: who,
    createdAt: new Date(plan.createdAt),
    expiresAt: new Date(plan.expiresAt),
    request: plan.request,
    plan,
  });
}

/** Plan ids are UUIDs: anything else names no plan (and must not reach the uuid column). */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function readPlan(
  id: string
): Promise<{ plan: InstallPlan; usedAt: Date | null; createdBy: string | null } | null> {
  if (!UUID.test(id)) return null;
  const [row] = await db.select().from(konInstallPlans).where(eq(konInstallPlans.id, id));
  if (!row) return null;
  return { plan: row.plan as InstallPlan, usedAt: row.usedAt, createdBy: row.createdBy };
}

/** Marks a plan used, if nobody did first. Returns whether this call took it. */
export async function takePlan(id: string): Promise<boolean> {
  if (!UUID.test(id)) return false;
  const taken = await db
    .update(konInstallPlans)
    .set({ usedAt: new Date() })
    .where(
      and(
        eq(konInstallPlans.id, id),
        sql`${konInstallPlans.usedAt} IS NULL`,
        sql`${konInstallPlans.expiresAt} > now()`
      )
    )
    .returning({ id: konInstallPlans.id });
  return taken.length === 1;
}

/**
 * Deletes plans that expired a month ago (an expired plan is what an approved proposal is made
 * again from, and a proposal may wait days: `planForApproval`) and the packages nothing refers to any more (no install record, no
 * plan that is still valid). Returns how many packages went.
 */
export async function sweep(): Promise<number> {
  await db
    .delete(konInstallPlans)
    .where(sql`${konInstallPlans.expiresAt} < now() - interval '31 days'`);
  const gone = await db.execute(sql`
    DELETE FROM kon_packages p
     WHERE p.created_at < now() - interval '1 hour'
       AND NOT EXISTS (SELECT 1 FROM installed_kons k WHERE k.sha256 = p.sha256)
       AND NOT EXISTS (
         SELECT 1 FROM kon_install_plans pl
          WHERE pl.expires_at > now()
            AND pl.plan::text LIKE '%' || p.sha256 || '%')
    RETURNING p.sha256`);
  const rows = Array.isArray(gone) ? gone : ((gone as { rows?: unknown[] }).rows ?? []);
  return rows.length;
}

export async function saveRevocations(registry: string, revoked: unknown[]): Promise<void> {
  await db
    .update(konRegistryState)
    .set({ revoked, checkedAt: new Date() })
    .where(eq(konRegistryState.registry, registry));
}

export async function revocations(registry: string): Promise<unknown[]> {
  const [state] = await db
    .select({ revoked: konRegistryState.revoked })
    .from(konRegistryState)
    .where(eq(konRegistryState.registry, registry));
  return (state?.revoked as unknown[] | undefined) ?? [];
}
