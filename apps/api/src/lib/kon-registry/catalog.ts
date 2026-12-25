/**
 * The catalog the panel browses, and the revocation check
 * ============================================================================
 *
 * Both load the registry's signed index with the CLI's own code (signature, serial floor, expiry)
 * and only read. The revocation check ALERTS: an installed version that the registry later revokes
 * keeps running until an administrator removes or updates it (the owner's decision, 2026-12-24).
 */
import { logger } from "../logger";

import { asChosen } from "./config";
import { PlanError, requireRegistry } from "./plan";
import { isRevoked, loadIndex, versionsOf, warningsOf, type VerifiedIndex } from "./registry-code";
import { lockView, raiseSerial, registryKonRows, saveRevocations, sweep } from "./store";

async function verifiedIndex(): Promise<VerifiedIndex> {
  const reg = requireRegistry();
  const lock = await lockView(reg.name);
  const seen = lock.registries[reg.name]?.serial;
  let v: VerifiedIndex;
  try {
    v = await loadIndex(asChosen(reg).url, {
      key: reg.key,
      ...(typeof seen === "number" ? { seenSerial: seen } : {}),
    });
  } catch (err) {
    throw new PlanError(
      (err as Error).message,
      502,
      "KITSUDEN_E_BAD_GATEWAY",
      "The registry's index did not verify. Nothing was changed.",
      "verification_failed"
    );
  }
  await raiseSerial(reg.name, v.url.href, v.keyId, v.index.serial);
  return v;
}

export interface CatalogKon {
  id: string;
  description: string | null;
  license: string | null;
  repository: string | null;
  latest: string | null;
  publisher: string | null;
  installed: string | null;
  advisories: number;
}

/** The registry's kons, newest version first, filtered by `q` (id or description). */
export async function catalog(q?: string): Promise<{
  registry: string;
  serial: number;
  generatedAt: string;
  kons: CatalogKon[];
}> {
  const v = await verifiedIndex();
  const rows = await registryKonRows();
  const needle = (q ?? "").trim().toLowerCase();
  const kons: CatalogKon[] = [];
  for (const [id, kon] of Object.entries(v.index.kons)) {
    if (needle && !id.includes(needle) && !(kon.description ?? "").toLowerCase().includes(needle))
      continue;
    const latest =
      versionsOf(v.index, id).find((x) => !kon.versions[x]?.yanked && !isRevoked(v.index, id, x)) ??
      null;
    const keyId = latest ? kon.versions[latest]?.keyId : undefined;
    kons.push({
      id,
      description:
        kon.description ?? (latest ? kon.versions[latest]?.manifest.description : null) ?? null,
      license: kon.license ?? (latest ? kon.versions[latest]?.manifest.license : null) ?? null,
      repository: kon.repository ?? null,
      latest,
      publisher: keyId ? (v.index.publishers[keyId]?.name ?? null) : null,
      installed: rows.find((r) => r.konId === id && r.enabled)?.version ?? null,
      advisories: v.index.advisories.filter((a) => a.kon === id).length,
    });
  }
  kons.sort((a, b) => a.id.localeCompare(b.id));
  return {
    registry: v.index.registry,
    serial: v.index.serial,
    generatedAt: v.index.generatedAt,
    kons,
  };
}

/** One kon: every version with its marks, the advisories, and the latest manifest. */
export async function konDetail(id: string) {
  const v = await verifiedIndex();
  const kon = v.index.kons[id] ?? v.index.kons[`kon-${id.replace(/^kon-/, "")}`];
  if (!kon) throw new PlanError(`${id} is not in the registry.`, 404, "KITSUDEN_E_NOT_FOUND");
  const konId = v.index.kons[id] ? id : `kon-${id.replace(/^kon-/, "")}`;
  const versions = versionsOf(v.index, konId).map((version) => {
    const p = kon.versions[version]!;
    return {
      version,
      publishedAt: p.publishedAt,
      size: p.size,
      sha256: p.sha256,
      keyId: p.keyId,
      publisher: v.index.publishers[p.keyId]?.name ?? null,
      yanked: Boolean(p.yanked),
      yankReason: p.yankReason ?? null,
      revoked: Boolean(isRevoked(v.index, konId, version)),
      advisories: warningsOf(v.index, konId, version).map((a) => a.id),
    };
  });
  const latest = versions.find((x) => !x.yanked && !x.revoked) ?? null;
  return {
    id: konId,
    description: kon.description ?? null,
    license: kon.license ?? null,
    repository: kon.repository ?? null,
    versions,
    advisories: v.index.advisories.filter((a) => a.kon === konId),
    latest: latest ? kon.versions[latest.version]!.manifest : null,
    installed: (await registryKonRows()).find((r) => r.konId === konId)?.version ?? null,
  };
}

export interface RevokedKon {
  id: string;
  version: string;
  reason: string;
}

/** Installed kons whose version, or whose publisher key, the registry has since revoked. */
export async function checkRevocations(): Promise<RevokedKon[]> {
  const reg = requireRegistry();
  const v = await verifiedIndex();
  const revoked: RevokedKon[] = [];
  for (const r of (await registryKonRows()).filter((x) => x.registry === reg.name)) {
    const advisory = isRevoked(v.index, r.konId, r.version);
    if (advisory)
      revoked.push({
        id: r.konId,
        version: r.version,
        reason: `${advisory.id}: ${advisory.summary}`,
      });
    else if (r.keyId && v.index.revokedKeys?.includes(r.keyId)) {
      revoked.push({
        id: r.konId,
        version: r.version,
        reason: `its publisher key ${r.keyId} was revoked`,
      });
    }
  }
  await saveRevocations(reg.name, revoked);
  if (revoked.length) {
    logger.warn(
      { revoked },
      "[kon-registry] installed kons were revoked by the registry; they keep running until an administrator removes them"
    );
  }
  return revoked;
}

let daily: ReturnType<typeof setInterval> | null = null;

/** Checks once a day (and once shortly after start), when a registry is configured; sweeps too. */
export function startRevocationChecks(): void {
  if (daily) return;
  const run = () => {
    void checkRevocations().catch((err) => {
      if (!(err instanceof PlanError && err.reason === "registry_off")) {
        logger.warn({ err: (err as Error).message }, "[kon-registry] revocation check failed");
      }
    });
    // Old plans, and packages no install or valid plan refers to.
    void sweep().catch(() => {});
  };
  const first = setTimeout(run, 60_000);
  (first as { unref?: () => void }).unref?.();
  daily = setInterval(run, 24 * 60 * 60 * 1000);
  (daily as { unref?: () => void }).unref?.();
}
