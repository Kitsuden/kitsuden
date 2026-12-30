/**
 * Mounting a kon that was not on disk at startup (docs/kons/one-click-install.md#mounting-without-a-restart)
 * ============================================================================
 *
 * Hono freezes its route table on the first request, and `deferred-kons.ts` can only reserve the
 * mounts of kons that were on disk at startup. A kon installed from the panel arrives later, so
 * this registers ONE generic route, `ALL /api/*`, as the very last route of the API (index.ts,
 * right before `app.notFound`). Hono reaches it only for a request no earlier route answered:
 *
 *   · the path is under the mount of a kon installed here → the request goes to that kon;
 *   · it is not                                             → `c.notFound()`: the same 404 (with
 *                                                             the same suggestions) as before.
 *
 * Each kon runs inside a small Hono "shell" built when it is mounted: being a new app, middleware
 * can still be added to it. So, unlike a deferred kon, a kon installed from the panel has its
 * declared RATE LIMITS from its first request, plus the same RLS transaction and the identity the
 * API already resolved (`withHostContext`). Its gates and own body limits go in through
 * `registerKonHttp`, which the pipeline reads on every request.
 *
 * Other replicas hear of an install through `NOTIFY kitsuden_kons` and, if that connection is
 * down, through a poll: each one unpacks, verifies and mounts the kon on its own.
 *
 * What stays: Bun cannot unload a module. Removing a kon takes it out of this table at once, but
 * its code stays in memory until the next restart.
 */
import type { Hono } from "hono";

import { db } from "../db";

import {
  buildKonRouter,
  isKonActive,
  rememberHotKonDefinition,
  setHotMountedLookup,
  withErrorTranslator,
} from "./deferred-kons";
import { envForTheKon, withHostContext } from "./host-context";
import { forgetKonHttp, registerKonHttp } from "./kon-http";
import {
  konDependenciesOf,
  mountProblem,
  plannedMount,
  restartReason,
} from "./kon-registry/checks";
import { mountedKons, unregisterKonRouter } from "./kon-routes";
import { runAsKon } from "./queue-kon-access";
import { withoutLiveRequest } from "./requester";

interface HotKon {
  id: string;
  mount: string;
  shell: Hono;
}

/** Mounted here, by mount path. */
const byMount = new Map<string, HotKon>();
/** Installed but not mountable on this replica (verification, import or mount failed), by kon. */
const unavailable = new Map<string, { mount: string; reason: string }>();

/**
 * Installed and switched on, but mounted at the next restart: a kon whose kon.json claims names
 * settled across all kons at startup, and the kons that need it. By kon.
 */
const waiting = new Map<string, { mount: string; reason: string }>();

/** Is this kon installed but waiting for a restart to answer? */
export function waitsForRestart(konId: string): string | null {
  return waiting.get(konId)?.reason ?? null;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- any app: its variables are not ours
let app: Hono<any> | null = null;

/** The routes and mounts already served, for the plan's collision check. */
export function takenRoutes(): string[] {
  const routes = app
    ? (app as unknown as { routes: { path: string; method: string }[] }).routes
        .filter((r) => r.method !== "ALL" || !/^\/api\/?\*?$/.test(r.path))
        .map((r) => r.path)
    : [];
  return [...routes, ...mountedKons().map((k) => k.mountPath), ...byMount.keys()];
}

export function isHotMounted(konId: string): boolean {
  const bare = konId.replace(/^kon-/, "");
  for (const k of byMount.values()) if (k.id.replace(/^kon-/, "") === bare) return true;
  return false;
}

/** The kon serving this path: the longest mount that is the path or one of its parents. */
function match(
  path: string
): HotKon | { id: string; mount: string; reason: string; restart?: true } | null {
  let best: HotKon | null = null;
  for (const [mount, kon] of byMount) {
    if (
      (path === mount || path.startsWith(`${mount}/`)) &&
      (!best || mount.length > best.mount.length)
    )
      best = kon;
  }
  if (best) return best;
  for (const [id, u] of unavailable) {
    if (path === u.mount || path.startsWith(`${u.mount}/`)) return { id, ...u };
  }
  for (const [id, w] of waiting) {
    if (path === w.mount || path.startsWith(`${w.mount}/`)) return { id, ...w, restart: true };
  }
  return null;
}

type DispatchContext = {
  req: { raw: Request; path: string };
  env?: unknown;
  get: (key: string) => unknown;
  json: (body: unknown, status?: number) => Response;
  notFound: () => Response | Promise<Response>;
};

/** The handler of the catch-all route. Exported for tests. */
export async function dispatchHotKon(c: DispatchContext): Promise<Response> {
  const hit = match(c.req.path);
  if (!hit) return c.notFound();
  if ("reason" in hit && hit.restart) {
    // Not a 404 either: the kon is installed, and a restart is all it waits for.
    return c.json(
      {
        error: "Kon starts at the next restart",
        code: "KITSUDEN_E_UNAVAILABLE",
        reason: "kon_waits_for_restart",
        message: `'${hit.id}' is installed and switched on, and starts answering when the API next restarts: ${hit.reason}.`,
        hint: "Restart the API (a rolling restart is enough).",
        kon: hit.id,
      },
      503
    );
  }
  if ("reason" in hit) {
    // Not a 404: the route exists on the other replicas, this one could not mount it.
    return c.json(
      {
        error: "Kon unavailable on this server",
        message: `'${hit.id}' is installed but this server could not mount it: ${hit.reason}`,
        kon: hit.id,
      },
      503
    );
  }
  if (!(await isKonActive(hit.id))) {
    return c.json(
      {
        error: "Kon not activated",
        message: `'${hit.id}' is installed but not activated. Activate it from Kons in the panel.`,
        kon: hit.id,
      },
      404
    );
  }
  return runAsKon(hit.id, () =>
    hit.shell.fetch(
      c.req.raw,
      envForTheKon(c.env, (k) => c.get(k))
    )
  );
}

/**
 * Registers the catch-all. Call it once, after every other route of the API (core and kons).
 * Returns the app for chaining in tests.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- any app: its variables are not ours
export function registerHotKonDispatcher<T extends Hono<any>>(theApp: T): T {
  app = theApp;
  setHotMountedLookup(isHotMounted);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  theApp.all("/api/*", dispatchHotKon as any);
  return theApp;
}

export interface MountResult {
  mounted: boolean;
  mount: string;
  reason?: string;
  /** Not a failure: the kon is mounted by the next restart (see `waiting`). */
  waitsForRestart?: true;
}

/**
 * Imports the kon from its (verified) folder and puts it in the table. Its code runs here for the
 * first time: only after a human approved and the install committed.
 */
export async function mountHotKon(
  id: string,
  dir: string,
  manifest: Record<string, unknown> | null
): Promise<MountResult> {
  const mount = plannedMount(id, manifest);
  if (byMount.get(mount)?.id === id) return { mounted: true, mount };
  // Before anything of the kon is imported: its claims are settled at startup, so it is not
  // mounted now. A kon that needs one that waits would find it missing, so it waits too.
  const waitsOn = konDependenciesOf(manifest).find((dep) => waiting.has(dep));
  const wait =
    restartReason(manifest) ??
    (waitsOn ? `it needs ${waitsOn}, which is mounted at the next restart` : null);
  if (wait) {
    waiting.set(id, { mount, reason: wait });
    unavailable.delete(id);
    return { mounted: false, mount, reason: wait, waitsForRestart: true };
  }
  const fail = (reason: string): MountResult => {
    unavailable.set(id, { mount, reason });
    return { mounted: false, mount, reason };
  };
  const clash = mountProblem(
    id,
    mount,
    takenRoutes().filter((r) => r !== mount)
  );
  if (clash) return fail(clash);
  try {
    registerKonHttp(id, [mount], manifest?.http);
  } catch (err) {
    return fail((err as Error).message);
  }
  try {
    // Its startup is nobody's, whoever's request mounted it (lib/requester.ts).
    const built = await withoutLiveRequest(() =>
      buildKonRouter(
        { id, path: dir, mountRoutes: [mount], manifestEvents: manifest?.events },
        { expectedMount: mount }
      )
    );
    if (!built.router) {
      forgetKonHttp(id);
      unavailable.delete(id);
      return { mounted: false, mount, reason: "the kon exposes no API routes" };
    }
    const { Hono: HonoApp } = await import("hono");
    const { withTransactionalRLS } = await import("../middleware/transactional-rls");
    const { applyRateLimitRules } = await import("./module-loader");
    const inner = new HonoApp();
    // The same RLS transaction as a kon mounted at startup: `ctx.db.instance` resolves to it.
    inner.use("*", withTransactionalRLS() as never);
    // Its own limits, from the first request: the shell is a new app, so middleware still goes in.
    applyRateLimitRules(inner, id, [...(built.definition?.rateLimits ?? [])], mount);
    inner.route(mount, built.router);
    const shell = withErrorTranslator(withHostContext(inner as unknown as Hono), id);
    byMount.set(mount, { id, mount, shell });
    unavailable.delete(id);
    if (built.definition) rememberHotKonDefinition(id, built.definition);
    forgetPanelRegistry();
    return { mounted: true, mount };
  } catch (err) {
    forgetKonHttp(id);
    return fail(err instanceof Error ? err.message : String(err));
  }
}

/** Marks a kon installed but not mountable here (its package failed verification on this replica). */
export function markHotKonUnavailable(id: string, mount: string, reason: string): void {
  unavailable.set(id, { mount, reason });
}

/** Takes a kon out of the table (its code stays in memory until a restart). */
export function unmountHotKon(id: string): void {
  for (const [mount, kon] of byMount) if (kon.id === id) byMount.delete(mount);
  unavailable.delete(id);
  waiting.delete(id);
  forgetKonHttp(id);
  unregisterKonRouter(id);
  forgetPanelRegistry();
}

/**
 * The panel lists each kon's views and tables from cached scans (services/admin-registry.ts and
 * services/scanner.ts). A kon mounted or taken out here changes that list: without this its screens
 * showed up only after both caches expired or a restart. Imported lazily: they read the kon tree.
 */
function forgetPanelRegistry(): void {
  // Both caches: the registry is built from the package scan, which keeps its own for 30 s.
  void Promise.all([import("../services/scanner"), import("../services/admin-registry")])
    .then(([scanner, registry]) => {
      scanner.clearPackageScanCache();
      registry.clearAdminRegistryCache();
    })
    .catch(() => {});
}

/** For tests. */
export function forgetHotKons(): void {
  byMount.clear();
  unavailable.clear();
  waiting.clear();
  registryAtStart = null;
  app = null;
}

// ── Other replicas ──────────────────────────────────────────────────────────

export const KONS_CHANNEL = "kitsuden_kons";
const POLL_MS = 30_000;
let syncing: Promise<void> | null = null;
let timer: ReturnType<typeof setInterval> | null = null;

/** Tells every replica that the panel installed or removed a kon. */
export async function announceKonChange(
  action: "installed" | "removed",
  konId: string
): Promise<void> {
  const { sql } = await import("drizzle-orm");
  try {
    await db.execute(
      sql`SELECT pg_notify(${KONS_CHANNEL}, ${JSON.stringify({ action, kon: konId })})`
    );
  } catch {
    // lite mode / no LISTEN: the poll catches up
  }
}

/**
 * Brings this replica in line with the database: unpacks and mounts what was installed elsewhere,
 * takes out what was removed. Kons this process loaded or reserved at startup are left to the
 * loader and `deferred-kons.ts`.
 */
/** The registry kons installed when this process first synced (the ones loaded at startup). */
let registryAtStart: Set<string> | null = null;

export async function syncHotKons(): Promise<void> {
  if (syncing) return syncing;
  syncing = (async () => {
    const { registryKonRows, storedPackage } = await import("./kon-registry/store");
    const { materialize, materializeRegistryKons } = await import("./kon-registry/materialize");
    const { getLoadReport } = await import("./module-loader");
    const { konRespondsWithoutRestart } = await import("./deferred-kons");
    let rows: Awaited<ReturnType<typeof registryKonRows>>;
    try {
      rows = (await registryKonRows()).filter((r) => r.enabled);
    } catch {
      return;
    }
    const installed = new Set(rows.map((r) => r.konId));
    for (const kon of [...byMount.values()]) if (!installed.has(kon.id)) unmountHotKon(kon.id);
    for (const id of [...waiting.keys()]) if (!installed.has(id)) unmountHotKon(id);
    // Removed on another replica: a kon this process loaded at startup keeps its routes until a
    // restart, so its gate is told to answer "removed".
    const { markKonRemoved, invalidateKonActivation } = await import("./kon-activation");
    if (registryAtStart === null) registryAtStart = new Set(installed);
    for (const id of registryAtStart) markKonRemoved(id, !installed.has(id));
    invalidateKonActivation();
    const startup = new Set(getLoadReport().loaded.map((k) => k.replace(/^kon-/, "")));
    let changed = false;
    for (const row of rows) {
      if (isHotMounted(row.konId) || unavailable.has(row.konId) || waiting.has(row.konId)) continue;
      if (startup.has(row.konId.replace(/^kon-/, "")) || konRespondsWithoutRestart(row.konId))
        continue;
      const manifest = await readRawManifestOf(row.konId);
      try {
        const pkg = row.sha256 ? await storedPackage(row.sha256) : null;
        if (!pkg) throw new Error("its package is missing from the database");
        const dir = materialize(pkg, row.manifest);
        changed = true;
        await mountHotKon(row.konId, dir, manifest ?? (await readRawManifestAt(dir)));
      } catch (err) {
        markHotKonUnavailable(row.konId, plannedMount(row.konId, manifest), (err as Error).message);
      }
    }
    if (changed) await materializeRegistryKons();
  })().finally(() => {
    syncing = null;
  });
  return syncing;
}

async function readRawManifestAt(dir: string): Promise<Record<string, unknown> | null> {
  const { readManifestSync } = await import("./installed-kons");
  return readManifestSync(dir) as Record<string, unknown> | null;
}

async function readRawManifestOf(konId: string): Promise<Record<string, unknown> | null> {
  const { konDir } = await import("./kon-registry/places");
  try {
    return await readRawManifestAt(konDir(konId));
  } catch {
    return null;
  }
}

/** Listens for installs on other replicas and polls as a fallback. Idempotent. */
export async function startHotKonSync(): Promise<void> {
  if (timer) return;
  try {
    const { registryKonRows } = await import("./kon-registry/store");
    registryAtStart = new Set(
      (await registryKonRows()).filter((r) => r.enabled).map((r) => r.konId)
    );
  } catch {
    // no database yet: the first sync takes the snapshot
  }
  timer = setInterval(() => void syncHotKons().catch(() => {}), POLL_MS);
  (timer as { unref?: () => void }).unref?.();
  try {
    const { listen } = await import("./postgres-listen");
    await listen(KONS_CHANNEL, () => void syncHotKons().catch(() => {}));
  } catch {
    // no LISTEN connection: the poll is enough
  }
}

export function stopHotKonSync(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
