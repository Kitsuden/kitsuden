/**
 * Kitsuden - Hono API Server v0.9.5-beta (Actions Unification)
 *
 * Runtime: Bun + Hono
 * Auth: Better-Auth (cookie sessions)
 * Queue: Postgres (transactional outbox + SKIP LOCKED; lib/queue.ts)
 * Real-time: WebSocket + Pub/Sub (Valkey optional; without it, LISTEN/NOTIFY)
 * Actions: Unified Workers + Webhooks + Agents engine
 *
 * 3-Tier Architecture:
 *   - ENGINE (Tier 1): Auth, DB, Actions — always active (packages/engine/)
 *   - CORE   (Tier 2): Data Sets, Media, Connectors — switchable (packages/core/)
 *   - KONS (Tier 3): Business modules — loaded via module-loader (packages/kons/)
 *
 *   - actions table replaces kitsuden_functions + webhooks
 *   - ActionEngine handles all automation types
 *   - Legacy APIs maintained for backward compatibility
 */

import {
  initActions,
  initializeKons,
  defineAction,
  initKitsudenBrain,
  mail,
  messageOf,
  noteApprovedProposal,
} from "@kitsuden/engine";
import type { ServerWebSocket } from "bun";
import { eq, count, sql } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import { Hono } from "hono";
import type { Context } from "hono";
import { cors } from "hono/cors";
import { logger as honoLogger } from "hono/logger";
import { secureHeaders } from "hono/secure-headers";
import { timing } from "hono/timing";

// ── Configuration ──
import { registerMountedOperations } from "../../../packages/engine/src/operations";
import { staticConfig as kitsudenConfig } from "../kitsuden.config";

import { db } from "./db";
import {
  authUsers as user,
  siteSettings,
  apiKeys,
  media as mediaTable,
  dataSets as dataSetsTable,
} from "./db/schema-core";
import { initActionsEngine } from "./lib/actions";
import { adminMfaGate } from "./lib/admin-mfa";
import { agentActivityBlocks, startAgentActivity } from "./lib/agent-activity";
import { agentGuideResponse } from "./lib/agent-guide";
import { agentQuotas } from "./lib/agent-quotas";
import {
  startProposalSweep,
  internalExecutionOf,
  executionAlreadyBilled,
  setApprovalsApp,
  approvalGate,
  directEvidence,
  agentUser,
} from "./lib/approvals";
import { auth } from "./lib/auth";
import { bodyLimit } from "./lib/body-limit";
import { clientIp } from "./lib/client-ip";
import { config, features, corsConfig } from "./lib/config";
import { startConnectionsWorker, stopConnectionsWorker } from "./lib/connections";
import { incompleteCorsWarning, allowedOrigin, sameOrigin } from "./lib/cors-origins";
import { registerCriticalFeatures } from "./lib/critical-features";
import { initCronScheduler, stopAllCronJobs } from "./lib/cron-scheduler";
import { availableKon } from "./lib/deferred-kons";
import { ensureDerivative, isResizable, requestedWidth } from "./lib/derivatives";
import { inProduction } from "./lib/environment";
import { toErrorEnvelope } from "./lib/errors";
import { startExternalMcpSweep, stopExternalMcpSweep } from "./lib/external-mcp-sweep";
import { fileBody, file } from "./lib/file";
import {
  adminExists,
  announceSetupTokenAtBoot,
  createFirstAdmin,
  ensureSetupToken,
  setupTokenRequired,
  signUpRefused,
} from "./lib/first-run";
import { initFunctionDispatcher } from "./lib/function-dispatcher";
import { defaultStores } from "./lib/idempotency-stores";
import { canSuggest, konRoutes, suggestRoutes } from "./lib/kon-routes";
import { startKonSchedules, stopKonSchedules } from "./lib/kon-schedules";
import { startKonWorkers, stopKonWorkers } from "./lib/kon-workers";
import { listenHost } from "./lib/listen-host";
import { logger } from "./lib/logger";
import { configureModelEmbeddings } from "./lib/model-embeddings";
import { loadModules, createKonContext, getLoadReport, mountKonRls } from "./lib/module-loader";
import { startOAuthSweep } from "./lib/oauth/service";
import { poolExhaustedTo503 } from "./lib/pool-exhausted";
import { activateMiddlewareProfile } from "./lib/profile-middleware";
import { startWatchesSweep } from "./lib/promotion";
import { setupWorkers, emailQueue, queueStatus, shutdownQueues } from "./lib/queue";
import { realtimeManager, type WSClientData } from "./lib/realtime";
import { wireRealtimeAuthorization, bridgeEventsToRealtime } from "./lib/realtime-wiring";
import { startReleaseScheduler } from "./lib/releases";
import { endLiveRequest, markLiveRequest } from "./lib/requester";
import { verifyRlsConnection } from "./lib/rls-connection-guard";
import { accessLineWithoutSecrets, logPath } from "./lib/route-for-log";
import { setHttpStop, shutDown, shutdownTimeoutMs } from "./lib/shutdown";
import { sitePublicUrl } from "./lib/site-settings";
import {
  BASE_URL_LOCAL,
  MEDIA_CSP,
  mediaCache,
  checkStorage,
  localPathOf,
  usesS3,
  isPrivateKey,
  verifySignedUrl,
} from "./lib/store";
import { toonMiddleware } from "./lib/toon";
import { toonProtocolMiddleware } from "./lib/toon-protocol";
import { startTraces, stopTraces, requestTraces } from "./lib/traces";
import { closeValkey, valkeyConfigured } from "./lib/valkey";
import { registerSystemMails } from "./mail/system-mails";
import {
  requireAdminRole,
  requireStaff,
  adminGate,
  agentDenials,
  ADMIN_ONLY_ROUTES,
  EARLY_ADMIN_ONLY_ROUTES,
} from "./middleware/auth-guard";
import { errorsWithoutDetail } from "./middleware/errors-without-detail";
import { idempotency } from "./middleware/idempotency";
import { httpProblems } from "./middleware/problems-http";
import { requestContextMiddleware, accessLogAndMetrics } from "./middleware/telemetry";
import { withTransactionalRLS } from "./middleware/transactional-rls";
import { enrichUserContext } from "./middleware/user-context";
import { requireOriginOnWrites } from "./middleware/write-origin";
import { ACCOUNT_DELETION_ROUTE, accountDeletionRoutes } from "./routes/account-deletion";
import { actionsRoutes } from "./routes/actions";
import { adminRegistryRoutes } from "./routes/admin-registry";
import { systemAdminRoutes } from "./routes/admin-system";
import { agentDecisionsRoutes } from "./routes/agent-decisions";
import agentMemoryRoutes from "./routes/agent-memory";
import { agentNotificationsRoutes } from "./routes/agent-notifications";
import { agentPermissionsRoutes } from "./routes/agent-permissions";
import agentPlaygroundRoutes from "./routes/agent-playground";
import { agentScoresRoutes } from "./routes/agent-scores";
import { AGENT_TOKEN_ROUTE, agentTokenRoutes } from "./routes/agent-token";
import agentRoutes from "./routes/agents";
import {
  ANALYTICS_KON,
  ANALYTICS_ROUTE,
  analyticsOperations,
  analyticsRoutes,
} from "./routes/analytics";
import { apiKeysRoutes } from "./routes/api-keys";
import { approvalsRoutes, proposalsRoutes } from "./routes/approvals";
import { AUDIT_CHAIN_ROUTE, auditChainRoutes } from "./routes/audit-chain";
import {
  AUTOMATION_ROUTE,
  automationRoutes,
  SECRET_ACCESS_ROUTE,
  secretAccessRoutes,
} from "./routes/automation";
import { brainRoutes } from "./routes/brain";
import {
  brainMemoryRoutes,
  memoryOperations,
  MEMORY_KON,
  MEMORY_ROUTE,
} from "./routes/brain-memory";
import { codeGraphRoutes } from "./routes/code-graph";
import { codegenRoutes } from "./routes/codegen";
import {
  CONNECTIONS_KON,
  CONNECTIONS_ROUTE,
  connectionsKon,
  connectionsRoutes,
} from "./routes/connections";
import { settingsRoutes, dataSetsRoutes as dataSetsLiteRoutes } from "./routes/crud";
import { explorerRoutes } from "./routes/data-explorer";
import dataSourcesRoutes from "./routes/data-sources";
import { docsRoutes } from "./routes/docs";
import { dynamicDocsRouter } from "./routes/docs-dynamic";
import { functionsRoutes } from "./routes/functions";
import { graphqlRoutes, invalidateGraphQLCache } from "./routes/graphql";
import { healthRoutes } from "./routes/health";
import { INBOUND_WEBHOOKS_ROUTE, inboundWebhookRoutes } from "./routes/inbound-webhooks";
import { inlineRelationsRoutes } from "./routes/inline-relations";
import konAssetsRoutes from "./routes/kon-assets";
import { konConfigRoutes } from "./routes/kon-config";
import { KON_REGISTRY_ROUTE, konRegistryRoutes } from "./routes/kon-registry";
import { mailRoutes } from "./routes/mail";
import { mcpRoutes } from "./routes/mcp";
import {
  EXTERNAL_MCP_OAUTH_ROUTE,
  EXTERNAL_MCP_ROUTE,
  externalMcpOAuthRoutes,
  externalMcpRoutes,
} from "./routes/mcp-servers";
import { modelsRoutes, MODELS_ROUTE } from "./routes/models";
import { modulesRoutes } from "./routes/modules";
import { oauthCors, mcpChallenge, oauthRoutes } from "./routes/oauth";
import { oauthPanelRoutes } from "./routes/oauth-panel";
import {
  PROMOTION_KON,
  PROMOTION_ROUTE,
  ADMIN_PROMOTION_ROUTE,
  promotionOperations,
  promotionAdminRoutes,
  promotionRoutes,
} from "./routes/promotion";
import { queueRoutes } from "./routes/queue";
import {
  recordHistoryRoutes,
  RECORD_HISTORY_ROUTE,
  startRecordHistorySweep,
} from "./routes/record-history";
import { RELEASES_ROUTE, releaseRoutes } from "./routes/releases";
import { REPORTS_KON, REPORTS_ROUTE, reportOperations, reportsRoutes } from "./routes/reports";
import { runsRoutes } from "./routes/runs";
import { schemaIntrospectionRoutes } from "./routes/schema-introspection";
import { systemRoutes } from "./routes/system";
import { systemMapRoutes } from "./routes/system-map";
import { teamKonsRoutes } from "./routes/team-kons";
import { tracesRoutes } from "./routes/traces";
// ── A1: problem+json errors and Idempotency-Key (own block) ──

// ── Feature Flags ──

// ── Core Layer Routes (Tier 2) — Imported through packages/core/ ──
// NOTE: media-library and data-sets have been migrated to kons
// Legacy core imports removed — now provided by kons

// ── Engine Routes (Tier 1) — Always-on infrastructure ──
import { setKonAvailability, versionRoutes } from "./routes/version";
import { rpcSurface } from "./rpc";
import { startAgentAuditSweep } from "./services/agent-audit";
import {
  agentCredentialFromHeader,
  authenticateAgent,
  DPOP_CHALLENGE,
  DPOP_FAILURE_CODE,
  dpopRequestOf,
  rememberRequestAuthentication,
} from "./services/agent-auth";
import type { AgentAuthContext } from "./services/agent-auth";
import { initAgentTelemetry } from "./services/agent-telemetry";
import { loadSecretsIntoEnv } from "./services/secrets";

// ── Module Loader ──

// ── Actions Layer Integration (Tier 1 DX) ──

// ── Typed Hono app ──
const app = new Hono<{
  Variables: {
    user: typeof auth.$Infer.Session.user | null;
    session: typeof auth.$Infer.Session.session | null;
    requestId: string;
    agent?: AgentAuthContext;
    userRoleIds?: string[];
    userDepartmentId?: string | null;
    clientIp?: string;
  };
}>();

// Only for measuring (scripts/bench): with KITSUDEN_PROFILE_MIDDLEWARE=<file>
// each `app.use` is wrapped to record its own time. Off = nothing.
activateMiddlewareProfile(app);

// ══════════════════════════════════════════════
// ⚙️ GLOBAL MIDDLEWARE
// ══════════════════════════════════════════════

// OAuth for MCP (docs/agents/oauth.md): the PUBLIC OAuth endpoints
// (metadata, registration, token, revocation) with open CORS and no cookies, and
// `WWW-Authenticate` on the 401/403s of /api/mcp. Before the global CORS and
// authentication, to wrap their responses.
app.use("*", oauthCors());
app.use("/api/mcp", mcpChallenge());
app.use("/api/mcp/*", mcpChallenge());

// CORS — MUST be first middleware to handle OPTIONS preflight
// before rate limiter or any other middleware can reject the request
app.use(
  "*",
  cors({
    // Only the fixed list: there are no longer wiki or esports subdomains (see cors-origins)
    origin: allowedOrigin(corsConfig.origins),
    allowMethods: corsConfig.methods,
    allowHeaders: corsConfig.headers,
    credentials: corsConfig.credentials,
    // Without this a browser on another origin cannot read them: a deprecated
    // operation's Deprecation/Sunset (docs/api-contract.md), when to retry after a 429,
    // and X-Has-More on the lists that answer a bare array (kon-esports).
    exposeHeaders: ["Deprecation", "Sunset", "Retry-After", "X-Has-More"],
  })
);

/**
 * And a warning is logged at startup if the public site is missing from the list.
 *
 * Without this, the failure is discovered when someone tries to comment: the site
 * loads, the API answers everything public, and only calls with
 * credentials blow up. Better one ugly line at startup.
 */
void sitePublicUrl()
  .then((url) => {
    const warning = incompleteCorsWarning(corsConfig.origins, url);
    // Nothing from ALLOWED_ORIGINS (not even its length): it comes from the environment,
    // which stays out of logs. The warning text is fixed.
    if (warning) logger.warn(`⚠️  ${warning}`);
  })
  .catch(() => {
    // Without a database it cannot be checked; startup continues
  });

// Trace context (W3C) + requestId — must go BEFORE everything so that
// AsyncLocalStorage is available in the rest of the pipeline (logs, metrics).
app.use("*", requestContextMiddleware());
// The client's address as clientIp() resolves it (TRUSTED_PROXY_HOPS), for kons:
// they cannot import lib/client-ip.ts, and reading `x-forwarded-for` or
// `cf-connecting-ip` themselves takes whatever the client wrote. Kons read
// `c.get("clientIp")` and store no address when it is missing (an older core).
app.use("/api/*", async (c, next) => {
  c.set("clientIp", clientIp(c));
  await next();
});
// ── A1: all /api/* errors as application/problem+json (RFC 9457) ──
// OUTSIDE the exhausted pool and errorsWithoutDetail: it shapes their
// responses without changing what is shown. See middleware/problems-http.ts.
app.use("*", httpProblems());
// Postgres pool exhausted → 503 + Retry-After (even if a kon catches it and
// answers 500 on its own). Outside errorsWithoutDetail and onError.
app.use("*", poolExhaustedTo503());

// In production, 5xx responses do not show their internal detail (SQL, paths, stack) to
// anyone who is not admin. See middleware/errors-without-detail.ts.
app.use("*", errorsWithoutDetail(inProduction));

// Bounded request body (10 MB; file uploads carry their own limit).
// See lib/body-limit.ts.
app.use("/api/*", bodyLimit());

// ═══════════════════════════════════════════════
// CRITICAL FEATURES - Rate limiting, search & observability
// Global Valkey-based rate limiting, search engine and observability
// routes are mounted together by registerCriticalFeatures. This is placed
// before public routes so the global /api/* rate limiter runs before the
// auth/session middleware and protects all API routes registered later.
// ═══════════════════════════════════════════════
// CSRF: a write authenticated with the cookie must come from one of our
// origins (ALLOWED_ORIGINS + better-auth's) or from the same host. See
// middleware/write-origin.ts. Before everything that answers without
// calling `next()` (`/api/system`, `/api/admin/system`, `/api/search`, the rate-limit
// admin): there is no session yet at this point, so it looks at the cookie itself.
const writeOrigins = [
  ...new Set([
    ...corsConfig.origins,
    ...((auth.options as { trustedOrigins?: unknown }).trustedOrigins instanceof Array
      ? (auth.options as { trustedOrigins: string[] }).trustedOrigins
      : []),
  ]),
];
app.use(
  "*",
  requireOriginOnWrites(() => writeOrigins)
);

// `KITSUDEN_ADMIN_MFA=required`: an admin session without a confirmed second
// factor reaches only better-auth (where it enrols) and the panel's public reads.
// Before every other gate, so no route mounted early escapes it. Off by default:
// one environment read. See lib/admin-mfa.ts.
app.use(
  "*",
  adminMfaGate((headers, fresh) =>
    auth.api.getSession({ headers, ...(fresh ? { query: { disableCookieCache: true } } : {}) })
  )
);

// Panel routes mounted BEFORE the global session middleware
// (observability under `/admin/*`, limits, search index, `/api/system`):
// admin only. See EARLY_ADMIN_ONLY_ROUTES in middleware/auth-guard.ts.
app.use("*", adminGate(EARLY_ADMIN_ONLY_ROUTES));

registerCriticalFeatures(app);

// ═══════════════════════════════════════════════
// STRUCTURED ACCESS LOG + SLI METRICS
// Measures every request (status + latency → MetricsRegistry) and emits a
// structured access log already correlated with trace_id/span_id. See middleware/telemetry.ts.
// ═══════════════════════════════════════════════
app.use("*", accessLogAndMetrics());
// The "glass box": one trace per request in Postgres,
// in batches and with reads sampled. See lib/traces.ts.
app.use("*", requestTraces());
// An agent's write that the owner filter or RLS set aside → `agents:activity` (lib/agent-activity.ts).
app.use("*", agentActivityBlocks());
startTraces();

// ═══════════════════════════════════════════════
// DYNAMIC CORS - Configurable via env
// ═══════════════════════════════════════════════
// No tokens in the log: `GET /api/auth/reset-password/<token>` carries the
// secret in the path (see lib/route-for-log.ts).
app.use(
  "*",
  honoLogger((line: string, ...rest: string[]) =>
    console.log(accessLineWithoutSecrets(line), ...rest)
  )
);
app.use("*", timing());
/**
 * Security headers, with ONE exception: `/media`.
 *
 * `secureHeaders()` sets `Cross-Origin-Resource-Policy:
 * same-origin` by default, which is right for the API —its responses must not be
 * readable from another website— and WRONG for `/media`, which is public
 * content meant to be embedded by the public sites from their own
 * domain. With `same-origin`, the browser downloaded the image, received it
 * whole with a 200… and refused to paint it. No error appeared on the
 * page: just a blank gap.
 *
 * It happened when hosting card images in-house: the first five game sites
 * moved to `/media` were left without a single visible image. It also
 * explains any image uploaded from the panel that did not show up on
 * the public sites.
 *
 * It is not enough to set the header on the `/media` route: `secureHeaders`
 * writes its own AFTER the handler and would overwrite it. That is why the
 * configuration is chosen beforehand, by route.
 */
const safeHeaders = secureHeaders();
const mediaHeaders = secureHeaders({ crossOriginResourcePolicy: "cross-origin" });
/**
 * A kon's public embed scripts (`/api/<kon>/public/…/*.js`: kon-assistant's and kon-koe's chat widgets) are
 * loaded with a plain `<script src>` from the sites that embed them. Under `same-origin` the browser
 * fetched the script and refused to run it. They carry no data, only code anyone may read.
 */
const PUBLIC_KON_SCRIPT = /^\/api\/[a-z0-9-]+\/public\/[A-Za-z0-9_/.-]*\.js$/;
app.use("*", async (c, next) => {
  if (c.req.path.startsWith(`${BASE_URL_LOCAL}/`)) return mediaHeaders(c, next);
  if (!PUBLIC_KON_SCRIPT.test(c.req.path)) return safeHeaders(c, next);
  await mediaHeaders(c, next);
  // Only real JavaScript is relaxed: a kon's public route that answers JSON or HTML at a `.js`
  // path keeps `same-origin`.
  if (!/javascript/i.test(c.res.headers.get("content-type") ?? "")) {
    c.res.headers.set("Cross-Origin-Resource-Policy", "same-origin");
  }
});
app.use("/api/*", toonMiddleware());
app.use("/api/*", toonProtocolMiddleware());
// NOTE: CORS is mounted ABOVE (before rate limiter) to handle OPTIONS preflight correctly

// ══════════════════════════════════════════════
// 🔓 PUBLIC ROUTES (BEFORE AUTH)
// ══════════════════════════════════════════════

app.get("/api/system/init-check", async (c) => {
  try {
    const initialized = await adminExists();
    // A token can go missing while the API is up (the last admin was deleted).
    if (!initialized && setupTokenRequired()) ensureSetupToken();
    return c.json({ initialized, setupTokenRequired: !initialized && setupTokenRequired() });
  } catch (error: unknown) {
    // The detail goes to the log, not the body: this route is PUBLIC and prior to
    // authentication, and a Drizzle failure message carries the whole SQL
    // with table and column names.
    logger.error({ err: error }, "[init-check] failed checking users");
    return c.json({ initialized: true, setupTokenRequired: false });
  }
});

app.post("/api/system/setup", async (c) => {
  try {
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;

    /**
     * Admin AND verified.
     *
     * With email verification mandatory, SetupView does `signIn` right
     * after: without marking `emailVerified` here, whoever installs the platform
     * would be locked out of their own instance in the first second, waiting for an
     * email that on a freshly made installation there is no way to send yet.
     *
     * Marking it widens nothing: whoever gets here has the token from the log and there is
     * no administrator, so they are the one setting up the installation.
     */
    const outcome = await createFirstAdmin(
      body,
      async (tx, userId) => {
        await tx
          .update(user)
          .set({ role: "admin", emailVerified: true })
          .where(eq(user.id, userId));
      },
      c.req.raw
    );
    if (!outcome.ok) return c.json({ error: outcome.error, code: outcome.code }, outcome.status);
    const { name, email } = outcome.user;
    console.log(`[setup] User ${email} promoted to admin`);

    const [settings] = await db.select().from(siteSettings).limit(1);
    if (!settings) {
      await db.insert(siteSettings).values({ siteName: "Kitsuden CMS" });
    }

    try {
      await emailQueue.add("system.welcome", { to: email, name } as any);
    } catch {}

    return c.json({ success: true, user: outcome.user });
  } catch (e: unknown) {
    // Same as init-check: public and no auth. It returned `e.message`, which on a
    // query failure is the full SQL PLUS the parameters — that is, the
    // schema and the email that had just been submitted, to whoever called.
    logger.error({ err: e }, "[setup] failed creating the first administrator");
    return c.json({ error: "Setup failed" }, 500);
  }
});

app.route("/api/system", systemRoutes);

// ── System: users and schema status ─────────────────────────────────────────
//
// What the PLATFORM administers and not a kon. It fills the gap left by the
// generic table viewer when it was retired: users and migration status
// belong to no kon and had no screen anywhere.
//
// Everything requires the `admin` role. See `routes/admin-system.ts`.
app.use("/api/admin/system", requireAdminRole);
app.use("/api/admin/system/*", requireAdminRole);
app.route("/api/admin/system", systemAdminRoutes);
// The path it had before (`/api/sistema`, Spanish); kept so existing clients keep working.
app.use("/api/sistema", requireAdminRole);
app.use("/api/sistema/*", requireAdminRole);

// ══════════════════════════════════════════════
// 🔐 AUTH & SESSION (Including Agent NHI)
// ══════════════════════════════════════════════

import { createHash } from "crypto";

/** Retirement of `kitsuden_sk_*` keys (announced in the `Sunset` header). */
const LEGACY_KEYS_END = Date.UTC(2026, 7, 1);

// Extend Hono context types - agent is now defined in app Variables type above

app.use("*", async (c, next) => {
  // An APPROVED proposal is executed by re-entering the app with
  // the agent identity set by the process itself in `env` (there is no
  // clear key to forward). It cannot be forged from the network: Bun only
  // passes `{ ip }`. See lib/approvals.ts.
  const internal = internalExecutionOf(c);
  if (internal) {
    c.set("agent", internal.agent);
    c.set("user", agentUser(internal.agent) as never);
    c.set("session", null);
    // What it writes goes into the record history with the proposal and who approved it.
    noteApprovedProposal(internal.approval);
    return next();
  }

  // Skip session extraction for Better-Auth endpoints to avoid conflicts
  if (c.req.path.startsWith("/api/auth/")) {
    return next();
  }

  const authHeader = c.req.header("Authorization");

  // 1. AGENT AUTH (NHI - Non-Human Identity) - NEW SYSTEM
  // Format: Bearer kitsuden_agent_xxxxx (the legacy grm_agent_* no longer: see
  // ACCEPTED_API_KEY_PREFIXES en services/agent-auth).
  // OAuth for MCP (0055): also `kitsuden_oat_*`, which is only valid on /api/mcp.
  // Short-lived tokens (0086): `kitsuden_ast_*`. A DPoP-bound credential comes as
  // `Authorization: DPoP <token>` with a `DPoP` proof header (lib/dpop.ts).
  const agentCredential = agentCredentialFromHeader(authHeader);
  if (agentCredential) {
    const rawToken = agentCredential.token;

    const result = await authenticateAgent(rawToken, {
      // The real IP, not the raw header (spoofable)
      ipAddress: clientIp(c),
      userAgent: c.req.header("user-agent") || undefined,
      // The audience of an OAuth token (RFC 8707): checked against the path
      route: c.req.path,
      // Proof of possession (RFC 9449): required when the credential is bound
      dpop: dpopRequestOf(c.req, agentCredential.scheme),
    });

    if (result.success && result.context) {
      // `/api/mcp` reuses it instead of authenticating again (see agent-auth)
      rememberRequestAuthentication(c.req.raw, rawToken, result);
      // Set agent context
      c.set("agent", result.context);

      // Also set as user for compatibility with existing middleware
      c.set("user", {
        id: result.context.agentId,
        name: result.context.agentName,
        email: `agent@${result.context.agentId}.kitsuden.local`,
        image: null,
        role: "agent", // Not admin - granular permissions via scopes
        scopes: result.context.scopes,
        // Who signs what it creates (see @kitsuden/shared signer.ts)
        sponsor: result.context.sponsor ?? null,
      } as any);
      c.set("session", null);

      // Add rate limit headers
      c.header("X-Agent-Id", result.context.agentId);
      c.header("X-RateLimit-Limit", result.context.rateLimit.toString());

      return next();
    } else {
      // The key could not be CHECKED (the database did not answer: pool exhausted,
      // Postgres down): it still does not get in, but it is a retryable 503, not
      // a 401 telling the agent its key is not valid (measured with 200
      // connections, 2026-10-27).
      if (result.code === "AUTH_ERROR") {
        c.header("Retry-After", "5");
        return c.json(
          { error: "Authentication is temporarily unavailable", code: result.code },
          503
        );
      }
      if (result.code === DPOP_FAILURE_CODE) c.header("WWW-Authenticate", DPOP_CHALLENGE);
      return c.json(
        {
          error: result.error || "Agent authentication failed",
          code: result.code,
        },
        401
      );
    }
  }

  // 2. LEGACY Machine Auth (API Keys) - DEPRECATED
  // Migration: Use Agent NHI tokens (kitsuden_agent_*) instead.
  // Sunset date: 2026-08-01 — kitsuden_sk_* keys will stop working after this date.
  // The retirement date had passed and the code still accepted them — as a synthetic
  // ADMIN. Now it is enforced: 401 with the reason.
  if (authHeader?.startsWith("Bearer kitsuden_sk_") && Date.now() >= LEGACY_KEYS_END) {
    return c.json(
      {
        error: "Legacy API keys (kitsuden_sk_*) were retired on 2026-08-01",
        code: "LEGACY_KEY_RETIRED",
      },
      401
    );
  }
  if (authHeader?.startsWith("Bearer kitsuden_sk_")) {
    const rawToken = authHeader.replace("Bearer ", "").trim();
    const keyHash = createHash("sha256").update(rawToken).digest("hex");

    const [apiKey] = await db.select().from(apiKeys).where(eq(apiKeys.keyHash, keyHash)).limit(1);

    if (apiKey) {
      if (apiKey.expiresAt && apiKey.expiresAt < new Date()) {
        return c.json({ error: "API Key expired" }, 401);
      }

      // Update lastUsedAt asynchronously (fire and forget)
      db.update(apiKeys)
        .set({ lastUsedAt: new Date() })
        .where(eq(apiKeys.id, apiKey.id))
        .execute()
        .catch(() => {});

      // Deprecation warnings
      // Nothing from the key row goes to the log: its lastUsedAt (set above) shows in the
      // panel which legacy key is still in use.
      logger.warn(
        { path: logPath(c.req.path) },
        "[DEPRECATION] Legacy API key (kitsuden_sk_*) used. Migrate to Agent NHI (kitsuden_agent_*); the panel's API keys list shows which one by its last use."
      );
      c.header("Deprecation", "kitsuden_sk_*; kitsuden_agent_*");
      c.header("Sunset", "2026-08-01");

      // Inject synthetic Admin user
      c.set("user", {
        id: "machine-" + apiKey.id,
        name: apiKey.name,
        email: "machine@kitsuden.local",
        image: null,
        role: "admin",
      } as any);
      c.set("session", null);
      return next();
    }
  }

  // 3. Human Auth (Better-Auth Cookies)
  let s = await auth.api.getSession({ headers: c.req.raw.headers });
  // The session cookie caches the role for 5 minutes: a demoted admin kept what
  // its role opens on every route that trusts `user` (`/api/runs`, `/api/graph`,
  // the lite datasets). A privileged role is always read from the database.
  const cookieRole = (s?.user as { role?: string } | undefined)?.role;
  if (cookieRole === "admin" || cookieRole === "editor") {
    s = await auth.api.getSession({
      headers: c.req.raw.headers,
      query: { disableCookieCache: true },
    });
  }
  c.set("user", s?.user || null);
  c.set("session", s?.session || null);
  if (!s?.user) return next();
  // Only here: a person's own session. It lets a kon ask for a handle to them while the request
  // lasts (lib/requester.ts). No other way of authenticating may mark a request.
  markLiveRequest(s.user.id);
  try {
    await next();
  } finally {
    endLiveRequest();
  }
});

// Enrich user context with ACL fields (roles, department)
// Must run after auth middleware so that `user` is already populated
app.use("*", enrichUserContext);

// Panel surface (items, modules, functions, actions, explorer,
// GraphQL…): admin only. Before, any account —or none— was enough, and signup
// is open. See ADMIN_ONLY_ROUTES in middleware/auth-guard.ts.
// Per-agent quotas (minute, writes and daily budget; 429
// problem+json) and their `!pattern` denials, BEFORE the gates. See
// lib/agent-quotas.ts y docs/agents/permissions.md.
// What an approved proposal executes already paid its quota when it was proposed.
const quotas = agentQuotas();
// (Calls from the action sandbox DO pay: see executionAlreadyBilled.)
app.use("*", (c, next) => (executionAlreadyBilled(c) ? next() : quotas(c, next)));
app.use("*", agentDenials);
app.use("*", adminGate(ADMIN_ONLY_ROUTES));

// ── A1: Idempotency-Key on writes (POST/PUT/PATCH/DELETE of /api/*) ──
// After authentication (the key is per actor) and the gates; before the
// routes and kons. Valkey → fallback table → 503 (fail-closed). See
// middleware/idempotency.ts.
app.use(
  "/api/*",
  idempotency({
    stores: defaultStores,
    notify: (message, data) => logger.warn(data, message),
  })
);

// ── Human approval ──
// After idempotency (a retry with the same key gets the SAME
// proposal, the stored 202) and before the routes: the request of an agent
// that needs approval is not executed; it is held as a proposal (202). With everything
// off (the default) it queries nothing. See lib/approvals.ts and
// docs/agents/approvals.md.
app.use("/api/*", approvalGate());
// What is not held runs now: its `_evidence` (agent data ledger) stays with the row too.
app.use("/api/*", directEvidence());

// Without an administrator, an account created here would only lock the owner
// out of `/api/system/setup` or be taken for it. See lib/first-run.ts.
app.use("/api/auth/sign-up/*", async (c, next) => {
  if (await signUpRefused()) {
    return c.json(
      { error: "Create the first administrator before anyone signs up", code: "SETUP_REQUIRED" },
      403
    );
  }
  return next();
});

app.on(["POST", "GET"], "/api/auth/*", (c) => {
  // better-auth reads the client IP from this header only (lib/auth.ts): the address
  // clientIp() resolved with TRUSTED_PROXY_HOPS, never a value the client sent.
  const headers = new Headers(c.req.raw.headers);
  headers.set("x-kitsuden-client-ip", clientIp(c));
  return auth.handler(new Request(c.req.raw, { headers }));
});

// Files uploaded in local mode.
//
// They were stored —when they were stored— and nobody served them: `/uploads/...`
// returned 404, so each file's public URL pointed nowhere.
// With S3 it is not needed, because the bucket serves them.
if (!usesS3) {
  // The prefix comes from the configuration, not hand-written: it is the same string
  // used to build the URLs stored in the database.
  app.get(`${BASE_URL_LOCAL}/*`, async (c) => {
    const key = c.req.path.slice(BASE_URL_LOCAL.length + 1);
    // A private key (lib/store.ts) is served only with a valid, unexpired signature. 404, not 403: the
    // address of a private file says nothing to whoever does not hold the signature.
    let decoded = key;
    try {
      decoded = decodeURIComponent(key);
    } catch {
      return c.notFound();
    }
    const priv = isPrivateKey(decoded) || isPrivateKey(key);
    if (priv && !verifySignedUrl(decoded, c.req.query("exp"), c.req.query("sig")))
      return c.notFound();
    try {
      // `localPathOf` rejects any key that escapes the directory: without
      // that, `/uploads/../../etc/passwd` would be a valid path for `join`.
      // The decoded key is the one the signature covers (signedUrlOf percent-encodes it).
      const route = localPathOf(decoded);
      const medium = file(route);
      if (!(await medium.exists())) return c.notFound();
      // `?w=<width>`: on-the-fly resized derivative cached on disk for public images
      // (`.derivatives/<width>/<key>`). Private signed files are never cached as derivatives.
      let servedPath = route;
      let servedModified = medium.lastModified;
      const width = !priv ? requestedWidth(c.req.query("w")) : null;
      if (width && isResizable(decoded)) {
        const derivative = await ensureDerivative(decoded, route, width);
        if (derivative) {
          servedPath = derivative;
          servedModified = file(derivative).lastModified;
        }
      }
      // Under Bun, the BunFile (type and zero-copy send); under Node, a stream (G4).
      const { body: body, type: type } = fileBody(servedPath);
      return new Response(body, {
        headers: {
          ...(type ? { "Content-Type": type } : {}),
          "Cache-Control": priv ? "private, no-store" : mediaCache(key),
          "Last-Modified": new Date(servedModified).toUTCString(),
          /**
           * So that they can be READ, not just painted.
           *
           * `Cross-Origin-Resource-Policy: cross-origin` (above) lets the
           * site embed the image. It is not enough for it to be able to read it: without
           * `Access-Control-Allow-Origin`, the browser paints it and refuses to
           * let it into a canvas. It showed up when exporting a tier list as an
           * image: the capture came out with all 38 portraits blank and not a
           * single error in the page console.
           *
           * `*` and not a specific origin because these are public files and are
           * requested without credentials; with `*` it works for all four sites and for
           * anyone embedding one of our images, which is exactly what
           * `cross-origin` already allowed.
           */
          "Access-Control-Allow-Origin": "*",
          /**
           * A `/media` file never executes anything on the API's origin.
           *
           * They are served with the type of their extension: an `.svg` or `.html`
           * uploaded from the panel (or from any kon that stores files)
           * and opened directly would be JavaScript running on the SAME origin
           * as the API's session cookies. `sandbox` neutralizes it without
           * affecting `<img>`/`<video>` on the sites, which do not read this header.
           */
          "Content-Security-Policy": MEDIA_CSP,
        },
      });
    } catch {
      return c.notFound();
    }
  });
}

// ══════════════════════════════════════════════
// 🛡️ PROTECTED ROUTES
// ══════════════════════════════════════════════

/**
 * Home panel counts.
 *
 * The Dashboard asked for `/api/auth/users/count`, `/api/blog/posts/count`,
 * `/api/media/count` and `/api/datasets/count`, and NONE existed: the first
 * three gave 404 and the fourth matched `/api/datasets/:id` —with
 * id="count"— so it blew up with `invalid input syntax for type uuid` and
 * returned 500.
 *
 * The panel uses `Promise.allSettled` and paints a dash when something fails, so
 * the user saw four empty cards with no explanation. Only with the
 * console open could you discover that the routes did not exist.
 *
 * They are grouped here, over the core tables, instead of spread across each
 * kon: they are the admin front page figures, not anyone's domain. The blog's count
 * (`/api/blog/posts/count`) is kon-blog's own operation since 2026-12-07: the core does not read a
 * table of a kon it does not ship.
 *
 * Team only (`admin`/`editor`): they reveal the size of the installation, and
 * "having a session" is not "being on the team" with open signup (2026-10-15).
 */
// `PgTable` and not a conditional type with `any`: all `count()` needs
// is a table, and saying so directly is shorter AND more precise. The previous
// version was `Parameters<typeof db.select>[0] extends never ? never : any`,
// that restricted nothing — it only disguised the `any` as an elaborate type.
const countValue = async (table: PgTable) => {
  const [row] = await db.select({ value: count() }).from(table);
  return row?.value ?? 0;
};

/**
 * `/api/users/count`, NOT `/api/auth/users/count`.
 *
 * Everything under `/api/auth/*` is handled by better-auth with a wildcard
 * registered further up, so a custom route in there never gets
 * executed: better-auth does not know it and answers 404. That is exactly what
 * happened on the first attempt.
 *
 * And even if it were registered earlier, it would still be a bad idea: that
 * namespace belongs to better-auth, and a version of it that added `users/count`
 * would collide silently. Counting users is not an authentication operation.
 */
app.get("/api/users/count", requireStaff, async (c) => c.json({ count: await countValue(user) }));

app.get("/api/media/count", requireStaff, async (c) =>
  c.json({ count: await countValue(mediaTable) })
);

app.get("/api/datasets/count", requireStaff, async (c) =>
  c.json({ count: await countValue(dataSetsTable) })
);

/**
 * The reason for a failure in the health checks, which are PUBLIC.
 *
 * In production only "unavailable" (the detail goes to the log): a connection
 * failure message carries the host, the database user or the whole query.
 */
function healthDetail(err: unknown): string {
  if (!inProduction()) return messageOf(err);
  logger.warn({ err }, "[health] check failed");
  return "unavailable";
}

/**
 * The storage check writes and deletes an object: the route is public, so
 * anonymous traffic must not drive storage writes. At most one per minute.
 */
let storeChecked: { until: number; status: Awaited<ReturnType<typeof checkStorage>> } | null = null;

async function checkStoreWithMemory() {
  if (storeChecked && storeChecked.until > Date.now()) return storeChecked.status;
  const status = await checkStorage();
  storeChecked = { until: Date.now() + 60_000, status };
  return status;
}

app.route("/api/version", versionRoutes);
app.get("/api/health", async (c) => {
  const checks: Record<string, { status: string; details?: unknown; error?: string }> = {};
  let overallStatus = "ok";

  // Database check
  try {
    const start = Date.now();
    await db.execute(sql`SELECT 1`);
    checks.database = {
      status: "ok",
      details: { responseTime: `${Date.now() - start}ms` },
    };
  } catch (err: unknown) {
    checks.database = { status: "error", error: healthDetail(err) };
    overallStatus = "degraded";
  }

  // Queue check (Postgres): pending, running and dead jobs across all queues.
  try {
    const queue = await queueStatus();
    const waiting = queue.totals.pending ?? 0;
    const active = queue.totals.running ?? 0;
    const dead = queue.totals.dead ?? 0;
    checks.queue = {
      // A dead job does not take the API down, but someone should look at it.
      status: dead > 0 ? "warning" : "ok",
      details: { worker: queue.worker, listen: queue.listens, waiting, active, dead },
    };
  } catch (err: unknown) {
    checks.queue = { status: "error", error: healthDetail(err) };
    overallStatus = "degraded";
  }

  // Realtime check
  try {
    const rtStats = realtimeManager.getStats();
    checks.realtime = { status: "ok", details: rtStats };
  } catch (err: unknown) {
    checks.realtime = { status: "error", error: healthDetail(err) };
  }

  // Memory usage
  const memory = process.memoryUsage();
  // Storage. It was not checked, and that is exactly the failure that slips through: the
  // container declared itself healthy while EVERY upload failed. The check
  // writes and deletes a test object, because the destination existing does not say
  // whether it can be written to.
  try {
    const store = await checkStoreWithMemory();
    checks.storage = {
      status: store.ok ? "ok" : "error",
      details: { provider: store.provider, detail: store.detail },
    };
    if (!store.ok) overallStatus = "degraded";
  } catch (err) {
    checks.storage = { status: "error", error: healthDetail(err) };
    overallStatus = "degraded";
  }

  checks.memory = {
    status: memory.heapUsed > 500 * 1024 * 1024 ? "warning" : "ok",
    details: {
      heapUsed: `${Math.round(memory.heapUsed / 1024 / 1024)}MB`,
      heapTotal: `${Math.round(memory.heapTotal / 1024 / 1024)}MB`,
      rss: `${Math.round(memory.rss / 1024 / 1024)}MB`,
    },
  };

  // Uptime
  const uptime = process.uptime();

  c.status(overallStatus === "ok" ? 200 : 503);
  // In production, whoever is not an admin gets the verdict and nothing else:
  // storage paths, queue counts and memory are not for anonymous callers.
  const who = c.get("user") as { role?: string } | null | undefined;
  const agent = c.get("agent") as { scopes?: string[] } | undefined;
  const withDetail =
    !inProduction() || who?.role === "admin" || agent?.scopes?.includes("admin") === true;
  return c.json({
    status: overallStatus,
    service: "kitsuden-api",
    version: "0.9.5-beta",
    timestamp: new Date().toISOString(),
    ...(withDetail
      ? {
          environment: config.NODE_ENV,
          uptime: `${Math.floor(uptime / 3600)}h ${Math.floor((uptime % 3600) / 60)}m ${Math.floor(uptime % 60)}s`,
          checks,
        }
      : {
          checks: Object.fromEntries(
            Object.entries(checks).map(([name, check]) => [name, { status: check.status }])
          ),
        }),
  });
});

// pgvector health check endpoint
app.get("/api/health/pgvector", async (c) => {
  try {
    const result = await db.execute(
      sql`SELECT 1 as installed FROM pg_extension WHERE extname = 'vector'`
    );
    const installed = result.rows.length > 0;
    return c.json({
      pgvector: installed,
      requiredFor: ["ai-memories"],
      message: installed
        ? "pgvector is installed and ready"
        : "pgvector is NOT installed. AI features will not work.",
    });
  } catch (err: unknown) {
    return c.json(
      {
        pgvector: false,
        error: healthDetail(err),
        message: "Could not check pgvector status. Database connection failed.",
      },
      500
    );
  }
});

// pg_trgm health check endpoint
app.get("/api/health/pgtrgm", async (c) => {
  try {
    const result = await db.execute(
      sql`SELECT 1 as installed FROM pg_extension WHERE extname = 'pg_trgm'`
    );
    const installed = result.rows.length > 0;
    return c.json({
      pgtrgm: installed,
      requiredFor: ["dataset-fulltext-search"],
      message: installed
        ? "pg_trgm is installed and ready"
        : "pg_trgm is NOT installed. Dataset full-text search will fall back to slow sequential scans.",
    });
  } catch (err: unknown) {
    return c.json(
      {
        pgtrgm: false,
        error: healthDetail(err),
        message: "Could not check pg_trgm status. Database connection failed.",
      },
      500
    );
  }
});

// ══════════════════════════════════════════════
// 🎛️ HEADLESS MODE
// ══════════════════════════════════════════════

if (features.headless) {
  app.all("/api/admin/*", (c) => {
    return c.json(
      {
        error: "Headless mode",
        message: "Admin API is disabled. This Kitsuden instance is running in headless BaaS mode.",
      },
      503
    );
  });
  console.log("  👻 Headless Mode → Admin routes disabled");
}

// `requireAdminRole` re-reads the role from the database (without the cookie's 5-minute cache):
// a demoted admin or one with revoked sessions was still admin here for up to
// 5 minutes and could create a permanent `admin` agent key
//. The same for /api/admin/system and /api/keys.
app.use("/api/admin/*", requireAdminRole);

// ══════════════════════════════════════════════
// ⚡ CORE LAYER — Tier 1: Switchable Infrastructure
// ══════════════════════════════════════════════

// Data Sets & Visualizer (ALWAYS ACTIVE — the foundation)
//
// RLS (Tier 2, Titanium Wall): mounted over ALL route variants of
// entries. Historically it only covered `/api/datasets/*` (no hyphen, the RPC
// surface) while the real routes live under `/api/data-sets` — a
// mismatch that left entries without an RLS transaction. We cover both.
//
// NOTE: the empty RLS context (anonymous user) is an escape hatch to full access
// in the Postgres policy, so this is defense in depth — the
// Tier 1 filtering by owner lives in the handlers (buildDatasetWhere).
app.use("/api/datasets/:id/entries", withTransactionalRLS());
app.use("/api/datasets/:slug/entries", withTransactionalRLS());
app.use("/api/data-sets/:id/entries", withTransactionalRLS());
app.use("/api/data-sets/:slug/entries", withTransactionalRLS());
// A path pattern without `/*` does not cover `/entries/:entryId`: the single
// entry read ran on the plain pool, without the second wall (security review
// 2026-11-03). The middleware does not nest, so overlapping mounts are harmless.
app.use("/api/datasets/:id/entries/*", withTransactionalRLS());
app.use("/api/data-sets/:id/entries/*", withTransactionalRLS());
app.use("/api/datasets/batch", withTransactionalRLS());
// Note: explorerRoutes are now provided by kon-datasets
// Only mount lite routes directly (as fallback if kon isn't loaded yet)
app.route("/api/data-sets", dataSetsLiteRoutes);
console.log("  📊 Core: Data Sets Lite Routes → ALWAYS ACTIVE");

// Query Engine & Batch Processor Routes (PHASE 2: The Magic of Data)
// /api/datasets is now mounted via rpcSurface (src/rpc.ts, Hono RPC)
// /api/items is now mounted via rpcSurface (src/rpc.ts, Hono RPC)
app.route("/api/generate-code", codegenRoutes);
console.log("  🔍 Core: Query Engine (Kitsuden QL) → ALWAYS ACTIVE");
console.log("  📦 Core: Batch Processor (ACID) → ALWAYS ACTIVE");
console.log("  🎨 Core: Code Generation → /api/generate-code");

// Media Library (toggleable) - now as kon
const isKonEnabled = (id: string) =>
  kitsudenConfig.core.find((g: any) => g.id === id)?.enabled ?? false;

if (isKonEnabled("kon-media")) {
  console.log("  🖼️  Core: Media Library → ENABLED (routes mounted by kon)");
} else {
  console.log("  🖼️  Core: Media Library → DISABLED");
}

// Note: Page Builder, Blog, Formulas are now Tier 3 Kons (Promote merged into Blog)
// loaded dynamically by the module-loader. Webhooks and Connectors are
// when their Kon / Core flags are enabled. See loadModules() below.

// Connectors (toggleable)
if (isKonEnabled("kon-connectors")) {
  console.log("  🔌 Core: Data Connectors → ENABLED");
} else {
  console.log("  🔌 Core: Data Connectors → DISABLED");
}

// ══════════════════════════════════════════════
// 🔧 ENGINE ROUTES
// ══════════════════════════════════════════════

app.route("/api/settings", settingsRoutes);
app.route("/api/modules", modulesRoutes);
// Admin artifacts of the kons (custom views, framework-agnostic).
app.route("/api/kons", konAssetsRoutes);
// The kons the team works in, as their kon.json describes them (the panel's menu and home page).
app.route("/api/team", teamKonsRoutes);
app.route("/api/graphql", graphqlRoutes);
app.use("/api/graph/*", withTransactionalRLS());
console.log("  🕸️  Engine Graphify → /api/graph (auto relational APIs)");
app.route("/api/functions", functionsRoutes);
app.route("/api/actions", actionsRoutes);
app.use("/api/keys", requireAdminRole);
app.use("/api/keys/*", requireAdminRole);
app.route("/api/keys", apiKeysRoutes);
// OAuth 2.1 for MCP: /.well-known/oauth-* and /api/oauth/* (lib/oauth, docs/agents/oauth.md)
app.route("/", oauthRoutes);
app.route("/api/oauth", oauthPanelRoutes);
startOAuthSweep();
if (features.mcpEnabled) {
  app.route("/api/mcp", mcpRoutes);
  console.log("  🤖 MCP Server → ENABLED (/api/mcp)");
} else {
  console.log("  🤖 MCP Server → DISABLED");
}
app.route("/api/admin/registry", adminRegistryRoutes);
// The Postgres queue: count, "dead letter", retry and discard.
app.route("/api/admin/queue", queueRoutes);
// External MCP servers: fingerprints of their tools and the human review of
// changes (lib/external-mcp.ts). Human admins only; agents call approved tools
// through /api/mcp and the engine (lib/external-mcp-bridge.ts).
app.route(EXTERNAL_MCP_ROUTE, externalMcpRoutes);
// The OAuth redirect of those servers: public, authorized by its single-use state.
app.route(EXTERNAL_MCP_OAUTH_ROUTE, externalMcpOAuthRoutes);
// Logged requests: actor, kon, operation, database time, blocks.
app.route("/api/admin/requests", tracesRoutes);
// The API's own health for the panel: SLOs, latency, alerts, pool and memory.
app.route("/api/admin/health", healthRoutes);
app.route("/api/admin/kon-config", konConfigRoutes);
// The agent audit hash chain: verify it and read its head (lib/audit-chain.ts).
app.route(AUDIT_CHAIN_ROUTE, auditChainRoutes);
// Deleting a person's account; the kons hear auth:user.deleted (routes/account-deletion.ts).
app.route(ACCOUNT_DELETION_ROUTE, accountDeletionRoutes);
// Agent identities, keys, scopes, quotas and sponsors are changed by humans
// only. An agent with the `admin` scope passed the admin gate and could mint a
// key for another agent (one set to `direct`, without approval) or widen its
// own scopes: approval mode held nothing (security review 2026-11-03).
// Reading stays as it was. Running the playground is refused too: it makes
// another agent act with THAT agent's scopes (security review 2026-11-04; each
// router also carries `noAgentsInAgentManagement`).
const AGENT_IDENTITY_ROUTE = /^\/api\/(?:admin\/agents|v1\/agents|v1\/identities)(?:\/|$)/;
app.use("*", async (c, next) => {
  const method = c.req.method;
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return next();
  const path = c.req.path.replace(/\/{2,}/g, "/");
  if (!AGENT_IDENTITY_ROUTE.test(path)) return next();
  const user = c.get("user") as { id?: string; role?: string } | null | undefined;
  if (c.get("agent") || user?.role === "agent" || user?.id?.startsWith("machine-")) {
    return c.json(
      {
        error: "Forbidden",
        message: "Agents cannot create, change or issue keys for agents: a person does that.",
      },
      403
    );
  }
  return next();
});
// B3: each agent's notification URL (signed webhook).
app.route("/api/admin/agents", agentNotificationsRoutes);
app.route("/api/admin/agents", agentScoresRoutes);
console.log("  🔑 Secrets Manager (Prefect-style) → /api/admin/secrets");
app.use("/api/admin/vault/*", withTransactionalRLS());
// Hono RPC surface (chained): graphify + secrets + vault — see src/rpc.ts
app.route("/", rpcSurface);
console.log(
  "  🗄️  KITSUDEN Vault →",
  process.env.KITSUDEN_VAULT_ENABLED === "true"
    ? "/api/admin/vault (ENABLED)"
    : "disabled (set KITSUDEN_VAULT_ENABLED=true)"
);
app.route("/api/admin/agents", agentRoutes);
// Permissions (broad + fine-grained + denials), keys and quotas of each
// agent for the panel. Under /api/v1: admin only (ADMIN_ONLY_ROUTES).
app.route("/api/v1", agentPermissionsRoutes);
// Inbox and configuration of human approval (team humans
// only) and the status of its proposals for each agent.
app.route("/api/approvals", approvalsRoutes);
app.route("/api/proposals", proposalsRoutes);
// The models (defineModel) of the mounted kons, for the panel.
app.route(MODELS_ROUTE, modelsRoutes);
// Who changed a row of any table, and which fields (core migration 0076).
app.route(RECORD_HISTORY_ROUTE, recordHistoryRoutes);
// Rows older than RECORD_HISTORY_RETENTION_DAYS (365; 0 = forever), hourly.
startRecordHistorySweep();
// Content releases: changes of several kons published together (core migration 0103).
app.route(RELEASES_ROUTE, releaseRoutes);
startReleaseScheduler();
// Kons installed from the panel out of a signed registry (docs/kons/one-click-install.md).
app.route(KON_REGISTRY_ROUTE, konRegistryRoutes);
// Agent audit rows older than AGENT_AUDIT_RETENTION_DAYS (90; 0 = forever), hourly.
startAgentAuditSweep();
setApprovalsApp((req, env) => app.fetch(req, env));
startProposalSweep();
// Promotion of agent code. The agent's operations
// (/api/promotion) run in the request's RLS transaction and are registered
// among the MOUNTED ones (MCP tools promotion_*; the /api/promotion gate
// opens them to promotion:propose); the panel ones (/api/approvals/promotion), human
// admins only. See lib/promotion.ts and docs/agents/promotion.md.
mountKonRls(app, PROMOTION_ROUTE);
app.route(PROMOTION_ROUTE, promotionRoutes);
registerMountedOperations(PROMOTION_KON, PROMOTION_ROUTE, promotionOperations, promotionRoutes);
app.route(ADMIN_PROMOTION_ROUTE, promotionAdminRoutes);
startWatchesSweep();
// External MCP servers are read again every KITSUDEN_EXTERNAL_MCP_REFRESH_MINUTES (360; 0 = never), so a
// tool rewritten after its review is found before an agent's call trips over it.
startExternalMcpSweep();
// /api/v1 (agents/traces/identities) is now mounted via rpcSurface (src/rpc.ts)
app.route("/api/admin/agents", agentPlaygroundRoutes);
app.route("/api/agent/memory", agentMemoryRoutes);
// What an agent chose NOT to do, and why: written by the agent itself, read
// by admins in the panel (lib/agent-decisions.ts, docs/agents/decisions.md).
app.route("/api/agent/decisions", agentDecisionsRoutes);
// An agent trades its key for a short-lived token (services/agent-short-tokens.ts).
app.route(AGENT_TOKEN_ROUTE, agentTokenRoutes);
app.route("/api/admin/data-sources", dataSourcesRoutes);
app.route("/api/explorer", explorerRoutes);
// Agent memory (2026-10-28): SDK operations with owner and RLS, in
// the request's transaction. They are registered among the MOUNTED ones: from there come
// its MCP tools (brain_search, brain_read, brain_note_write…) and the
// /api/brain gate opens them to agents with brain:read / brain:write.
mountKonRls(app, MEMORY_ROUTE);
app.route(MEMORY_ROUTE, brainMemoryRoutes);
registerMountedOperations(MEMORY_KON, MEMORY_ROUTE, memoryOperations, brainMemoryRoutes);
app.route("/api/brain", brainRoutes);
// Reports (docs/reports.md): aggregate queries, saved reports, kon reports and dashboards. In the
// request's transaction, so a report counts the rows whoever runs it may see; among the MOUNTED
// operations, so reports_aggregate / reports_list / reports_run are MCP tools.
// Automation (docs/automation.md): the catalog of events and steps, and the dry run of an action.
// As the system: `actions` is a system-only table. The stored actions themselves stay at /api/actions.
app.route(AUTOMATION_ROUTE, automationRoutes);
// Incoming webhooks: the public address of a `webhook_in` action. Its signature is the
// authentication; the actions that listen to `webhook:<slug>` run after the 202.
app.route(INBOUND_WEBHOOKS_ROUTE, inboundWebhookRoutes);
// Who opened which secret a kon sealed (docs/kons/secrets.md). Under /api/admin: administrators.
app.route(SECRET_ACCESS_ROUTE, secretAccessRoutes);
mountKonRls(app, REPORTS_ROUTE);
app.route(REPORTS_ROUTE, reportsRoutes);
registerMountedOperations(REPORTS_KON, REPORTS_ROUTE, reportOperations, reportsRoutes);
// Analytics (docs/analytics.md): views per subject and day, with no personal data. It was kon-analytics;
// same id, routes, scopes and MCP tools. In the request's transaction: `hit` checks the subject in a
// savepoint so a table with another shape cannot abort the count.
mountKonRls(app, ANALYTICS_ROUTE);
app.route(ANALYTICS_ROUTE, analyticsRoutes);
registerMountedOperations(ANALYTICS_KON, ANALYTICS_ROUTE, analyticsOperations, analyticsRoutes);
// Connections (docs/connections.md): accounts at other services that kons use through ctx.connections.
// In the request's transaction: row security decides whose connections a person sees. The OAuth
// callback runs as the system inside the handler.
mountKonRls(app, CONNECTIONS_ROUTE);
app.route(CONNECTIONS_ROUTE, connectionsRoutes);
registerMountedOperations(
  CONNECTIONS_KON,
  CONNECTIONS_ROUTE,
  connectionsKon.operations,
  connectionsRoutes
);
startConnectionsWorker();
console.log("  🧠 KITSUDEN Brain → /api/brain");
app.route("/api/map", systemMapRoutes);
console.log("  🗺️  System Map → /api/map");
app.route("/api/code-graph", codeGraphRoutes);
console.log("  🕸️  Code Graph → /api/code-graph");
app.route("/api/runs", runsRoutes);
console.log("  🔬 Run Inspector → /api/runs");
app.route("/api/mail", mailRoutes);
console.log("  ✉️  Mail → /api/mail");
app.route("/api/schema", schemaIntrospectionRoutes);
app.route("/api/relations", inlineRelationsRoutes);
console.log("  🎛️  Admin Registry → Auto-discovery enabled");
console.log("  🔍 Schema Introspection → DB reflection enabled");
console.log("  🔗 Inline Relations → Django-style inlines enabled");
// Note: platforms, tags, streamers, blog, formulas and other kons
// are loaded dynamically by loadModules() below. Do not add hardcoded routes here.

// ══════════════════════════════════════════════
// 📦 DYNAMIC MODULE ROUTES (Kons + Core modules)
// ══════════════════════════════════════════════

// Before serving a single request: check that the API's connection is not a
// superuser. Postgres ignores RLS for superusers, so with that account
// the policies are decorative and isolation between tenants does not exist —
// with no symptom at all. In production this STOPS startup; elsewhere, it warns.
//
// It goes here, after loading the kons, because by then all
// policies are applied and the database responds.
await verifyRlsConnection(db, { strict: config.NODE_ENV === "production" });

// Fresh install: the one-time token for the first administrator, in the log.
await announceSetupTokenAtBoot();

// ── The configuration seeds the database, and from then on the database rules ──
//
// The kons import `@kitsuden/kon-sdk` (or, before it, `@kitsuden/engine`): either way
// they must get THIS engine, not a second copy from sources. This registers the engine
// as the kon SDK's host and, under Bun, aliases `@kitsuden/engine` (see
// lib/kon-engine-alias.ts). Before any kon is imported: tests/unit/kon-sdk-host.test.ts.
{
  const { shareEngineWithKons } = await import("./lib/kon-engine-alias");
  shareEngineWithKons();
}

// `kitsuden.config.ts` says which kons come on BY DEFAULT; the `modules`
// table says what is on NOW. Before, both were read as if they were
// the same, and the file ended up overwriting what the user changed in the
// panel.
//
// Seeding here —before loading the kons— is what lets `loadKons()`
// read ONLY the database without breaking a new installation: by the time it runs, the database
// already knows what the file wanted. See `lib/seed-modules.ts`.
// Kons installed from the panel live in the database; each replica unpacks and VERIFIES them
// into its own folder before the loader looks (docs/kons/one-click-install.md). One that does not
// verify is left out and reported, never loaded.
try {
  const { materializeRegistryKons } = await import("./lib/kon-registry/materialize");
  const { ok, failed } = await materializeRegistryKons();
  if (ok.length)
    console.log(`  📦 Kons installed from the panel: ${ok.map((k) => k.id).join(", ")}`);
  for (const f of failed)
    console.error(`  ✗ ${f.id} (installed from the panel) left out: ${f.reason}`);
} catch (err) {
  console.error(`  ✗ Could not read the kons installed from the panel: ${messageOf(err)}`);
}

try {
  const { seedModules } = await import("./lib/seed-modules");
  const seeding = await seedModules();
  if (seeding.seeded.length > 0) {
    console.log(`  🌱 Seeded 'modules' from the configuration: ${seeding.seeded.join(", ")}`);
  }
} catch (err) {
  // Seeding failing CANNOT prevent startup: the API keeps serving with
  // whatever the database already has. But it says so loudly, because on a
  // NEW installation this means no kon will be loaded, and a startup with no kons
  // and no explanation is exactly the kind of silent failure being
  // hunted in this repo.
  console.error(
    `  ✗ Could not seed 'modules' from the configuration: ` +
      `${err instanceof Error ? err.message : err}
` +
      `    On a new installation this leaves the system with no kons. ` +
      `Run: bun run scripts/seed-modules.ts`
  );
}

await loadModules(app);

// `/api/version` only advertises the contracts whose kon really responds
// (loaded at startup or activated later): see routes/version.ts.
setKonAvailability((konId) => availableKon(konId, getLoadReport().loaded));

// Invalidate GraphQL cache after kons are loaded so new tables appear
invalidateGraphQLCache();

// ══════════════════════════════════════════════
// 🏰 GRIMOIRE LIFECYCLE — Seed & Activation
// ══════════════════════════════════════════════

const activeGrimoire =
  process.env.KITSUDEN_ACTIVE_GRIMOIRE || process.env.KITSUDEN_ACTIVE_THEME || null;
if (activeGrimoire) {
  try {
    const { activateGrimoire } = await import("./lib/grimoire-lifecycle");
    await activateGrimoire(activeGrimoire);
  } catch (err: unknown) {
    console.warn(`[Grimoire] Activation failed for ${activeGrimoire}:`, messageOf(err));
  }
}

// ══════════════════════════════════════════════
// 🪄 INITIALIZE AUTO-KONS
// ══════════════════════════════════════════════

const autoMcpProxy = {
  addTool: (toolDef: any) => {
    // Convert generated MCP tools directly to the unified Action engine
    defineAction({
      trigger: `agent.tool:${toolDef.name}`,
      description: toolDef.description,
      inputSchema: toolDef.inputSchema,
      // Auto-kon tools query their table outside RLS and dataset policy: only an admin key
      // runs them (security audit 2026-11-19).
      meta: { requiredScopes: ["admin"] },
      run: async (ctx: any) => {
        // Execute the native handler for this Auto-Kon tool
        return toolDef.handler(ctx.payload, {
          agentId: ctx.agent?.agentId,
          agentName: ctx.agent?.agentName,
          scopes: ctx.agent?.scopes || [],
          preferToon: ctx.agent?.preferToon || false,
        });
      },
    });
  },
};

initializeKons(createKonContext(), app as any, autoMcpProxy);

// ══════════════════════════════════════════════
// 🚨 ERROR HANDLING
// ══════════════════════════════════════════════

app.notFound((c) => {
  logger.warn(
    {
      method: c.req.method,
      path: logPath(c.req.path),
      status: 404,
    },
    "Route not found"
  );

  /**
   * ── A BARE 404 TELLS AN AGENT NOTHING ──────────────────────────────────
   *
   * It does not distinguish "wrong method" from "path with a typo" from "that route
   * does not exist", and an agent retries blindly. For anything under `/api`
   * all three are answered: 405 with the valid methods if the path exists,
   * and otherwise, the most similar routes and where the full contract is.
   */
  if (c.req.path.startsWith("/api/")) {
    // Past its per-minute budget a client gets the 404 without suggestions (F3/F8).
    const { allow, didYouMean } = canSuggest(clientIp(c))
      ? suggestRoutes(c.req.method, c.req.path)
      : { allow: [] as string[], didYouMean: [] as { method: string; path: string }[] };

    if (allow.length > 0) {
      c.header("Allow", allow.join(", "));
      return c.json(
        {
          error: "Method not allowed",
          message: `${c.req.path} exists, but does not accept ${c.req.method}. Valid methods: ${allow.join(", ")}.`,
          path: logPath(c.req.path),
          method: c.req.method,
          allow,
          requestId: c.get("requestId"),
        },
        405
      );
    }

    return c.json(
      {
        error: "Not found",
        path: logPath(c.req.path),
        method: c.req.method,
        didYouMean,
        hint: features.swaggerEnabled
          ? "All kon routes are in GET /api/docs/openapi.json, " +
            "and the agent guide at GET /llms.txt (one kon: ?kon=<id>)."
          : "All kon routes are in the agent guide: GET /llms.txt (one kon: ?kon=<id>).",
        requestId: c.get("requestId"),
      },
      404
    );
  }

  return c.json(
    {
      error: "Not found",
      path: logPath(c.req.path),
      requestId: c.get("requestId"),
    },
    404
  );
});

app.onError((err, c) => {
  const isDevelopment = config.NODE_ENV === "development";
  const { envelope, status } = toErrorEnvelope(err, {
    requestId: c.get("requestId"),
    traceId: c.get("traceId"),
    isDev: isDevelopment,
  });

  // Structured log (5xx = error, 4xx = warn). Already correlated by the mixin.
  const logFields = {
    method: c.req.method,
    path: logPath(c.req.path),
    status,
    code: envelope.error.code,
    error: err instanceof Error ? messageOf(err) : String(err),
    stack: isDevelopment && err instanceof Error ? err.stack : undefined,
  };
  if (status >= 500) logger.error(logFields, `Unhandled error: ${logFields.error}`);
  else logger.warn(logFields, `Handled error: ${envelope.error.code}`);

  return c.json(envelope, status as 500);
});

// ═══════════════════════════════════════════════════════════════════════════
// 📚 API DOCUMENTATION (Swagger + Scalar)
// ═══════════════════════════════════════════════════════════════════════════

// Mount docs routes (dynamic OpenAPI from kons)
// `ENABLE_SWAGGER=false` turns the documentation off (it was read in config and nobody
// looked at it: the documentation was always mounted).
if (features.swaggerEnabled) app.route("/api/docs", dynamicDocsRouter);

/**
 * Agent guide. At the root because that is where an agent looks for it by
 * convention, and under `/api` because that is where the standalone MCP knows to call.
 * It is generated on every request: routes come from the mounted router, so it
 * cannot fall behind what the API serves. Without a query it is an index;
 * `?kon=<id>[,<id>]` gives those kons' routes and `?full=1` everything (lib/agent-guide.ts).
 * Deterministic, with an ETag: an agent that asks again with `If-None-Match` gets a 304.
 */
const serveGuideForAgents = (c: Context) => {
  const r = agentGuideResponse({
    baseUrl: `${new URL(c.req.url).origin}/api`,
    routes: konRoutes(),
    publishedContract: features.swaggerEnabled,
    query: { kon: c.req.query("kon"), full: c.req.query("full") },
    ifNoneMatch: c.req.header("if-none-match"),
  });
  return r.status === 304 ? c.body(null, 304, r.headers) : c.body(r.body, r.status, r.headers);
};
app.get("/llms.txt", serveGuideForAgents);
app.get("/api/llms.txt", serveGuideForAgents);

// Also mount legacy docs for compatibility
if (features.swaggerEnabled) app.route("/api/docs-legacy", docsRoutes);

// With the documentation off, these redirects would lead to a 404.
if (features.swaggerEnabled) {
  // Redirect legacy /api/swagger to new docs
  app.get("/api/swagger", (c) => c.redirect("/api/docs"));

  // Also redirect /api/doc (OpenAPI JSON spec) to new endpoint
  app.get("/api/doc", (c) => c.redirect("/api/docs/openapi.json"));

  console.log("  📚 API Documentation → /api/docs (Swagger UI)");
  console.log("  📚 API Reference (Modern) → /api/docs/modern (Scalar)");
  console.log("  📚 OpenAPI Spec → /api/docs/openapi.json");
} else {
  console.log("  📚 API Documentation → OFF (ENABLE_SWAGGER=false); agent guide at /llms.txt");
}

// The LAST route of the API: a kon installed from the panel after start is served from here
// (lib/hot-kons.ts). Anything registered after it would be shadowed by its 404, so no route may
// follow (tests/unit/hot-kon-dispatcher-is-last.test.ts). A path no kon claims gets the same 404
// as before (`app.notFound` above).
{
  const { registerHotKonDispatcher, startHotKonSync } = await import("./lib/hot-kons");
  registerHotKonDispatcher(app);
  void startHotKonSync();
  const { startRevocationChecks } = await import("./lib/kon-registry/catalog");
  startRevocationChecks();
}

// ══════════════════════════════════════════════
// 🚀 SERVER START
// ══════════════════════════════════════════════

const port = Number(process.env.PORT) || 3001;
const hostname = listenHost();

// Semantic search of models: the embeddings provider.
configureModelEmbeddings();

// Initialize workers (non-blocking)
setupWorkers().catch((err) => {
  console.error("Worker startup failed (non-fatal):", messageOf(err));
});

// Initialize real-time manager
// Per-channel authorization + per-row filtering BEFORE accepting subscriptions:
// without this, realtime is deny-by-default (admin only), never open.
// System emails + translations. Kons register theirs in their
// startup hook (mail.register), without touching the host.
registerSystemMails(mail);

wireRealtimeAuthorization();
bridgeEventsToRealtime();
realtimeManager.initialize().catch((err) => {
  console.error("Real-time init failed (non-fatal):", messageOf(err));
});
// Runs, proposals and blocked writes of agents, live (migration 0102, lib/agent-activity.ts).
startAgentActivity((channel, message) => realtimeManager.deliverLocal(channel, message)).catch(
  (err) => {
    console.error("Agent activity init failed (non-fatal):", messageOf(err));
  }
);

// ══════════════════════════════════════════════
// 🌐 BUN SERVER WITH WEBSOCKET SUPPORT
// ══════════════════════════════════════════════

/**
 * Generate unique client ID.
 */
function generateClientId(): string {
  return `ws_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Extract session from WebSocket upgrade request.
 *
 * Without the cookie's 5-minute cache: a socket lives far longer than a
 * request, and with the cache an account just demoted or revoked opened the
 * channel with its old role. The session id and expiry are kept too: the
 * realtime manager re-reads the session on subscribe and every minute, and
 * closes the socket when it no longer holds (lib/realtime.ts).
 */
async function getSessionFromRequest(req: Request): Promise<{
  userId: string | null;
  userRole: string | null;
  sessionId: string | null;
  sessionExpiresAt: number | null;
}> {
  try {
    const session = await auth.api.getSession({
      headers: req.headers,
      query: { disableCookieCache: true },
    });
    const userId = session?.user?.id || null;
    const expiresAt = session?.session?.expiresAt
      ? new Date(session.session.expiresAt).getTime()
      : NaN;
    return {
      userId,
      userRole: ((session?.user as { role?: string } | undefined)?.role as string) || null,
      sessionId: userId ? session?.session?.id || null : null,
      sessionExpiresAt: userId && Number.isFinite(expiresAt) ? expiresAt : null,
    };
  } catch {
    return { userId: null, userRole: null, sessionId: null, sessionExpiresAt: null };
  }
}

// Initialize Kitsuden Workers dispatcher (event listeners)
initFunctionDispatcher();

// Initialize Actions Engine (unified workers + webhooks)
initActionsEngine();

// Initialize DX Actions Layer (Tier 1)
initActions({
  hono: app as any,
  mcp: true,
});

// Initialize Agent Telemetry (Step 2: Observability)
initAgentTelemetry();

// Initialize KITSUDEN Brain (self-aware knowledge layer)
const brainEnabled = process.env.KITSUDEN_BRAIN_ENABLED !== "false";
if (brainEnabled) {
  initKitsudenBrain(db, {
    watch: process.env.KITSUDEN_BRAIN_WATCH === "true",
    debounceMs: Number(process.env.KITSUDEN_BRAIN_DEBOUNCE_MS ?? 3000),
  });
  console.log(
    "  🧠 KITSUDEN Brain watcher →",
    process.env.KITSUDEN_BRAIN_WATCH === "true"
      ? "ENABLED"
      : "disabled (set KITSUDEN_BRAIN_WATCH=true to enable)"
  );
}

// Initialize Secrets Manager (Prefect-style hot injection into process.env)
loadSecretsIntoEnv()
  .then((n) => {
    if (n > 0) console.log(`  🔑 Secrets Manager → ${n} secret(s) hot-injected into process.env`);
  })
  .catch(() => {});

// Initialize Cron Scheduler (loads active cron jobs from DB)
initCronScheduler().catch((err) => {
  console.warn(`  ⏰ Cron Scheduler init warning: ${messageOf(err)}`);
});
// Kons' periodic tasks (`defineKon({ schedules })`): the timers of the kons announced so far, and of those
// announced later (lib/kon-schedules.ts).
startKonSchedules();
// Kons' long-running processes (`defineKon({ workers })`): one instance across every replica, where
// KITSUDEN_WORKERS allows it (lib/kon-workers.ts).
startKonWorkers();

console.log(`
╔══════════════════════════════════════════════════╗
║   ⚡ Kitsuden API v0.9.5-beta (Actions)       ║
║   Runtime: Bun + Hono                          ║
║   Auth: Better-Auth 🔐                         ║
║   Queue: Postgres (outbox) 🐘                  ║
║   Real-time: WebSocket + ${valkeyConfigured() ? "Valkey 📡           " : "LISTEN/NOTIFY 📡    "} ║
║   Actions: Unified Engine ⚡                    ║
║   GraphQL: /api/graphql 📊                    ║
║   Docs: /api/docs (Swagger) 📚                ║
║   API Ref: /api/docs/modern (Scalar) 📖       ║
║   RLS: The Titanium Wall 🛡️                    ║
║   Port: ${port}                                  ║
╚══════════════════════════════════════════════════╝
`);

// Orderly shutdown (lib/shutdown.ts): /ready says 503 while the balancer takes the replica out,
// the HTTP server lets the requests in flight finish, the timers stop, and the queue worker
// finishes what it has in progress (whatever does not finish is recovered by the sweep when its
// lease expires).
let shuttingDown = false;
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => {
    if (shuttingDown) return;
    shuttingDown = true;
    setTimeout(() => process.exit(0), shutdownTimeoutMs()).unref();
    void shutDown({
      stopTimers: [stopAllCronJobs, stopKonSchedules, stopExternalMcpSweep, stopConnectionsWorker],
      teardown: [stopKonWorkers, shutdownQueues, stopTraces, closeValkey],
    }).finally(() => process.exit(0));
  });
}

/** Bun hands its server to `fetch`: kept once so the shutdown can stop accepting connections. */
let httpStopSet = false;

export { app };

// ── Hono RPC (KITSUDEN architecture §7) ──
// The client initializes: `import { hc } from "hono/client";` +
// `const client = hc<AppType>("http://localhost:3001");`
// to get a typed SDK without generating intermediate files.
export type AppType = typeof app;

// Deep RPC type (routers migrated to chained syntax) — see src/rpc.ts
export type { KitsudenRpcType } from "./rpc";

export default {
  port,
  hostname,
  // Seconds a request may stay with no byte sent. Bun defaults to 10 and closes the socket with
  // no status: a heavy read on a busy server was lost that way (tests/unit/api-idle-timeout.test.ts).
  idleTimeout: 60,
  fetch: async (req: Request, server: any): Promise<Response> => {
    if (!httpStopSet && typeof server?.stop === "function") {
      httpStopSet = true;
      // false: stop accepting connections, let the ones in flight finish.
      setHttpStop(() => server.stop(false));
    }
    const url = new URL(req.url);

    // WebSocket upgrade for /api/realtime
    if (url.pathname === "/api/realtime") {
      // The browser sends cookies in a WebSocket handshake even if
      // another site opens it (there is no CORS for WebSockets). Without checking `Origin`,
      // any page could open the channel with the visitor's session.
      // Non-browser clients do not send `Origin` and carry on as before.
      const origin = req.headers.get("origin");
      // The API's own pages (kon-koe's inbox at /api/koe/inbox) are same-origin: allowed without being
      // listed. Another site's page has another Origin and still needs ALLOWED_ORIGINS.
      if (
        origin &&
        !corsConfig.origins.includes(origin) &&
        !sameOrigin(origin, req.headers.get("host"))
      ) {
        return new Response("Origin not allowed", { status: 403 });
      }
      const session = await getSessionFromRequest(req);
      const clientId = generateClientId();

      const upgraded = server.upgrade(req, {
        data: {
          clientId,
          userId: session.userId,
          // Without the role, the channel authorizer saw EVERYONE as having no role:
          // an admin could not subscribe to what their policy lets them see.
          userRole: session.userRole,
          sessionId: session.sessionId,
          sessionExpiresAt: session.sessionExpiresAt,
        } satisfies WSClientData,
      });

      if (upgraded) {
        return undefined as any; // Bun handles the upgrade
      }

      return new Response("WebSocket upgrade failed", { status: 400 });
    }

    // MCP's SSE (`GET /api/mcp`) is a long-lived connection that only sends a
    // keepalive every 30 s, and Bun by default cuts anything idle for 10 s
    // (`idleTimeout`): the session died after 10 s and the agent's next
    // `POST` received "Invalid or expired session" (found by the human approval
    // walkthrough: an agent that proposes and then queries). No limit for
    // that request; the session still expires after an hour of inactivity.
    if (url.pathname === "/api/mcp" && req.method === "GET") {
      (server as { timeout?: (r: Request, s: number) => void }).timeout?.(req, 0);
    }

    // Regular HTTP request → Hono
    return app.fetch(req, { ip: server.requestIP(req) });
  },

  websocket: {
    // Protocol frames are JSON of a few dozen bytes; Bun's default (16 MB) only
    // lets an anonymous client burn CPU in JSON.parse.
    maxPayloadLength: 64 * 1024,

    open(ws: ServerWebSocket<WSClientData>) {
      const { clientId, userId, userRole, sessionId, sessionExpiresAt } = ws.data;
      realtimeManager.addClient(clientId, ws, userId, userRole ?? null, {
        id: sessionId ?? null,
        expiresAt: sessionExpiresAt ?? null,
      });

      // Send welcome message
      ws.send(
        JSON.stringify({
          type: "connected",
          clientId,
          userId,
          timestamp: Date.now(),
        })
      );
    },

    message(ws: ServerWebSocket<WSClientData>, message: string | Buffer) {
      const { clientId } = ws.data;
      // A frame that breaks does not take the process down: handleMessage
      // already validates, this is the last net.
      try {
        const raw = typeof message === "string" ? message : message.toString();
        realtimeManager.handleMessage(clientId, raw);
      } catch (err) {
        console.error(`[WS Error] ${clientId}:`, messageOf(err));
      }
    },

    close(ws: ServerWebSocket<WSClientData>) {
      const { clientId } = ws.data;
      realtimeManager.removeClient(clientId);
    },

    error(ws: ServerWebSocket<WSClientData>, error: Error) {
      console.error(`[WS Error] ${ws.data.clientId}:`, messageOf(error));
    },
  },
};
