/**
 * Kitsuden — Cron Scheduler for Actions
 *
 * Uses `croner` (lightweight, no native deps) to schedule
 * cron-triggered actions. On startup, loads all active cron
 * actions from the DB and schedules them.
 *
 * Features:
 *   - Auto-loads cron actions on init
 *   - Dynamically adds/removes cron jobs when actions are updated
 *   - Graceful shutdown (stops all scheduled jobs)
 *   - Logs each cron execution to action_executions
 *
 * Uses the unified actions table instead of kitsuden_functions.
 */

import { messageOf } from "@kitsuden/engine";
import { Cron } from "croner";
import { eq, and } from "drizzle-orm";

import { db } from "../db";
import { actions, kitsudenFunctions } from "../db/schema";

import { executeActionById } from "./actions";
import { logger } from "./logger";
import { claimTick, tickOf } from "./schedule-claim";
import { publish, subscribe } from "./valkey";

// ═══════════════════════════════════════════════════════════════
// State
// ═══════════════════════════════════════════════════════════════

/** Active cron jobs keyed by action ID */
const cronJobs = new Map<string, Cron>();

type ActionRow = typeof actions.$inferSelect;

/**
 * What each action was last scheduled from (status, trigger and expression), also when its
 * expression was invalid: reconciling reschedules only what changed, and does not retry a broken
 * expression every minute.
 */
const scheduledFrom = new Map<string, string>();
const signatureOf = (a: ActionRow) =>
  JSON.stringify([a.status, a.trigger, a.triggerConfig?.cronExpression ?? null]);
const wantsSchedule = (a: ActionRow) =>
  a.trigger === "cron" && a.status === "active" && Boolean(a.triggerConfig?.cronExpression);

/**
 * Several replicas: each one keeps its own jobs. A change made through one replica is announced on
 * the bus (Valkey, or LISTEN/NOTIFY without it) and the others reload that action from the table;
 * every minute each replica also reconciles its jobs with the table, so a lost message, or one
 * read before the change was committed, is caught up within a minute.
 */
const CRON_CHANNEL = "actions:cron-changed";
const THIS_PROCESS = `${process.pid}-${Math.random().toString(36).slice(2, 10)}`;
const RECONCILE_MS = 60_000;
let reconcileTimer: ReturnType<typeof setInterval> | null = null;
let reloadSoon: ReturnType<typeof setTimeout> | null = null;
let unsubscribeBus: (() => Promise<void>) | null = null;

// ═══════════════════════════════════════════════════════════════
// Core
// ═══════════════════════════════════════════════════════════════

/**
 * Schedule a single cron action.
 */
function scheduleCronJob(action: typeof actions.$inferSelect): void {
  const cronExpression = action.triggerConfig?.cronExpression;

  if (!cronExpression) {
    console.warn(`  ⏰ [CRON] Action "${action.name}" has no cron expression, skipping`);
    return;
  }

  // Validate cron expression format (5 or 6 space-separated parts)
  const cronParts = cronExpression.trim().split(/\s+/);
  if (cronParts.length !== 5 && cronParts.length !== 6) {
    console.error(
      `  ⏰ [CRON] Invalid cron expression for "${action.name}": "${cronExpression}" — expected 5 or 6 parts, got ${cronParts.length}. Skipping.`
    );
    return;
  }

  // Remove existing job if re-scheduling
  unscheduleCronJob(action.id);
  scheduledFrom.set(action.id, signatureOf(action));

  try {
    const job = new Cron(
      cronExpression,
      {
        name: `kitsuden-action:${action.slug}`,
        // The timer does not keep the process alive on its own (tests, a graceful stop).
        unref: true,
        catch: (err) => {
          logger.error({ err, action: action.name }, "[CRON] failure during execution");
        },
      },
      async () => {
        // Per EXECUTION. A cron that fires too often or too little is diagnosed
        // by cross-referencing these lines with what the action did, and for that they
        // need to share a trace.
        // One replica per tick: every API process runs this timer, and a cron action used to fire in
        // each of them (lib/schedule-claim.ts).
        if (!(await claimTick(`action:${action.id}`, tickOf(new Date(), cronExpression)))) {
          logger.debug({ action: action.name }, "[CRON] tick claimed by another process");
          return;
        }
        logger.info({ action: action.name, cron: cronExpression }, "[CRON] triggering");

        // Re-fetch action to get latest status
        const [latest] = await db.select().from(actions).where(eq(actions.id, action.id)).limit(1);

        if (!latest || latest.status !== "active") {
          logger.info({ action: action.name }, "[CRON] skipped: the action is no longer active");
          return;
        }

        // Execute via ActionEngine
        await executeActionById(action.id, {
          trigger: "cron",
          triggerEvent: "cron",
        });
      }
    );

    cronJobs.set(action.id, job);

    const nextRun = job.nextRun();
    console.log(
      `  ⏰ [CRON] Scheduled "${action.name}" (${cronExpression}) → next: ${nextRun?.toISOString() || "N/A"}`
    );
  } catch (err: unknown) {
    console.error(
      `  ⏰ [CRON] Invalid cron expression for "${action.name}": ${cronExpression} — ${messageOf(err)}`
    );
  }
}

/**
 * Remove a scheduled cron job.
 */
function unscheduleCronJob(actionId: string): void {
  scheduledFrom.delete(actionId);
  const existing = cronJobs.get(actionId);
  if (existing) {
    existing.stop();
    cronJobs.delete(actionId);
  }
}

// ═══════════════════════════════════════════════════════════════
// Public API
// ═══════════════════════════════════════════════════════════════

/**
 * Initialize the cron scheduler: load all active cron actions from DB.
 */
export async function initCronScheduler(): Promise<void> {
  try {
    const cronActions = await activeCronActions();
    reconcileCronJobs(cronActions);
    console.log(`  ⏰ Cron Scheduler initialized: ${cronActions.length} job(s) loaded`);
  } catch (err: unknown) {
    console.warn(`  ⏰ Cron Scheduler: Failed to load — ${messageOf(err)}`);
  }

  reconcileTimer ??= setInterval(() => void reloadFromTable(), RECONCILE_MS);
  reconcileTimer.unref?.();
  try {
    unsubscribeBus ??= await subscribe(CRON_CHANNEL, (_channel, message) => {
      try {
        if ((JSON.parse(message) as { from?: string }).from === THIS_PROCESS) return;
      } catch {
        return;
      }
      // A moment later: the replica that changed the action may not have committed yet.
      if (reloadSoon) clearTimeout(reloadSoon);
      reloadSoon = setTimeout(() => void reloadFromTable(), 1000);
      reloadSoon.unref?.();
    });
  } catch (err: unknown) {
    console.warn(
      `  ⏰ Cron Scheduler: no bus, changes from other replicas within a minute — ${messageOf(err)}`
    );
  }
}

async function activeCronActions(): Promise<ActionRow[]> {
  return db
    .select()
    .from(actions)
    .where(and(eq(actions.trigger, "cron"), eq(actions.status, "active")));
}

async function reloadFromTable(): Promise<void> {
  try {
    reconcileCronJobs(await activeCronActions());
  } catch (err: unknown) {
    logger.warn({ err: messageOf(err) }, "[CRON] could not reconcile with the actions table");
  }
}

/**
 * Brings this replica's jobs in line with the table: every active cron action scheduled as it is
 * now, nothing else. Exported for the tests.
 */
export function reconcileCronJobs(rows: readonly ActionRow[]): {
  scheduled: number;
  removed: number;
} {
  const wanted = new Map(rows.filter(wantsSchedule).map((a) => [a.id, a] as const));
  let removed = 0;
  for (const id of [...scheduledFrom.keys()]) {
    if (!wanted.has(id)) {
      unscheduleCronJob(id);
      removed++;
    }
  }
  let scheduled = 0;
  for (const [id, action] of wanted) {
    if (scheduledFrom.get(id) === signatureOf(action)) continue;
    scheduleCronJob(action);
    // Also when the expression was refused: it is not tried again until it changes.
    scheduledFrom.set(id, signatureOf(action));
    scheduled++;
  }
  return { scheduled, removed };
}

/** Tells the other replicas an action changed: they reload it from the table. */
function announce(actionId: string): void {
  void publish(CRON_CHANNEL, { id: actionId, from: THIS_PROCESS }).catch(() => {});
}

/**
 * Refresh a single action's cron schedule.
 * Call this after an action is created/updated/deleted.
 */
export function refreshCronJob(action: typeof actions.$inferSelect): void {
  if (
    action.trigger === "cron" &&
    action.status === "active" &&
    action.triggerConfig?.cronExpression
  ) {
    scheduleCronJob(action);
  } else {
    unscheduleCronJob(action.id);
  }
  announce(action.id);
}

/**
 * Remove an action's cron schedule.
 */
export function removeCronJob(actionId: string): void {
  unscheduleCronJob(actionId);
  announce(actionId);
}

/**
 * Stop all cron jobs (for graceful shutdown).
 */
export function stopAllCronJobs(): void {
  if (reconcileTimer) clearInterval(reconcileTimer);
  reconcileTimer = null;
  if (reloadSoon) clearTimeout(reloadSoon);
  reloadSoon = null;
  void unsubscribeBus?.().catch(() => {});
  unsubscribeBus = null;
  for (const [, job] of cronJobs) {
    job.stop();
  }
  cronJobs.clear();
  scheduledFrom.clear();
  console.log("  ⏰ All cron jobs stopped");
}

/**
 * Get status of all active cron jobs.
 */
export function getCronJobStatus(): Array<{
  actionId: string;
  isRunning: boolean;
  nextRun: Date | null;
}> {
  const result = [];
  for (const [id, job] of cronJobs) {
    result.push({
      actionId: id,
      isRunning: job.isRunning(),
      nextRun: job.nextRun(),
    });
  }
  return result;
}

// ═══════════════════════════════════════════════════════════════
// Legacy Compatibility (to be removed)
// ═══════════════════════════════════════════════════════════════

/**
 * @deprecated Use refreshCronJob with actions table instead
 */
export function refreshCronJobLegacy(_fn: typeof kitsudenFunctions.$inferSelect): void {
  console.warn("[DEPRECATED] refreshCronJobLegacy called, migrate to new actions table");
}
