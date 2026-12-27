/**
 * The catalog the panel browses, and the revocation check
 * ============================================================================
 *
 * Both load the registry's signed index with the CLI's own code (signature, serial floor, expiry)
 * and only read. The revocation check ALERTS: an installed version that the registry later revokes
 * keeps running until an administrator removes or updates it (the owner's decision, 2026-12-24).
 */
import { listInstalledKons } from "../installed-kons";
import { logger } from "../logger";

import { resolvedNpm, restartReasonFor } from "./checks";
import { asChosen } from "./config";
import { konDir } from "./places";
import { PlanError, requireRegistry } from "./plan";
import {
  isRevoked,
  loadIndex,
  versionsOf,
  warningsOf,
  type Index,
  type VerifiedIndex,
} from "./registry-code";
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

/**
 * Can this kon be installed from the panel HERE, as far as the signed index tells? An early
 * answer for the list, not the decision: the plan checks the package itself (its migrations, its
 * mount). `unknown`: a version published before the index carried `listing`.
 */
export interface PanelInstall {
  status: "now" | "restart" | "needs_image" | "unknown";
  /** Why, when it is not `now`. */
  reason: string | null;
  /** npm packages this image lacks (`name@range`), of the kon and the kons it brings. */
  missing: string[];
}

export interface CatalogKon {
  id: string;
  /** From the index's `listing`: null (or empty) in versions published before it existed. */
  name: string | null;
  category: string | null;
  maturity: string | null;
  icon: string | null;
  keywords: string[];
  /** Kons it brings along that are not installed yet. */
  brings: string[];
  panel: PanelInstall;
  /** Where the installed copy comes from (`registry`, `file`, `env`, `core`), or null. */
  installedFrom: string | null;
  description: string | null;
  license: string | null;
  repository: string | null;
  latest: string | null;
  publisher: string | null;
  installed: string | null;
  advisories: number;
}

/** The newest version an install would pick: not yanked, not revoked. */
function latestOf(index: Index, id: string): string | null {
  const kon = index.kons[id];
  if (!kon) return null;
  return (
    versionsOf(index, id).find((x) => !kon.versions[x]?.yanked && !isRevoked(index, id, x)) ?? null
  );
}

/** The kon and everything it brings that is not installed yet, the kon first. */
function withDependencies(
  index: Index,
  id: string,
  installed: ReadonlyMap<string, unknown>
): string[] {
  const out: string[] = [];
  const visit = (x: string) => {
    if (out.includes(x) || (x !== id && installed.has(x))) return;
    const latest = latestOf(index, x);
    if (!latest) return; // a core kon, or not in this registry: the plan says so
    out.push(x);
    for (const dep of Object.keys(index.kons[x]!.versions[latest]!.manifest.dependencies ?? {}))
      visit(dep);
  };
  visit(id);
  return out;
}

function panelInstall(index: Index, ids: string[], hotMount: boolean): PanelInstall {
  const missing: string[] = [];
  let restart: string | null = null;
  for (const id of ids) {
    const listing = index.kons[id]?.versions[latestOf(index, id) ?? ""]?.listing;
    if (!listing) return { status: "unknown", reason: null, missing: [] };
    for (const d of resolvedNpm(listing.npm ?? {}, konDir(id)))
      if (!d.ok) missing.push(`${d.name}@${d.range}`);
    const why = restartReasonFor(listing.sharedNames ?? []);
    if (why && !restart) restart = `${id}: ${why}`;
  }
  if (missing.length)
    return {
      status: "needs_image",
      reason: `npm packages this image does not have: ${missing.join(", ")}`,
      missing,
    };
  if (!restart && !hotMount) restart = "KITSUDEN_KON_HOT_MOUNT=false on this installation";
  return restart
    ? { status: "restart", reason: restart, missing: [] }
    : { status: "now", reason: null, missing: [] };
}

/**
 * The registry's kons by id. `q`: every word must appear in the id, name, description, category
 * or keywords.
 */
export async function catalog(q?: string): Promise<{
  registry: string;
  serial: number;
  generatedAt: string;
  kons: CatalogKon[];
}> {
  const reg = requireRegistry();
  const v = await verifiedIndex();
  const rows = await registryKonRows();
  // Installed any way (the panel, the CLI, the image), not only from here.
  const installed = new Map(
    listInstalledKons().map((k) => [
      k.id,
      {
        version: typeof k.manifest?.version === "string" ? k.manifest.version : null,
        from: k.source as string,
      },
    ])
  );
  for (const r of rows)
    if (r.enabled) installed.set(r.konId, { version: r.version, from: "registry" });
  const words = (q ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const kons: CatalogKon[] = [];
  for (const [id, kon] of Object.entries(v.index.kons)) {
    const latest = latestOf(v.index, id);
    const listing = latest ? kon.versions[latest]?.listing : undefined;
    const text = [
      id,
      listing?.name,
      kon.description,
      listing?.category,
      ...(listing?.keywords ?? []),
    ]
      .join(" ")
      .toLowerCase();
    if (!words.every((w) => text.includes(w))) continue;
    const plan = latest ? withDependencies(v.index, id, installed) : [];
    const keyId = latest ? kon.versions[latest]?.keyId : undefined;
    kons.push({
      id,
      name: listing?.name ?? null,
      category: listing?.category ?? null,
      maturity: listing?.maturity ?? null,
      icon: listing?.icon ?? null,
      keywords: listing?.keywords ?? [],
      brings: plan.filter((x) => x !== id),
      panel: panelInstall(v.index, plan, reg.hotMount),
      installedFrom: installed.get(id)?.from ?? null,
      description:
        kon.description ?? (latest ? kon.versions[latest]?.manifest.description : null) ?? null,
      license: kon.license ?? (latest ? kon.versions[latest]?.manifest.license : null) ?? null,
      repository: kon.repository ?? null,
      latest,
      publisher: keyId ? (v.index.publishers[keyId]?.name ?? null) : null,
      installed: installed.has(id) ? (installed.get(id)!.version ?? "?") : null,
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
