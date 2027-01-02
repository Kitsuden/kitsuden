/**
 * Actions Engine - Type Definitions
 *
 * Unified type system for the Actions engine.
 * This replaces the separate types for workers and webhooks.
 */

import type { RuleCondition, RuleConfig, RuleMatch } from "@kitsuden/shared";

import type { actions, actionExecutions } from "../../db/schema";
import type { ActionExecutor } from "../sandbox/identity";

// ═══════════════════════════════════════════════════════════════════════════
// Database Types
// ═══════════════════════════════════════════════════════════════════════════

export type Action = typeof actions.$inferSelect;
export type ActionExecution = typeof actionExecutions.$inferSelect;

// ═══════════════════════════════════════════════════════════════════════════
// Action Types
// ═══════════════════════════════════════════════════════════════════════════

/** `rule`: a list of steps with conditions (lib/actions/rules.ts, docs/automation.md). */
export type ActionType = "code" | "webhook_out" | "webhook_in" | "agent" | "rule";
export type ActionTrigger = "manual" | "cron" | "event" | "http";

/**
 * Nobody is waiting for the answer: a cron, event or HTTP trigger. Then a write
 * that would be held for approval can be refused with an alternative instead
 * (lib/approvals.ts, "unattended"). An HTTP trigger has a caller, but it is a
 * machine (a provider's webhook) that will not come back for a pending
 * proposal. A manual run has a caller who can: a person in the panel, or the
 * agent that asked for it.
 */
export function unattendedRun(context: { trigger: ActionTrigger }): boolean {
  return context.trigger === "cron" || context.trigger === "event" || context.trigger === "http";
}

export type ActionStatus = "active" | "paused" | "error";

// ═══════════════════════════════════════════════════════════════════════════
// Trigger Configurations
// ═══════════════════════════════════════════════════════════════════════════

export interface CronTriggerConfig {
  cronExpression: string;
  timezone?: string;
}

export interface EventTriggerConfig {
  eventName: string; // "entry.created", "post.published", or a kon's own: "crm:deal.won"
  datasetId?: string; // Optional: filter by specific dataset
  /** Optional: the payload must meet these for the action to run (docs/automation.md). */
  conditions?: RuleCondition[];
  /** `all` (default): every condition; `any`: at least one. */
  match?: RuleMatch;
}

export interface HttpTriggerConfig {
  httpMethod: string; // "POST", "GET", "PUT", "DELETE"
  httpPath: string; // "/webhooks/stripe", "/custom/endpoint"
}

export type TriggerConfig =
  CronTriggerConfig | EventTriggerConfig | HttpTriggerConfig | Record<string, never>; // For manual triggers

// ═══════════════════════════════════════════════════════════════════════════
// Action Configurations
// ═══════════════════════════════════════════════════════════════════════════

export interface CodeActionConfig {
  code: string;
  timeoutMs?: number;
  memoryLimitMb?: number;
  envVars?: Record<string, string>;
  /** `kitsuden.api` scopes for the code; without them there is no API (docs/agents/sandbox.md). */
  scopes?: string[];
  /** Hosts that `fetch` may call (`api.example.com`, `*.example.com`). */
  fetchAllow?: string[];
  /** Maximum fetch + API calls per execution (50 by default, 500 at most). */
  maxCalls?: number;
  /** Hosts that may receive customer data; only a person sets it (docs/agents/egress.md). */
  customerDataHosts?: string[];
}

export interface WebhookOutConfig {
  url: string;
  headers?: Record<string, string>;
  secret?: string; // For HMAC signature
  retryPolicy?: {
    maxRetries: number;
    backoffMs: number;
  };
  /** Hosts that may receive customer data; only a person sets it (docs/agents/egress.md). */
  customerDataHosts?: string[];
  /** For other hosts: `redact` marked values (default) or `refuse` to send. */
  customerData?: "redact" | "refuse";
}

export interface WebhookInConfig {
  authType?: "none" | "hmac" | "bearer";
}

export interface AgentActionConfig {
  agentId: string;
  promptTemplate?: string;
  model?: string;
  /** Model hosts that may receive customer data; only a person sets it (docs/agents/egress.md). */
  customerDataHosts?: string[];
}

export type ActionConfig =
  | CodeActionConfig
  | WebhookOutConfig
  | WebhookInConfig
  | AgentActionConfig
  | RuleConfig
  | Record<string, unknown>;

// ═══════════════════════════════════════════════════════════════════════════
// Execution Context
// ═══════════════════════════════════════════════════════════════════════════

export interface ActionContext {
  // Action metadata
  actionId: string;
  actionName: string;
  actionType: ActionType;

  // Trigger information
  trigger: ActionTrigger;
  triggerEvent?: string;

  // Event payload (for event triggers)
  event?: {
    name: string;
    data: Record<string, unknown>;
    timestamp: string;
  };

  // HTTP request (for http triggers)
  request?: {
    method: string;
    path: string;
    headers: Record<string, string>;
    body: unknown;
    query: Record<string, string>;
    /** The body as it arrived: what an HMAC signature covers (webhook_in). */
    rawBody?: string;
  };

  /**
   * The request was authenticated before it got here (the public inbound route checks the
   * signature over the raw bytes and then drops the credential headers). Never taken from a
   * caller's body: `POST /api/actions/:id/execute` does not set it.
   */
  requestVerified?: boolean;

  // Environment variables
  env: Record<string, string>;

  /**
   * Who requested the execution (routes). Cron and events do not carry it: then
   * whoever created the action answers. It decides the identity of `kitsuden.api`
   * inside the sandbox (see lib/sandbox/identity.ts). It is NOT stored.
   */
  executor?: ActionExecutor;

  /**
   * A rule picking up after a `core:wait` (lib/actions/rules.ts): the step to start from, the
   * results of the earlier steps that have an id, and the execution where the rule started.
   */
  ruleResume?: RuleResume;

  // Execution metadata
  executionId: string;
  startedAt: Date;
}

export interface RuleResume {
  fromStep: number;
  results: Record<string, unknown>;
  rootExecutionId: string;
  /** How many waits this run already went through: a bound on the chain. */
  waits: number;
}

// ═══════════════════════════════════════════════════════════════════════════
// Execution Results
// ═══════════════════════════════════════════════════════════════════════════

export interface ActionResult {
  success: boolean;
  result?: unknown;
  logs?: string;
  error?: string;
  durationMs: number;
  memoryUsedBytes?: number;

  // For webhook_out actions
  httpResponse?: {
    statusCode: number;
    headers: Record<string, string>;
    body: unknown;
  };
  /** webhook_out: the request never got an answer (network, timeout): trying later may work. */
  unanswered?: boolean;
}

export interface ActionHandler {
  type: ActionType;
  execute(action: Action, context: ActionContext): Promise<ActionResult>;
}

// ═══════════════════════════════════════════════════════════════════════════
// API Types
// ═══════════════════════════════════════════════════════════════════════════

export interface CreateActionInput {
  name: string;
  slug?: string;
  description?: string;
  type: ActionType;
  trigger: ActionTrigger;
  triggerConfig?: TriggerConfig;
  config?: ActionConfig;
  status?: ActionStatus;
  /** Responsible account (from the session): see lib/sandbox/identity.ts. */
  createdById?: string | null;
}

export interface UpdateActionInput {
  name?: string;
  slug?: string;
  description?: string;
  trigger?: ActionTrigger;
  triggerConfig?: TriggerConfig;
  config?: ActionConfig;
  status?: ActionStatus;
}

export interface ActionListItem {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  type: ActionType;
  trigger: ActionTrigger;
  status: ActionStatus;
  lastExecutedAt: Date | null;
  executionCount: number;
  errorCount: number;
  createdAt: Date;
}
