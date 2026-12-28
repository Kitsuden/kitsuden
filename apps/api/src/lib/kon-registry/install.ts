/**
 * Installing a reviewed plan, and removing a kon installed from the panel
 * ============================================================================
 *
 * The order is the point (docs/kons/one-click-install.md, "Rollback when migrations fail"):
 *
 *   1. the plan is checked: not expired, not used, installable, and the hashes the caller sends
 *      back are exactly the plan's (what installs is what was reviewed);
 *   2. every package is verified again from the database and unpacked into a staging folder;
 *   3. the plan is taken (a plan installs once, on whichever replica gets there first);
 *   4. RESERVE — the install records go in with `enabled = false`, in one transaction on the
 *      app's connection. The unique kon id stops two installs of the same kon;
 *   5. MIGRATE — every kon's migrations run in ONE transaction on the DDL connection
 *      (`applyMigrationsAtomically`). If anything fails, PostgreSQL rolls all of it back and the
 *      records of step 4 are deleted: the database is as it was before the click;
 *   6. FINISH — the records become `enabled = true` and the kons get their `modules` row (off);
 *   7. the staged folders move into place, the kon is mounted through the hot dispatcher, and
 *      only a kon that mounted is switched on. A mount that fails leaves the kon installed and off,
 *      with the reason and a remove button: committed DDL is not undone automatically.
 *
 * The records and the migrations cannot share one transaction: the limited DDL role that runs
 * kon migrations cannot write core tables. Steps 4 and 6 wrap step 5 instead.
 */
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";

import { and, eq, inArray } from "drizzle-orm";

import { db } from "../../db";
import { installedKons, modules } from "../../db/schema";
import { registerAgentAction } from "../../services/agent-audit";
import { invalidateActiveKons } from "../deferred-kons";
import { announceKonChange, mountHotKon, unmountHotKon, isHotMounted } from "../hot-kons";
import { listInstalledKons, readManifestSync } from "../installed-kons";
import { invalidateKonActivation, markKonRemoved } from "../kon-activation";
import { applyMigrationsAtomically } from "../kon-migrations";
import { logger } from "../logger";

import { konMigrationFiles, migrationProblem } from "./checks";
import { materializeRegistryKons, verifyStored } from "./materialize";
import { konDir, konsDir, stagingRoot } from "./places";
import { makePlan, PlanError, requireRegistry, type PlanOptions } from "./plan";
import type { InstallPlan, PlannedKon } from "./plan-types";
import { extract } from "./registry-code";
import { readPlan, registryKonRows, storedPackage, takePlan } from "./store";

export interface InstalledResult {
  id: string;
  version: string;
  mount: string;
  mounted: boolean;
  enabled: boolean;
  /** Switched on and waiting for a restart to answer: not a failure. */
  waitsForRestart?: true;
  reason?: string;
  next: NextSteps;
}

export interface InstallResult {
  planId: string;
  kons: InstalledResult[];
  /** Migration files applied, as the history names them. */
  applied: string[];
  /** Something only a (rolling) restart finishes. */
  requiresRestart: boolean;
}

export interface Who {
  /** The person (auth user id) who installs, or approved the agent's proposal. */
  userId: string | null;
  /** The agent whose approved proposal this is, if any. */
  agentId?: string | null;
}

/** Are the hashes sent back exactly the plan's? */
export function acceptMatches(plan: InstallPlan, accept: unknown): boolean {
  if (!accept || typeof accept !== "object" || Array.isArray(accept)) return false;
  const given = accept as Record<string, unknown>;
  const want = plan.accept;
  const keys = Object.keys(want);
  return Object.keys(given).length === keys.length && keys.every((k) => given[k] === want[k]);
}

async function audit(
  action: "kon_installed" | "kon_install_failed" | "kon_removed",
  who: Who,
  details: Record<string, unknown>,
  error?: string
): Promise<void> {
  try {
    await registerAgentAction({
      agentId: who.agentId ?? null,
      action,
      resource: "kon",
      resourceId: String(details.kon ?? details.plan ?? ""),
      details: { ...details, userId: who.userId },
      success: !error,
      ...(error ? { errorMessage: error.slice(0, 1000) } : {}),
    });
  } catch (err) {
    logger.error({ err, action }, "[kon-registry] could not write the audit record");
  }
}

/**
 * The plan an APPROVED proposal carries out. A person may approve hours after the agent planned,
 * and the plan's 15 minutes are there so the registry is asked again before an install, not to
 * race the reviewer. So an expired plan is made again, for the same versions: the index and every
 * package are verified anew (a version yanked or revoked meanwhile is refused), and it is used
 * only if its hashes are exactly the approved ones. Returns the id of the plan to install.
 */
export async function planForApproval(
  planId: string,
  accept: unknown,
  who: Who,
  options: PlanOptions = {}
): Promise<string> {
  const stored = await readPlan(planId);
  // Unknown, used, still valid, or not what was approved: the install itself says so.
  if (!stored || stored.usedAt || Date.parse(stored.plan.expiresAt) > Date.now()) return planId;
  if (!acceptMatches(stored.plan, accept)) return planId;
  const direct = stored.plan.kons.find((k) => k.direct);
  if (!direct) return planId;
  const fresh = await makePlan({ kon: direct.id, range: direct.version }, who.userId, options);
  if (!acceptMatches(fresh, accept)) {
    throw new PlanError(
      "What this kon would install changed since the proposal was made, so the approval does not cover it.",
      409,
      "KITSUDEN_E_CONFLICT",
      "Plan it again and propose the new plan.",
      "plan_mismatch"
    );
  }
  return fresh.id;
}

/** What to do with a kon just installed: for the person who installed it, and for an agent. */
export interface NextSteps {
  /** This kon's part of the agent guide: its routes, MCP tools and scopes. */
  guide: string;
  /** Scopes its operations use. A key has them only when a person grants them. */
  scopes: string[];
  /** Its settings (`konConfigSchema` in kon.json), to fill in from Kons in the panel. */
  settings: string[];
  repository: string | null;
}

function nextSteps(k: PlannedKon, manifest: Record<string, unknown> | null): NextSteps {
  const settings = manifest?.konConfigSchema;
  return {
    guide: `/llms.txt?kon=${k.id.replace(/^kon-/, "")}`,
    scopes: (k.permissions?.scopes ?? []).filter((s) => !s.startsWith("!")),
    settings: settings && typeof settings === "object" ? Object.keys(settings) : [],
    repository: k.repository?.url ?? null,
  };
}

/**
 * The plan, if it can be installed now with these hashes; a PlanError with the reason if not. An
 * agent's request passes it BEFORE it becomes a proposal: a person is never asked to approve
 * something that could not be installed.
 */
export async function checkedPlan(planId: string, accept: unknown): Promise<InstallPlan> {
  const reg = requireRegistry();
  const stored = await readPlan(planId);
  if (!stored) throw new PlanError(`No install plan ${planId}.`, 404, "KITSUDEN_E_NOT_FOUND");
  const { plan } = stored;
  if (stored.usedAt) {
    throw new PlanError(
      "This plan was already used. Make a new one.",
      409,
      "KITSUDEN_E_CONFLICT",
      undefined,
      "plan_used"
    );
  }
  if (Date.parse(plan.expiresAt) <= Date.now()) {
    throw new PlanError(
      "This plan expired. Review the kon again: a new plan checks the registry again.",
      409,
      "KITSUDEN_E_CONFLICT",
      undefined,
      "plan_expired"
    );
  }
  if (plan.registry !== reg.name) {
    throw new PlanError(
      "This plan was made against another registry.",
      409,
      "KITSUDEN_E_CONFLICT",
      undefined,
      "plan_mismatch"
    );
  }
  if (!plan.installable) {
    throw new PlanError(
      `This plan cannot be installed from the panel:\n  ${plan.problems.join("\n  ")}`,
      409,
      "KITSUDEN_E_CONFLICT",
      undefined,
      "not_installable"
    );
  }
  if (!acceptMatches(plan, accept)) {
    throw new PlanError(
      "The versions and hashes sent do not match the plan that was reviewed. Review it again.",
      409,
      "KITSUDEN_E_CONFLICT",
      undefined,
      "plan_mismatch"
    );
  }
  return plan;
}

/** Carries out a reviewed plan. Throws a PlanError with the status to answer. */
export async function installPlan(
  planId: string,
  accept: unknown,
  who: Who
): Promise<InstallResult> {
  const plan = await checkedPlan(planId, accept);
  const reg = requireRegistry();

  // 2. Verify every package again and unpack it into a staging folder.
  const staging = join(stagingRoot(), `install-${randomBytes(6).toString("hex")}`);
  const staged = new Map<string, string>();
  try {
    for (const k of plan.kons) {
      const pkg = await storedPackage(k.sha256);
      if (
        !pkg ||
        pkg.konId !== k.id ||
        pkg.version !== k.version ||
        pkg.contentHash !== k.contentHash
      ) {
        throw new PlanError(
          `${k.id}@${k.version}: its verified package is gone. Review it again.`,
          409,
          "KITSUDEN_E_CONFLICT",
          undefined,
          "plan_mismatch"
        );
      }
      const dir = join(staging, k.id);
      try {
        extract(verifyStored(pkg, k.manifest), dir);
      } catch (err) {
        throw new PlanError(
          `${k.id}@${k.version}: ${(err as Error).message}`,
          409,
          "KITSUDEN_E_CONFLICT",
          undefined,
          "verification_failed"
        );
      }
      const sqlProblem = migrationProblem(k.id, dir);
      if (sqlProblem)
        throw new PlanError(
          `${k.id}: ${sqlProblem}`,
          409,
          "KITSUDEN_E_CONFLICT",
          undefined,
          "not_installable"
        );
      staged.set(k.id, dir);
    }

    // 3. A plan installs once.
    if (!(await takePlan(planId))) {
      throw new PlanError(
        "This plan was already used or expired. Make a new one.",
        409,
        "KITSUDEN_E_CONFLICT",
        undefined,
        "plan_used"
      );
    }

    const ids = plan.kons.map((k) => k.id);
    // 4. RESERVE.
    try {
      await db.transaction(async (tx) => {
        for (const k of plan.kons) {
          await tx.insert(installedKons).values(recordOf(k, plan, who));
        }
      });
    } catch (err) {
      throw new PlanError(
        `Could not record the install (is one of ${ids.join(", ")} being installed elsewhere?): ${(err as Error).message}`,
        409,
        "KITSUDEN_E_CONFLICT",
        undefined,
        "already_installed"
      );
    }

    // 5. MIGRATE: all of them, or none.
    let applied: string[];
    try {
      ({ applied } = await applyMigrationsAtomically(
        plan.kons.map((k) => ({
          konId: k.id,
          files: konMigrationFiles(k.id, staged.get(k.id)!),
          declaredTables: k.tables,
        }))
      ));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await unreserve(ids);
      await audit("kon_install_failed", who, { plan: planId, kons: plan.accept }, message);
      throw new PlanError(
        `The migrations failed, so nothing was installed and the database is as it was:\n  ${message}`,
        409,
        "KITSUDEN_E_CONFLICT",
        "Fix the kon's migrations (or ask its publisher), then review it again.",
        "migration_failed"
      );
    }

    // 6. FINISH the records; the kons are off until they mount.
    await db.transaction(async (tx) => {
      await tx
        .update(installedKons)
        .set({ enabled: true, updatedAt: new Date() })
        .where(and(inArray(installedKons.konId, ids), eq(installedKons.source, "registry")));
      for (const k of plan.kons) {
        await tx
          .insert(modules)
          .values({
            key: k.id,
            name: k.name,
            description: k.description,
            category: "optional",
            enabled: false,
          })
          .onConflictDoUpdate({ target: modules.key, set: { enabled: false } });
      }
    });

    // 7. Into place, mount, switch on.
    mkdirSync(konsDir(), { recursive: true });
    for (const k of plan.kons) {
      const final = konDir(k.id);
      rmSync(final, { recursive: true, force: true });
      renameSync(staged.get(k.id)!, final);
    }
    await materializeRegistryKons();

    const results: InstalledResult[] = [];
    let requiresRestart = false;
    for (const k of plan.kons) {
      const dir = konDir(k.id);
      const raw = readManifestSync(dir) as Record<string, unknown> | null;
      if (!reg.hotMount) {
        // Mounted by the next (rolling) restart: switched on now so that start loads it.
        await db.update(modules).set({ enabled: true }).where(eq(modules.key, k.id));
        results.push({
          id: k.id,
          version: k.version,
          mount: k.mount,
          mounted: false,
          enabled: true,
          waitsForRestart: true,
          next: nextSteps(k, raw),
          reason: "KITSUDEN_KON_HOT_MOUNT=false: it is mounted at the next restart",
        });
        requiresRestart = true;
        continue;
      }
      const m = await mountHotKon(k.id, dir, raw);
      if (m.waitsForRestart) {
        // Installed and switched on; the next (rolling) restart loads it with its claims settled.
        await db.update(modules).set({ enabled: true }).where(eq(modules.key, k.id));
        results.push({
          id: k.id,
          version: k.version,
          mount: m.mount,
          mounted: false,
          enabled: true,
          waitsForRestart: true,
          next: nextSteps(k, raw),
          reason: `it is mounted at the next restart: ${m.reason}`,
        });
        requiresRestart = true;
        continue;
      }
      if (m.mounted) {
        await db.update(modules).set({ enabled: true }).where(eq(modules.key, k.id));
      } else if (m.reason !== "the kon exposes no API routes") {
        requiresRestart = true;
      } else {
        // Nothing to route to (hooks, metadata): switched on, there is nothing to mount.
        await db.update(modules).set({ enabled: true }).where(eq(modules.key, k.id));
      }
      results.push({
        id: k.id,
        version: k.version,
        mount: m.mount,
        mounted: m.mounted,
        enabled: m.mounted || m.reason === "the kon exposes no API routes",
        next: nextSteps(k, raw),
        ...(m.reason ? { reason: m.reason } : {}),
      });
    }
    invalidateActiveKons();
    invalidateKonActivation();
    for (const k of plan.kons) markKonRemoved(k.id, false);
    for (const k of plan.kons) await announceKonChange("installed", k.id);
    await audit("kon_installed", who, {
      plan: planId,
      registry: plan.registry,
      kons: plan.kons.map((k) => ({
        id: k.id,
        version: k.version,
        sha256: k.sha256,
        keyId: k.keyId,
      })),
      applied,
    });
    return { planId, kons: results, applied, requiresRestart };
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

function recordOf(k: PlannedKon, plan: InstallPlan, who: Who) {
  return {
    konId: k.id,
    name: k.name,
    description: k.description,
    version: k.version,
    source: "registry" as const,
    sourceUrl: plan.registryUrl,
    // Informational: the folder is computed by lib/kon-registry/places.ts on every replica.
    path: `.kitsuden/kons/${k.id}`,
    manifest: k.manifest,
    enabled: false,
    installedById: who.userId,
    registry: plan.registry,
    sha256: k.sha256,
    contentHash: k.contentHash,
    keyId: k.keyId,
    requestedRange: k.requested,
  };
}

/** Deletes the records of an install whose migrations failed (they were never enabled). */
async function unreserve(ids: string[]): Promise<void> {
  try {
    await db
      .delete(installedKons)
      .where(
        and(
          inArray(installedKons.konId, ids),
          eq(installedKons.source, "registry"),
          eq(installedKons.enabled, false)
        )
      );
  } catch (err) {
    // Left with enabled = false: the loader ignores them, the panel shows them with Remove.
    logger.error({ err, ids }, "[kon-registry] could not delete the records of a failed install");
  }
}

export interface RemoveResult {
  id: string;
  removed: true;
  /** Its code stays in memory until a restart (Bun cannot unload a module). */
  restartToFreeCode: boolean;
  /** Its tables stay: Kons → uninstalled lists them, with the purge that drops them. */
  tablesKept: string[];
}

/** Removes a kon installed from the panel: switched off, record and files gone, tables kept. */
export async function removeRegistryKon(konId: string, who: Who): Promise<RemoveResult> {
  const rows = await registryKonRows();
  const row = rows.find((r) => r.konId === konId);
  if (!row) {
    throw new PlanError(`${konId} was not installed from the panel.`, 404, "KITSUDEN_E_NOT_FOUND");
  }
  // Nothing installed may still depend on it.
  const dependents = listInstalledKons({ refresh: true })
    .filter((k) => k.id !== konId)
    .filter((k) => {
      const deps = (k.manifest as { dependencies?: { kons?: unknown } } | null)?.dependencies?.kons;
      return Array.isArray(deps) && deps.includes(konId);
    })
    .map((k) => k.id);
  if (dependents.length) {
    throw new PlanError(
      `${dependents.join(", ")} depend on ${konId}: remove them first.`,
      409,
      "KITSUDEN_E_CONFLICT",
      undefined,
      "has_dependents"
    );
  }
  const wasMounted = isHotMounted(konId);
  await db.update(modules).set({ enabled: false }).where(eq(modules.key, konId));
  await db
    .delete(installedKons)
    .where(and(eq(installedKons.konId, konId), eq(installedKons.source, "registry")));
  unmountHotKon(konId);
  const dir = konDir(konId);
  if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  await materializeRegistryKons();
  invalidateActiveKons();
  invalidateKonActivation();
  // A kon loaded at startup keeps its routes until a restart; its gate now says it was removed.
  markKonRemoved(konId);
  await announceKonChange("removed", konId);
  const tables = ((row.manifest as { tables?: string[] } | null)?.tables ?? []).slice();
  await audit("kon_removed", who, { kon: konId, version: row.version, sha256: row.sha256 });
  return {
    id: konId,
    removed: true,
    restartToFreeCode: wasMounted || row.enabled,
    tablesKept: tables,
  };
}
