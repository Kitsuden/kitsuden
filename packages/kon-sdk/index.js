/**
 * @kitsuden/kon-sdk — runtime
 * ============================================================================
 *
 * This package holds no implementation. The Kitsuden server that loads a kon
 * registers its engine on `globalThis[Symbol.for("kitsuden.kon-sdk.host")]` BEFORE it
 * imports any kon, and every name below is read from there. The kon therefore gets
 * the server's own classes and functions: `instanceof AppError` holds for an error a
 * kon throws, the queue handler a kon registers is the one the worker runs, and two
 * installed copies of this package still share one engine.
 *
 * The list of names must match `src/index.ts` (the types); a test checks it.
 */

const HOST_KEY = Symbol.for("kitsuden.kon-sdk.host");
const SDK = "@kitsuden/kon-sdk";

const host = globalThis[HOST_KEY];
if (!host || typeof host !== "object" || !host.exports || typeof host.exports !== "object") {
  throw new Error(
    `${SDK}: no Kitsuden host is registered in this process. ` +
      "A kon's code runs inside a Kitsuden server, which registers its engine before " +
      "importing any kon; it cannot be imported on its own. In a kon's tests, register a " +
      'host first (`registerKonSdkHost` from "@kitsuden/engine/kon-sdk-host"), or import ' +
      `"${SDK}/zod" from schema and pure-logic files, which needs none.`
  );
}

const provided = host.exports;

/**
 * A name the host does not provide (an older server than this SDK) does not break
 * the import of every kon: it becomes a function that explains itself when used.
 */
function take(name) {
  if (name in provided) return provided[name];
  const missing = function () {
    throw new Error(
      `${SDK}: this Kitsuden server (${host.version ?? "unknown version"}) does not provide ` +
        `"${name}". Update Kitsuden to use a kon that needs it.`
    );
  };
  Object.defineProperty(missing, "name", { value: name });
  return missing;
}

// ── Errors ──
export const AppError = take("AppError");
export const ErrorCode = take("ErrorCode");
export const postgresInputError = take("postgresInputError");
export const messageOf = take("messageOf");
export const sqlstateOf = take("sqlstateOf");
export const respondError = take("respondError");

// ── Authorization: policies, gates, agents ──
export const definePolicy = take("definePolicy");
export const defineGate = take("defineGate");
export const can = take("can");
export const authorize = take("authorize");
export const agentCan = take("agentCan");
export const agentCanInKon = take("agentCanInKon");
export const isEffectiveAdmin = take("isEffectiveAdmin");
export const isAgent = take("isAgent");
export const isEffectiveStaff = take("isEffectiveStaff");
export const actsAsUserIn = take("actsAsUserIn");

// ── Validation ──
export const validateRequest = take("validateRequest");
export const validated = take("validated");
export const parseOrThrow = take("parseOrThrow");
export const isUuid = take("isUuid");
export const searchUnknownFields = take("searchUnknownFields");
export const validateAgainstFields = take("validateAgainstFields");

// ── Operations ──
export const defineKonSdk = take("defineKonSdk");
export const operationsRouter = take("operationsRouter");
export const defineOperation = take("defineOperation");

// ── Models ──
export const modelTable = take("modelTable");
export const modelOperations = take("modelOperations");
export const registerModelPolicies = take("registerModelPolicies");

// ── Database ──
export const asSystem = take("asSystem");
export const withSavepoint = take("withSavepoint");
export const attemptSql = take("attemptSql");
export const background = take("background");
export const repo = take("repo");
export const isInvalidInputSyntax = take("isInvalidInputSyntax");
export const eqEnum = take("eqEnum");

// ── Queue ──
export const queue = take("queue");
export const PermanentError = take("PermanentError");

// ── Links ──
export const link = take("link");
export const unlinkAll = take("unlinkAll");
export const neighbors = take("neighbors");

// ── HTTP ──
export const requireUser = take("requireUser");

// ── Live state ──
export const defineSyncedState = take("defineSyncedState");

// ── Mail ──
export const Mailer = take("Mailer");
export const mail = take("mail");
export const layout = take("layout");
export const heading = take("heading");
export const paragraph = take("paragraph");
export const button = take("button");
export const panel = take("panel");
export const mailTable = take("mailTable");
