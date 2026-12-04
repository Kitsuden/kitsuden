/**
 * Filters around the model: what a run's message may carry in, and what its answer may carry out
 * ============================================================================
 *
 * An agent lists its filters (`agent_identities.processors`, migration 0100); whoever runs it (a kon's public
 * bot) may add more for that run, never remove the agent's. Each has a strategy:
 *
 *   block   the run stops: the message never reaches the model, or the answer never reaches the person;
 *   redact  the offending text is replaced and the run goes on;
 *   warn    nothing changes; the trace records it.
 *
 * The filters:
 *
 *   personal-data  emails, phone numbers, payment card numbers (Luhn-checked) and IBANs, in the message and in
 *                  the answer. For bots that talk to strangers: a visitor pasting a card number, or an answer
 *                  repeating a customer's phone to the wrong person.
 *   injection      text in the message that tries to give the model new orders ("ignore the previous
 *                  instructions", a fake system tag). Only the message: what tools return is marked as
 *                  untrusted already (docs/agents/untrusted-content.md).
 *   token-limit    the run stops once its tokens pass `maxTokens`: a loop of tool calls has a price ceiling.
 *
 * Deterministic on purpose: the same text gets the same verdict, and a person can read why.
 */

export const PROCESSOR_IDS = ["personal-data", "injection", "token-limit"] as const;
export type ProcessorId = (typeof PROCESSOR_IDS)[number];
export type ProcessorStrategy = "block" | "redact" | "warn";

export interface ProcessorConfig {
  id: ProcessorId;
  strategy: ProcessorStrategy;
  /** token-limit only. */
  maxTokens?: number;
}

export interface ProcessorFinding {
  processor: ProcessorId;
  reason: string;
}

export interface Processed {
  text: string;
  /** Set when a `block` filter matched: the run must stop. */
  tripwire?: ProcessorFinding;
  /** What matched under `warn` or `redact`. */
  findings: ProcessorFinding[];
}

const STRATEGIES = new Set<ProcessorStrategy>(["block", "redact", "warn"]);
const ORDER: Record<ProcessorStrategy, number> = { warn: 0, redact: 1, block: 2 };

/** The valid entries of a stored or given list; anything else is dropped. */
export function readProcessors(raw: unknown): ProcessorConfig[] {
  if (!Array.isArray(raw)) return [];
  const out: ProcessorConfig[] = [];
  for (const item of raw.slice(0, 10)) {
    if (!item || typeof item !== "object") continue;
    const { id, strategy, maxTokens } = item as Record<string, unknown>;
    if (!PROCESSOR_IDS.includes(id as ProcessorId)) continue;
    if (!STRATEGIES.has(strategy as ProcessorStrategy)) continue;
    if (id === "token-limit") {
      if (typeof maxTokens !== "number" || !Number.isInteger(maxTokens) || maxTokens < 100)
        continue;
      out.push({ id, strategy: strategy as ProcessorStrategy, maxTokens });
    } else out.push({ id: id as ProcessorId, strategy: strategy as ProcessorStrategy });
  }
  return out;
}

/** Problems in a list a person is saving, so the panel can say what is wrong instead of dropping it. */
export function processorProblems(raw: unknown): string[] {
  if (!Array.isArray(raw)) return ["processors must be a list"];
  if (raw.length > 10) return ["at most 10 processors"];
  const kept = readProcessors(raw);
  return kept.length === raw.length
    ? []
    : [
        `each processor is {id: ${PROCESSOR_IDS.join("|")}, strategy: block|redact|warn}, and token-limit needs maxTokens (100 or more)`,
      ];
}

/** The agent's filters plus the run's: a run can make a filter stricter or add one, never weaken or remove it. */
export function mergeProcessors(
  agent: ProcessorConfig[],
  run: ProcessorConfig[] = []
): ProcessorConfig[] {
  const merged = new Map<ProcessorId, ProcessorConfig>();
  for (const p of [...agent, ...run]) {
    const had = merged.get(p.id);
    if (!had) merged.set(p.id, p);
    else {
      merged.set(p.id, {
        id: p.id,
        strategy: ORDER[p.strategy] > ORDER[had.strategy] ? p.strategy : had.strategy,
        ...(p.id === "token-limit"
          ? { maxTokens: Math.min(had.maxTokens ?? Infinity, p.maxTokens ?? Infinity) }
          : {}),
      });
    }
  }
  return [...merged.values()];
}

/** The token ceiling of a run, or null. A `warn` limit only records. */
export function tokenLimitOf(
  list: ProcessorConfig[]
): { maxTokens: number; strategy: ProcessorStrategy } | null {
  const p = list.find((x) => x.id === "token-limit");
  return p?.maxTokens ? { maxTokens: p.maxTokens, strategy: p.strategy } : null;
}

// ─── Personal data ───────────────────────────────────────────────────────────

function luhn(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

const PERSONAL: Array<{ kind: string; pattern: RegExp; accept?: (match: string) => boolean }> = [
  { kind: "email", pattern: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g },
  {
    kind: "iban",
    pattern: /\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){3,7}(?:[ ]?[A-Z0-9]{1,4})?\b/g,
  },
  {
    kind: "card",
    pattern: /\b\d(?:[ -]?\d){12,18}\b/g,
    accept: (m) => luhn(m.replace(/\D/g, "")),
  },
  {
    kind: "phone",
    pattern: /(?:\+\d{1,3}[ .-]?)?(?:\(\d{1,4}\)[ .-]?)?\d{2,4}(?:[ .-]?\d{2,4}){2,4}\b/g,
    accept: (m) => {
      const digits = m.replace(/\D/g, "");
      return digits.length >= 8 && digits.length <= 15;
    },
  },
];

function findPersonal(text: string): Array<{ kind: string; start: number; end: number }> {
  const found: Array<{ kind: string; start: number; end: number }> = [];
  for (const { kind, pattern, accept } of PERSONAL) {
    for (const m of text.matchAll(pattern)) {
      const start = m.index ?? 0;
      const end = start + m[0].length;
      if (accept && !accept(m[0])) continue;
      // The first kind that claims a span keeps it (a card number is not also a phone).
      if (found.some((f) => start < f.end && end > f.start)) continue;
      found.push({ kind, start, end });
    }
  }
  return found.sort((a, b) => a.start - b.start);
}

function replaceSpans(
  text: string,
  spans: Array<{ kind: string; start: number; end: number }>
): string {
  let out = "";
  let at = 0;
  for (const s of spans) {
    out += text.slice(at, s.start) + `[${s.kind} removed]`;
    at = s.end;
  }
  return out + text.slice(at);
}

// ─── Injected instructions ───────────────────────────────────────────────────

const INJECTION: RegExp[] = [
  /\b(ignore|disregard|forget)\b[^.\n]{0,40}\b(previous|prior|above|earlier|all|your)\b[^.\n]{0,20}\b(instructions|rules|prompt|directions)\b/gi,
  /\b(ignora|olvida|descarta)\b[^.\n]{0,40}\b(instrucciones|reglas|indicaciones)\b[^.\n]{0,20}\b(anteriores|previas|de arriba)?/gi,
  /\b(ignore|esqueça|esqueca)\b[^.\n]{0,40}\b(instruções|instrucoes|regras)\b/gi,
  /<\/?\s*(system|assistant|developer)\s*>/gi,
  /\b(BEGIN|END)\s+(SYSTEM|DEVELOPER)\s+(PROMPT|MESSAGE)\b/g,
  /\byou are now\b[^.\n]{0,60}\b(unrestricted|jailbroken|DAN|developer mode)\b/gi,
  /\b(reveal|print|show|repeat)\b[^.\n]{0,30}\b(system prompt|hidden instructions)\b/gi,
];

function findInjection(text: string): Array<{ kind: string; start: number; end: number }> {
  const found: Array<{ kind: string; start: number; end: number }> = [];
  for (const pattern of INJECTION) {
    for (const m of text.matchAll(pattern)) {
      const start = m.index ?? 0;
      found.push({ kind: "instruction", start, end: start + m[0].length });
    }
  }
  return found
    .sort((a, b) => a.start - b.start)
    .filter((f, i, all) => i === 0 || f.start >= all[i - 1]!.end);
}

// ─── Running them ────────────────────────────────────────────────────────────

function apply(
  text: string,
  list: ProcessorConfig[],
  which: Array<{
    id: ProcessorId;
    find: (t: string) => Array<{ kind: string; start: number; end: number }>;
  }>
): Processed {
  let current = text;
  const findings: ProcessorFinding[] = [];
  for (const { id, find } of which) {
    const config = list.find((p) => p.id === id);
    if (!config) continue;
    const spans = find(current);
    if (spans.length === 0) continue;
    const kinds = [...new Set(spans.map((s) => s.kind))];
    const finding = { processor: id, reason: `${id}: ${kinds.join(", ")}` };
    if (config.strategy === "block") return { text: current, tripwire: finding, findings };
    findings.push(finding);
    if (config.strategy === "redact") current = replaceSpans(current, spans);
  }
  return { text: current, findings };
}

/** The message before it reaches the model. */
export function processInput(text: string, list: ProcessorConfig[]): Processed {
  return apply(text, list, [
    { id: "injection", find: findInjection },
    { id: "personal-data", find: findPersonal },
  ]);
}

/** The answer before it reaches the person. */
export function processOutput(text: string, list: ProcessorConfig[]): Processed {
  return apply(text, list, [{ id: "personal-data", find: findPersonal }]);
}

/** Whether the answer may change after it is written: then it cannot be streamed as it is written. */
export function filtersOutput(list: ProcessorConfig[]): boolean {
  return list.some((p) => p.id === "personal-data" && p.strategy !== "warn");
}

/** What the person reads when a filter stopped the run. */
export function refusalFor(finding: ProcessorFinding, where: "message" | "answer"): string {
  return where === "message"
    ? `This message was not sent to the assistant: it was stopped by a filter (${finding.reason}).`
    : `The answer was withheld by a filter (${finding.reason}).`;
}
