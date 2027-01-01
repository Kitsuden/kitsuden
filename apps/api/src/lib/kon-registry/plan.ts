/**
 * The plan step: resolve, download, verify, check, and store what the administrator will review
 * ============================================================================
 *
 * Nothing is installed and no kon code runs here. The CLI's client (`prepareInstall`) verifies
 * the index and every package and extracts them into a staging folder; this adds the checks a
 * panel install needs (docs/kons/one-click-install.md, "Refusals at the plan step"), stores the
 * verified packages and the plan in the database so any replica can carry out the install, and
 * removes the staging folder.
 */
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";

import { KITSUDEN_VERSION, KONS_SDK_VERSION, type KitsudenErrorCode } from "@kitsuden/shared";

import { konIdOf, listInstalledKons, readManifestSync } from "../installed-kons";
import { konRemoved } from "../kon-activation";
import { migrationOwnershipProblem } from "../kon-migrations";
import { logger } from "../logger";

import {
  konMigrationFiles,
  migrationProblem,
  mountProblem,
  npmDependencies,
  plannedMount,
  restartReason,
  runtimeProblem,
} from "./checks";
import { asChosen, REGISTRY_SETUP_HINT, serverRegistry, type ServerRegistry } from "./config";
import { packageCacheDir, stagingRoot } from "./places";
import type { InstallPlan, PlanIssue, PlannedKon } from "./plan-types";
import {
  diffText,
  prepareInstall,
  validRange,
  warningsOf,
  type Preparation,
} from "./registry-code";
import {
  lockView,
  PLAN_MINUTES,
  raiseSerial,
  registryKonRows,
  savePackage,
  savePlan,
} from "./store";

/**
 * A refusal with the HTTP status it answers with, its code from the shared catalog
 * (@kitsuden/shared errors.ts), a finer `reason` and what to do instead.
 */
export class PlanError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 | 502 | 503,
    readonly code: KitsudenErrorCode,
    readonly hint?: string,
    readonly reason?: PlanErrorReason
  ) {
    super(message);
  }
}

export type PlanErrorReason =
  | "registry_off"
  | "registry_misconfigured"
  | "verification_failed"
  | "already_installed"
  | "plan_used"
  | "plan_expired"
  | "plan_mismatch"
  | "not_installable"
  | "migration_failed"
  | "has_dependents";

const KON_ID = /^kon-[a-z0-9]+(-[a-z0-9]+)*$/;

/** The registry, or the reason the catalog is off. */
export function requireRegistry(): ServerRegistry {
  let reg: ServerRegistry | null;
  try {
    reg = serverRegistry();
  } catch (err) {
    throw new PlanError(
      (err as Error).message,
      503,
      "KITSUDEN_E_UNAVAILABLE",
      undefined,
      "registry_misconfigured"
    );
  }
  if (!reg) {
    throw new PlanError(
      "No kon registry is configured, so kons cannot be installed from the panel.",
      503,
      "KITSUDEN_E_UNAVAILABLE",
      `${REGISTRY_SETUP_HINT}, or install with \`kitsuden kon add\`.`,
      "registry_off"
    );
  }
  return reg;
}

export interface PlanOptions {
  /** Routes and mounts already served on this API (the hot dispatcher provides them). */
  taken?: () => Iterable<string>;
  /** For tests: pretend to run under Bun or Node. */
  bun?: boolean;
}

/**
 * `migrationOwnershipProblem`, or nothing if the database cannot answer: the check is an early
 * warning, and the install reports a connection that does not work in its own words.
 */
async function ownershipProblem(konId: string, dir: string) {
  try {
    return await migrationOwnershipProblem(konMigrationFiles(konId, dir));
  } catch (err) {
    logger.warn({ err, konId }, "[kon-registry] could not check what the migrations touch");
    return null;
  }
}

/** Makes, stores and returns a plan to install `kon` (and what it needs) at `range`. */
export async function makePlan(
  request: { kon: string; range?: string },
  who: string | null,
  options: PlanOptions = {}
): Promise<InstallPlan> {
  const reg = requireRegistry();
  const id = konIdOf(String(request.kon ?? ""));
  if (!KON_ID.test(id))
    throw new PlanError(
      `not a kon id: ${JSON.stringify(request.kon)}`,
      400,
      "KITSUDEN_E_VALIDATION"
    );
  const range = (request.range ?? "*").trim() || "*";
  if (!validRange(range))
    throw new PlanError(
      `not a version range: ${JSON.stringify(range)}`,
      400,
      "KITSUDEN_E_VALIDATION"
    );

  const installed = listInstalledKons({ refresh: true });
  const already = installed.find((k) => k.id === id);
  if (already && already.source !== "registry") {
    throw new PlanError(
      `${id} is already installed (${already.source === "core" ? "it is part of the core" : `from ${already.source === "env" ? "KITSUDEN_KONS" : "kitsuden.kons.json"}`}).`,
      409,
      "KITSUDEN_E_CONFLICT",
      "Update a kon installed that way with `kitsuden kon update`.",
      "already_installed"
    );
  }
  const rows = await registryKonRows();
  const row = rows.find((r) => r.konId === id);
  if (row) {
    throw new PlanError(
      row.enabled
        ? `${id}@${row.version} is already installed from the registry. Updating from the panel is not available yet.`
        : `${id} has an unfinished install. Remove it first.`,
      409,
      "KITSUDEN_E_CONFLICT",
      row.enabled
        ? "Update it with `kitsuden kon update`, or remove it and install again."
        : undefined,
      "already_installed"
    );
  }

  const lock = await lockView(reg.name);
  const installedArg: Record<
    string,
    { version?: string; hash?: string; source?: string; dir?: string | null }
  > = {};
  for (const k of installed) {
    installedArg[k.id] = {
      version: typeof k.manifest?.version === "string" ? k.manifest.version : undefined,
      // A registry kon already installed at its locked version is "without changes", not reinstalled.
      hash: rows.find((r) => r.konId === k.id)?.contentHash ?? undefined,
      source: k.source === "registry" ? `registry:${reg.name}` : k.source,
      dir: k.path,
    };
  }

  let p: Preparation;
  try {
    p = await prepareInstall({
      root: stagingRoot(),
      requested: { [id]: range },
      coreVersion: KITSUDEN_VERSION,
      coreSdk: KONS_SDK_VERSION,
      installed: installedArg,
      chosen: asChosen(reg),
      lock,
      stagingRoot: stagingRoot(),
      cacheDir: packageCacheDir(),
    });
  } catch (err) {
    // Every verification failure lands here: bad signature, old serial, tampered package…
    throw new PlanError(
      (err as Error).message,
      502,
      "KITSUDEN_E_BAD_GATEWAY",
      "The registry served something that does not verify. Nothing was installed.",
      "verification_failed"
    );
  }

  try {
    await raiseSerial(reg.name, p.verified.url.href, p.verified.keyId, p.verified.index.serial);
    const index = p.verified.index;
    const taken = new Set(options.taken ? [...options.taken()] : []);
    const kons: PlannedKon[] = [];
    /** Kons of this plan that are mounted at the next restart: what needs them waits too. */
    const waiting = new Set<string>();
    for (const k of p.kons) {
      if (k.withoutChanges) continue; // already installed at that version: nothing to do
      const raw = readManifestSync(k.dir) as Record<string, unknown> | null;
      const m = k.manifest;
      const issues: PlanIssue[] = [];
      const refuse = (
        code: PlanIssue["code"],
        remedy: PlanIssue["remedy"],
        message: string,
        detail?: string[]
      ) => issues.push({ kon: k.choice.id, code, message, remedy, ...(detail ? { detail } : {}) });
      const npm = npmDependencies(k.dir);
      const missing = npm.filter((d) => !d.ok);
      if (missing.length) {
        refuse(
          "npm_missing",
          "image",
          `needs npm packages this image does not have: ${missing
            .map((d) => `${d.name}@${d.range}${d.found ? ` (the image has ${d.found})` : ""}`)
            .join(
              ", "
            )}. Build the image with them (KITSUDEN_KON_PACKAGES, docs/kons/one-click-install.md#the-kons-npm-dependencies), or install it with \`kitsuden kon add\`.`,
          missing.map((d) => `${d.name}@${d.range}`)
        );
      }
      const sql = (() => {
        try {
          return migrationProblem(k.choice.id, k.dir);
        } catch (err) {
          return (err as Error).message;
        }
      })();
      if (sql) refuse("migration_not_transactional", "cli", sql);
      else {
        const foreign = await ownershipProblem(k.choice.id, k.dir);
        if (foreign) refuse("migration_not_owner", "cli", foreign.message, [foreign.object]);
      }
      const runtime = runtimeProblem(k.dir, options.bun);
      if (runtime) refuse("runtime_needs_bun", "cli", runtime);
      const mount = plannedMount(k.choice.id, raw);
      // Removed while this process runs, after it loaded at startup: its old routes still hold the
      // mount, and Bun cannot unload them. Say that, not "overlaps itself". (A hot-mounted kon gives
      // its mount back when removed, so it has no clash and installs again with no restart.)
      const clash = mountProblem(k.choice.id, mount, taken);
      if (clash && konRemoved(k.choice.id))
        refuse(
          "removed_until_restart",
          "restart",
          `${k.choice.id} was removed while the API was running, and its code is still loaded here. Restart the API (a rolling restart with replicas), then install it again.`
        );
      else if (clash) refuse("mount_taken", "none", clash, [mount]);
      taken.add(mount);
      // Names settled at startup, or a kon it needs that waits: installed now, mounted at the
      // next restart (never refused for it).
      const waitsOn = Object.keys(m.dependencies).find((dep) => waiting.has(dep));
      const restartWhy =
        restartReason(raw) ??
        (waitsOn ? `it needs ${waitsOn}, which is mounted at the next restart` : null) ??
        (reg.hotMount ? null : "KITSUDEN_KON_HOT_MOUNT=false on this installation");
      if (restartWhy) waiting.add(k.choice.id);

      const publisher = index.publishers[k.lockInput.keyId ?? ""];
      if (!k.signature || !k.lockInput.keyId || !publisher) {
        refuse("unsigned", "none", "the package is not signed by a publisher the index lists.");
      } else {
        await savePackage(k, publisher.publicKey);
      }
      const warnings = warningsOf(index, k.choice.id, k.choice.version).map(
        (a) => `advisory ${a.id} (${a.severity}): ${a.summary}`
      );
      if (k.choice.version.includes("-")) warnings.push(`${k.choice.version} is a pre-release`);

      kons.push({
        id: k.choice.id,
        version: k.choice.version,
        sha256: k.lockInput.sha256,
        contentHash: k.lockInput.contentHash,
        keyId: k.lockInput.keyId ?? "",
        publisher: publisher?.name ?? null,
        direct: k.choice.direct,
        requested: k.choice.direct ? range : null,
        name: m.name,
        description: m.description,
        license: m.license,
        author: m.author,
        repository: m.repository,
        permissions: m.permissions,
        tables: m.tables,
        migrations: m.migrations,
        konDependencies: Object.keys(m.dependencies),
        npm,
        mount,
        diff: k.diff,
        diffText: diffText(k.diff, m),
        warnings,
        problems: issues.map((i) => i.message),
        issues,
        activation: restartWhy ? "restart" : "now",
        restartReason: restartWhy,
        manifest: m,
      });
    }
    if (kons.length === 0) {
      throw new PlanError(
        `${id} is already installed at the version that fits.`,
        409,
        "KITSUDEN_E_CONFLICT",
        undefined,
        "already_installed"
      );
    }

    const now = Date.now();
    const plan: InstallPlan = {
      id: randomUUID(),
      registry: reg.name,
      registryUrl: p.verified.url.href,
      serial: index.serial,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + PLAN_MINUTES * 60_000).toISOString(),
      request: { kon: id, range },
      kons,
      installable: kons.every((k) => k.problems.length === 0),
      requiresRestart: kons.some((k) => k.activation === "restart"),
      problems: kons.flatMap((k) => k.problems.map((x) => `${k.id}: ${x}`)),
      issues: kons.flatMap((k) => k.issues),
      warnings: [...p.warnings, ...kons.flatMap((k) => k.warnings.map((x) => `${k.id}: ${x}`))],
      accept: Object.fromEntries(kons.map((k) => [`${k.id}@${k.version}`, k.sha256])),
    };
    await savePlan(plan, who);
    return plan;
  } finally {
    rmSync(p.staging, { recursive: true, force: true });
  }
}
