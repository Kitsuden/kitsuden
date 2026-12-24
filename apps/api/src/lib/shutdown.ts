/**
 * Orderly shutdown behind a load balancer
 * ============================================================================
 *
 * On SIGTERM a replica used to stop its workers and exit at once: the requests in flight were cut,
 * and the balancer kept sending new ones until its health check noticed. Now:
 *
 *   1. draining: `/ready` answers 503, so the balancer takes the replica out;
 *   2. after `KITSUDEN_DRAIN_MS` (default 5 s with KITSUDEN_CLOUD=true, 0 otherwise) the HTTP
 *      server stops accepting connections and lets the ones in flight finish;
 *   3. the timers (cron, kon schedules, sweeps) stop, so no new work starts;
 *   4. the workers and the queue finish what they hold, and the process exits.
 *
 * A hard limit (`KITSUDEN_SHUTDOWN_TIMEOUT_MS`, default 30 s) exits anyway: an orchestrator kills a
 * process that does not leave in time, and it is better to leave on our own terms.
 */

import { cloudMode } from "./cloud-config";

type Env = Record<string, string | undefined>;

let draining = false;
let httpStop: (() => unknown) | null = null;

/** The replica is leaving: `/ready` says 503 from now on. */
export function isDraining(): boolean {
  return draining;
}

/** Registered by whoever runs the HTTP server (Bun's `fetch` handle, or node-server.ts). */
export function setHttpStop(stop: () => unknown): void {
  httpStop = stop;
}

function milliseconds(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

/** How long `/ready` says 503 before the server stops accepting connections. */
export function drainMs(env: Env = process.env): number {
  return milliseconds(env.KITSUDEN_DRAIN_MS, cloudMode(env) ? 5000 : 0);
}

export function shutdownTimeoutMs(env: Env = process.env): number {
  return milliseconds(env.KITSUDEN_SHUTDOWN_TIMEOUT_MS, 30_000);
}

export interface ShutdownSteps {
  /** Stop starting new work: timers and sweeps. Synchronous or not, errors are ignored. */
  stopTimers: Array<() => unknown>;
  /** Finish what is held and close connections. */
  teardown: Array<() => unknown>;
  /** Injected in tests. */
  wait?: (ms: number) => Promise<void>;
  env?: Env;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Runs the steps above in order; resolves when the process may exit. */
export async function shutDown(steps: ShutdownSteps): Promise<void> {
  const env = steps.env ?? process.env;
  const wait = steps.wait ?? sleep;
  draining = true;

  const ms = drainMs(env);
  if (ms > 0) await wait(ms);

  try {
    await httpStop?.();
  } catch {
    // a server that is already closed
  }

  for (const stop of steps.stopTimers) {
    try {
      await stop();
    } catch {
      // keep going: the next step must still run
    }
  }

  await Promise.allSettled(steps.teardown.map((step) => Promise.resolve().then(step)));
}

/** For tests: the replica is serving again. */
export function resetShutdownForTests(): void {
  draining = false;
  httpStop = null;
}
