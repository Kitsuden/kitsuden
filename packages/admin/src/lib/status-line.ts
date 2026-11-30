/**
 * The shell's status bar, from `GET /api/health` (apps/api/src/index.ts).
 *
 * In production a caller who is not an administrator gets each check's verdict and nothing
 * else (no latency, queue counts or environment); an administrator gets the details too. The
 * bar shows what it was given and never invents a figure. Pure functions: AppFrame only polls.
 */
import type { StatusBarItem } from "$lib/tallao";

type Verdict = NonNullable<StatusBarItem["status"]>;

export interface HealthCheck {
  /** "ok" | "warning" | "error" */
  status: string;
  details?: Record<string, unknown>;
}

export interface HealthBody {
  /** "ok" | "degraded" */
  status: string;
  version?: string;
  environment?: string;
  checks?: Record<string, HealthCheck | undefined>;
}

/** What one poll left: the body (or none), and whether the API answered at all. */
export interface HealthPoll {
  body: HealthBody | null;
  reachable: boolean;
  at: Date;
}

const verdictOf = (status: string | undefined): Verdict =>
  status === "ok" ? "ok" : status === "warning" ? "warn" : status ? "down" : "unknown";

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/**
 * The readings, left to right: API (live), database, job queue, storage, last sync. Queue
 * links to the queue for an administrator; the API links to the Health page.
 */
export function statusItems(
  poll: HealthPoll | null,
  options: {
    admin: boolean;
    locale: string;
    t: (key: string, vars?: Record<string, unknown>) => string;
  }
): StatusBarItem[] {
  const { admin, locale, t } = options;
  if (!poll) {
    return [{ id: "api", label: t("statusLine.api"), status: "unknown", live: true }];
  }
  const { body, reachable } = poll;
  const checks = body?.checks ?? {};
  const items: StatusBarItem[] = [
    {
      id: "api",
      label: t("statusLine.api"),
      status: !reachable ? "down" : body?.status === "ok" ? "ok" : "warn",
      live: true,
      href: admin ? "/health" : undefined,
    },
  ];
  if (!reachable) return items;

  const db = checks.database;
  if (db) {
    const ms = String(db.details?.responseTime ?? "").replace(/ms$/, "");
    items.push({
      id: "database",
      label: t("statusLine.database"),
      status: verdictOf(db.status),
      value:
        ms && !Number.isNaN(Number(ms)) ? `${Number(ms).toLocaleString(locale)} ms` : undefined,
    });
  }

  const queue = checks.queue;
  if (queue) {
    const waiting = num(queue.details?.waiting);
    const dead = num(queue.details?.dead);
    items.push({
      id: "queue",
      label: t("statusLine.queue"),
      status: verdictOf(queue.status),
      value:
        dead && dead > 0
          ? t("statusLine.queueDead", { n: dead.toLocaleString(locale) })
          : waiting !== null
            ? t("statusLine.queueWaiting", { n: waiting.toLocaleString(locale) })
            : undefined,
      href: admin ? "/activity?tab=queue" : undefined,
    });
  }

  const storage = checks.storage;
  if (storage) {
    items.push({
      id: "storage",
      label: t("statusLine.storage"),
      status: verdictOf(storage.status),
    });
  }

  items.push({
    id: "sync",
    label: t("statusLine.synced"),
    value: new Intl.DateTimeFormat(locale, { timeStyle: "medium" }).format(poll.at),
  });
  return items;
}

/** "production · 0.9.0-beta", or just the version for a caller who gets no environment. */
export function environmentLine(body: HealthBody | null | undefined): string {
  return [body?.environment, body?.version].filter(Boolean).join(" · ");
}
