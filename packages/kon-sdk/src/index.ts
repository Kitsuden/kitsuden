/**
 * @kitsuden/kon-sdk — the TYPES of what a kon may use from its host
 * ============================================================================
 *
 * This file is the source of `dist/index.d.ts` (scripts/build-types.mjs bundles it
 * into one self-contained declaration file) and the list of names `index.js` must
 * export (tests/unit/kon-sdk-host.test.ts checks that the two agree).
 *
 * It is NEVER executed. The values come from the Kitsuden server that loads the kon:
 * before importing any kon, the server registers its engine on
 * `globalThis[Symbol.for("kitsuden.kon-sdk.host")]`, and `index.js` reads it from
 * there. So a kon gets the very classes and functions the server uses
 * (`err instanceof AppError` holds on both sides), however many copies of this
 * package are installed.
 *
 * Adding a name here is a change of the public contract of every kon: add it to
 * `index.js` too, and keep it backwards compatible.
 */

// ── Errors ──
export {
  AppError,
  ErrorCode,
  postgresInputError,
  messageOf,
  sqlstateOf,
  respondError,
} from "../../engine/src/errors";
export type { ErrorCodeValue, ErrorEnvelope } from "../../engine/src/errors";

// ── Authorization: policies, gates, agents ──
export { definePolicy, defineGate, can, authorize } from "../../engine/src/authz";
export type { AuthzUser, PolicyRule, GateRule } from "../../engine/src/authz";
export {
  agentCan,
  agentCanInKon,
  isEffectiveAdmin,
  isAgent,
  isEffectiveStaff,
  actsAsUserIn,
} from "../../engine/src/effective-actor";

// ── Validation ──
export {
  validateRequest,
  validated,
  parseOrThrow,
  isUuid,
  searchUnknownFields,
} from "../../engine/src/validation";
export type { ValidationTarget, UnknownField } from "../../engine/src/validation";
export { validateAgainstFields } from "../../engine/src/field-compiler";

// ── Operations: declare once → REST + OpenAPI + MCP ──
export { defineKonSdk, operationsRouter } from "../../engine/src/operations";
export type { AnyOperation, SdkKonDefinition } from "../../engine/src/operations";
export { defineOperation } from "../../shared/src/index";
export type {
  KonOperation,
  OperationContext,
  ValidatedInput,
  OperationPermission,
  OperationOutput,
} from "../../shared/src/index";

// ── Models (DefineModel) ──
export { modelTable, modelOperations, registerModelPolicies } from "../../engine/src/models";

// ── Database: RLS transactions, repository, conditions ──
export { asSystem, withSavepoint, attemptSql, background } from "../../engine/src/rls-request";
export { repo, isInvalidInputSyntax } from "../../engine/src/repository";
export type { Repository, RepositoryOptions, PaginatedResult } from "../../engine/src/repository";
export { eqEnum } from "../../engine/src/db-conditions";

// ── Queue (Postgres outbox; names checked per kon) ──
export { konQueue as queue, PermanentError } from "../../engine/src/queue";
export type { QueueJob } from "../../engine/src/queue";

// ── Polymorphic links between entities of any kon ──
export { link, unlinkAll, neighbors } from "../../engine/src/links";
export type { EntityRef, LinkOptions, NeighborQuery } from "../../engine/src/links";

// ── HTTP contract of a kon route ──
export { requireUser } from "../../engine/src/http";
export type { KonRouteContext, KonUser, KonEnv, KonVariables } from "../../engine/src/http";

// ── Live state shared server ↔ panel ──
export { defineSyncedState } from "../../engine/src/state";

// ── Mail ──
export {
  Mailer,
  mail,
  layout,
  heading,
  paragraph,
  button,
  panel,
  table as mailTable,
} from "../../engine/src/mail";
export type { Mailable, SentMessage, MailDriver, Address } from "../../engine/src/mail";
