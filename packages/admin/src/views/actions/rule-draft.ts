/**
 * A rule as the panel's editor holds it, and back (docs/automation.md)
 * ============================================================================
 *
 * The editor works on drafts: texts the person types, rows of conditions, a wait as an amount and a
 * unit. `toRule` turns a draft into what `POST /api/actions` stores, and says what is wrong instead
 * when something does not parse; `fromRule` reads a stored rule back. The server checks the result
 * again (`ruleProblem`): this module only keeps the person from sending what cannot work.
 */
import {
  BRANCH_HANDLER,
  RULE_END,
  ruleConfigProblem,
  WAIT_HANDLER,
  type RuleCondition,
  type RuleStep,
} from "@kitsuden/shared";

export interface ConditionDraft {
  field: string;
  op: string;
  value: string;
}

export type WaitUnit = "seconds" | "minutes" | "hours" | "days";

export interface StepDraft {
  /** Stable key for the list, not stored. */
  key: number;
  id: string;
  handler: string;
  /** Config of a working step, as JSON text. */
  configText: string;
  continueOnError: boolean;
  conditions: ConditionDraft[];
  match: "all" | "any";
  /** "" = the next step. */
  then: string;
  else: string;
  waitMode: "duration" | "until";
  amount: string;
  unit: WaitUnit;
  until: string;
}

export type RuleTrigger = "event" | "cron" | "manual";

export interface RuleDraft {
  name: string;
  description: string;
  trigger: RuleTrigger;
  eventName: string;
  cronExpression: string;
  conditions: ConditionDraft[];
  match: "all" | "any";
  steps: StepDraft[];
}

/** A stored rule as `GET /api/actions` lists it: what the editor opens. */
export interface EditableRule {
  id: string;
  name: string;
  description?: string | null;
  trigger: string;
  triggerConfig?: Record<string, unknown> | null;
  config?: Record<string, unknown> | null;
}

export interface StoredRule {
  name: string;
  description?: string;
  type: "rule";
  trigger: RuleTrigger;
  triggerConfig: Record<string, unknown>;
  config: { steps: RuleStep[] };
}

let nextKey = 1;

export function emptyStep(handler = "core:webhook"): StepDraft {
  return {
    key: nextKey++,
    id: "",
    handler,
    configText: handler === BRANCH_HANDLER || handler === WAIT_HANDLER ? "" : "{}",
    continueOnError: false,
    conditions: handler === BRANCH_HANDLER ? [{ field: "", op: "eq", value: "" }] : [],
    match: "all",
    then: "",
    else: RULE_END,
    waitMode: "duration",
    amount: "1",
    unit: "hours",
    until: "",
  };
}

export function emptyRule(): RuleDraft {
  return {
    name: "",
    description: "",
    trigger: "event",
    eventName: "",
    cronExpression: "0 * * * *",
    conditions: [],
    match: "all",
    steps: [emptyStep()],
  };
}

/** A condition's value as typed: JSON when it parses (`500`, `true`, `["a"]`), text otherwise. */
export function parseValue(text: string): unknown {
  const trimmed = text.trim();
  if (trimmed === "") return undefined;
  try {
    return JSON.parse(trimmed);
  } catch {
    return text;
  }
}

function showValue(value: unknown): string {
  if (value === undefined) return "";
  return typeof value === "string" ? value : JSON.stringify(value);
}

export function toConditions(rows: ConditionDraft[]): RuleCondition[] {
  return rows
    .filter((row) => row.field.trim() !== "")
    .map((row) => {
      const value = parseValue(row.value);
      return {
        field: row.field.trim(),
        op: row.op,
        ...(value === undefined ? {} : { value }),
      } as RuleCondition;
    });
}

function fromConditions(list: unknown): ConditionDraft[] {
  if (!Array.isArray(list)) return [];
  return list.map((c: Partial<RuleCondition>) => ({
    field: String(c?.field ?? ""),
    op: String(c?.op ?? "eq"),
    value: showValue(c?.value),
  }));
}

const UNIT_SECONDS: Record<WaitUnit, number> = {
  seconds: 1,
  minutes: 60,
  hours: 3600,
  days: 86_400,
};

/** A stored wait as an amount and the largest unit it divides into. */
function fromWait(
  config: Record<string, unknown>
): Pick<StepDraft, "waitMode" | "amount" | "unit" | "until"> {
  if (typeof config.until === "string") {
    return { waitMode: "until", amount: "1", unit: "hours", until: config.until };
  }
  let seconds = 0;
  for (const unit of Object.keys(UNIT_SECONDS) as WaitUnit[]) {
    const n = Number(config[unit]);
    if (Number.isFinite(n) && n > 0) seconds += n * UNIT_SECONDS[unit];
  }
  const unit =
    (["days", "hours", "minutes"] as WaitUnit[]).find(
      (u) => seconds > 0 && seconds % UNIT_SECONDS[u] === 0
    ) ?? "seconds";
  return {
    waitMode: "duration",
    amount: String(seconds / UNIT_SECONDS[unit] || 1),
    unit,
    until: "",
  };
}

export function fromRule(action: {
  name: string;
  description?: string | null;
  trigger: string;
  triggerConfig?: Record<string, unknown> | null;
  config?: Record<string, unknown> | null;
}): RuleDraft {
  const trigger =
    (["event", "cron", "manual"] as const).find((v) => v === action.trigger) ?? "manual";
  const tc = action.triggerConfig ?? {};
  const stored = Array.isArray(action.config?.steps) ? (action.config!.steps as RuleStep[]) : [];
  return {
    name: action.name,
    description: action.description ?? "",
    trigger,
    eventName: typeof tc.eventName === "string" ? tc.eventName : "",
    cronExpression: typeof tc.cronExpression === "string" ? tc.cronExpression : "0 * * * *",
    conditions: fromConditions(tc.conditions),
    match: tc.match === "any" ? "any" : "all",
    steps: stored.map((step) => {
      const draft = emptyStep(step.handler);
      const config = (step.config ?? {}) as Record<string, unknown>;
      draft.id = step.id ?? "";
      draft.continueOnError = step.continueOnError === true;
      if (step.handler === BRANCH_HANDLER) {
        draft.conditions = fromConditions(config.conditions);
        draft.match = config.match === "any" ? "any" : "all";
        draft.then = typeof config.then === "string" ? config.then : "";
        draft.else = typeof config.else === "string" ? config.else : "";
      } else if (step.handler === WAIT_HANDLER) {
        Object.assign(draft, fromWait(config));
      } else {
        draft.configText = JSON.stringify(config, null, 2);
      }
      return draft;
    }),
  };
}

/** One step as stored, or why it cannot be. */
function toStep(draft: StepDraft, index: number): RuleStep | string {
  const base: RuleStep = {
    ...(draft.id.trim() ? { id: draft.id.trim() } : {}),
    handler: draft.handler,
  };
  if (draft.handler === BRANCH_HANDLER) {
    return {
      ...base,
      config: {
        conditions: toConditions(draft.conditions),
        ...(draft.match === "any" ? { match: "any" } : {}),
        ...(draft.then ? { then: draft.then } : {}),
        ...(draft.else ? { else: draft.else } : {}),
      },
    };
  }
  if (draft.handler === WAIT_HANDLER) {
    if (draft.waitMode === "until") return { ...base, config: { until: draft.until.trim() } };
    const amount = Number(draft.amount);
    if (!Number.isFinite(amount) || amount <= 0)
      return `step ${index + 1}: the wait needs an amount above 0`;
    return { ...base, config: { [draft.unit]: amount } };
  }
  let config: unknown;
  try {
    config = draft.configText.trim() === "" ? {} : JSON.parse(draft.configText);
  } catch {
    return `step ${index + 1}: the config is not valid JSON`;
  }
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    return `step ${index + 1}: the config must be a JSON object`;
  }
  return {
    ...base,
    config: config as Record<string, unknown>,
    ...(draft.continueOnError ? { continueOnError: true } : {}),
  };
}

/** What the API stores, or the first reason it cannot be sent. */
export function toRule(draft: RuleDraft): { rule: StoredRule } | { problem: string } {
  if (!draft.name.trim()) return { problem: "the rule needs a name" };
  if (draft.trigger === "event" && !draft.eventName.trim())
    return { problem: "choose the event that starts the rule" };
  if (draft.trigger === "cron" && !draft.cronExpression.trim())
    return { problem: "write the cron expression" };
  const steps: RuleStep[] = [];
  for (const [index, step] of draft.steps.entries()) {
    const built = toStep(step, index);
    if (typeof built === "string") return { problem: built };
    steps.push(built);
  }
  const problem = ruleConfigProblem({ steps });
  if (problem) return { problem };
  const conditions = toConditions(draft.conditions);
  const triggerConfig: Record<string, unknown> = {
    ...(draft.trigger === "event" ? { eventName: draft.eventName.trim() } : {}),
    ...(draft.trigger === "cron" ? { cronExpression: draft.cronExpression.trim() } : {}),
    ...(conditions.length > 0 ? { conditions } : {}),
    ...(conditions.length > 1 && draft.match === "any" ? { match: "any" } : {}),
  };
  return {
    rule: {
      name: draft.name.trim(),
      ...(draft.description.trim() ? { description: draft.description.trim() } : {}),
      type: "rule",
      trigger: draft.trigger,
      triggerConfig,
      config: { steps },
    },
  };
}

/** The steps a branch at `index` may jump to: later steps that have an id. */
export function laterTargets(
  steps: StepDraft[],
  index: number
): Array<{ id: string; position: number }> {
  return steps
    .map((step, position) => ({ id: step.id.trim(), position }))
    .filter((s) => s.position > index && s.id !== "");
}
