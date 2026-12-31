/**
 * A run's answer as validated data (`output`)
 * ============================================================================
 *
 * The tool loop does not change. When the model has its final answer, it is asked
 * to write it as JSON for the caller's Zod schema (packages/engine/src/llm/
 * structured.ts: native mode, validation, two retries with the error), with the
 * whole conversation in front of it and its tools declared but not callable.
 *
 * These calls belong to the run: they spend from its token limit, their tokens are
 * counted, and the customer-data guard sees each of them. Everything returned here
 * is content (an error too: Zod quotes keys, and a schema's own messages may quote
 * values). The agent's filters go over its texts and the objects' keys, not over
 * numbers: a phone in a numeric field is not found.
 */

import { z, type ZodTypeAny } from "zod";

import { messageOf } from "../../../../packages/engine/src/errors";
import {
  checkAnswer,
  extractJson,
  generateStructured,
  toJsonSchema,
  type DiscardedAnswer,
  type StructuredProvider,
} from "../../../../packages/engine/src/llm/structured";
import type { RunLimits } from "../lib/run-settings";

import {
  processOutput,
  refusalFor,
  tokenLimitOf,
  type ProcessorConfig,
  type ProcessorFinding,
} from "./agent-processors";
import type { LLMMessage, LLMProviderAdapter, LLMResponse, LLMTool } from "./llm";

/** The shape a run's answer must have. */
export interface AgentOutput {
  name: string;
  schema: ZodTypeAny;
}

/** Standard JSON Schema for every provider: in OpenAPI's dialect, Claude could not answer `null`. */
const SCHEMA_TARGET = "draft-2020-12";
const MAX_SCHEMA_BYTES = 32 * 1024;

/** The model declined: the run's answer, not something to ask again. */
export const DECLINED = "The model declined to answer.";

/** What the run says when its token limit stops it. */
export const tokenLimitNotice = (maxTokens: number) =>
  `The run stopped at its token limit (${maxTokens}) before finishing.`;

/** `output.schema` as the providers get it. Never fails, whatever `output` is: `outputProblem` judges it. */
export const outputJsonSchema = (output: unknown) =>
  toJsonSchema((output as AgentOutput | null)?.schema as ZodTypeAny, "output", SCHEMA_TARGET);

/**
 * Why a run cannot have this output; `null` if it can. `jsonSchema` is
 * `outputJsonSchema(output)`, which never fails: here the conversion is tried
 * without its leniency, because a field the model cannot be told about would
 * only fail later, after paying for every attempt.
 */
export function outputProblem(output: unknown, jsonSchema: Record<string, unknown>): string | null {
  const { name, schema } = (output ?? {}) as Partial<AgentOutput>;
  if (typeof name !== "string" || !/^[a-z0-9-]{1,64}$/.test(name)) {
    return "output.name must be 1 to 64 lowercase letters, digits or hyphens.";
  }
  // By its parts, never `instanceof`: another copy of Zod 4 is as good as this one.
  if (!schema?._zod || typeof schema.safeParseAsync !== "function") {
    return "output.schema is not a Zod 4 schema (import z from @kitsuden/kon-sdk/zod).";
  }
  try {
    z.toJSONSchema(schema, { target: SCHEMA_TARGET, io: "input" });
  } catch (err) {
    return `output.schema cannot be turned into JSON Schema: ${messageOf(err)}`;
  }
  if (Buffer.byteLength(JSON.stringify(jsonSchema)) > MAX_SCHEMA_BYTES) {
    return "output.schema is over 32 KB as JSON Schema.";
  }
  return null;
}

/** What a person reads when the model declined, however the provider says it; undefined if it did not. */
export function refusalText({ finishReason, refusal, content }: LLMResponse): string | undefined {
  if (refusal) return refusal;
  if (finishReason === "refusal") return content || DECLINED;
  // What was written before the provider's filter stopped it is not an answer.
  return finishReason === "content_filter" ? DECLINED : undefined;
}

/** Why an answer that is not a refusal cannot be used, whatever it says; undefined if it can be read. */
function discarded({ finishReason, content }: LLMResponse): DiscardedAnswer | undefined {
  switch (finishReason) {
    case "schema_enforcement_failed":
      return { reason: "it did not follow the schema" };
    case "length":
    case "max_tokens":
    case "model_context_window_exceeded":
      return { reason: "it was cut at the token limit before its end, so it must be shorter" };
  }
  return content.trim() ? undefined : { reason: "it was empty" };
}

/** The conversation and what this phase adds to it, with a single system message: the first. */
function withAdded(conversation: LLMMessage[], added: LLMMessage[]): LLMMessage[] {
  if (added[0]?.role !== "system") return [...conversation, ...added];
  const [schemaPrompt, ...rest] = added;
  const [first, ...others] = conversation;
  if (first?.role !== "system") return [schemaPrompt!, ...conversation, ...rest];
  const system = { ...first, content: `${first.content}\n\n${schemaPrompt!.content}` };
  return [system, ...others, ...rest];
}

/** The agent's output filters over every text of a JSON value, its keys included. */
function filterTexts<T>(
  value: T,
  processors: ProcessorConfig[]
): { value: T; findings: ProcessorFinding[]; blocked?: ProcessorFinding } {
  const findings = new Map<string, ProcessorFinding>();
  let blocked: ProcessorFinding | undefined;
  const clean = (text: string) => {
    const result = processOutput(text, processors);
    blocked ??= result.tripwire;
    for (const finding of result.findings) findings.set(finding.reason, finding);
    return result.text;
  };
  const walk = (node: unknown): unknown => {
    if (typeof node === "string") return clean(node);
    if (Array.isArray(node)) return node.map(walk);
    if (!node || typeof node !== "object") return node;
    const taken = new Set<string>();
    return Object.fromEntries(
      Object.entries(node).map(([key, child]) => {
        const name = clean(key);
        // Two keys may be the same once redacted: neither entry is lost.
        let unique = name;
        for (let n = 2; taken.has(unique); n++) unique = `${name} ${n}`;
        taken.add(unique);
        return [unique, walk(child)];
      })
    );
  };
  return { value: walk(value) as T, findings: [...findings.values()], blocked };
}

export interface StructuredAnswer {
  /** The JSON of `data`; without it, the last text there was, or why the run stopped. */
  response: string;
  data?: unknown;
  outputError?: string;
  /** A filter withheld the answer, or the run's token limit stopped it. */
  blocked?: ProcessorFinding;
  /** What the filters found without blocking. */
  findings: ProcessorFinding[];
  tokensIn: number;
  tokensOut: number;
  model: string;
}

/**
 * Asks for the final answer of `conversation` in the shape of `output`. A failure to
 * get it is a result (`outputError`); only the provider's own errors are thrown.
 */
export async function structuredAnswer(args: {
  provider: Pick<LLMProviderAdapter, "name" | "defaultModel" | "structuredMode" | "complete">;
  /** The run's, ending in the model's answer if it wrote one. */
  conversation: LLMMessage[];
  tools: LLMTool[];
  output: AgentOutput;
  limits: RunLimits;
  /** The customer-data guard: every message list goes through it. */
  sendable(messages: LLMMessage[]): LLMMessage[];
  processors: ProcessorConfig[];
  /** What the run has spent so far, both ways: its token limit covers these calls too. */
  tokensSpent: number;
  /** The model that wrote the run's answer: reported if none is asked here. */
  answeredBy: string;
}): Promise<StructuredAnswer> {
  const { provider, conversation, tools, output, limits, processors } = args;
  const tokenLimit = tokenLimitOf(processors);
  // Native modes take only an object as the root: any other goes in the prompt.
  const rootKind = (await outputJsonSchema(output)).type === "object" ? "object" : "value";
  const native = provider.structuredMode === "json_schema" && rootKind === "object";

  const answer = conversation.at(-1);
  let lastText = answer?.role === "assistant" && !answer.toolCalls?.length ? answer.content : "";
  let stopped: string | undefined;
  const used = { tokensIn: 0, tokensOut: 0, model: args.answeredBy };

  const model: StructuredProvider = {
    name: provider.name,
    structuredMode: native ? "json_schema" : "prompt",
    async complete({ messages: added, schema }) {
      const spent = args.tokensSpent + used.tokensIn + used.tokensOut;
      if (tokenLimit?.strategy === "block" && spent > tokenLimit.maxTokens) {
        stopped = tokenLimitNotice(tokenLimit.maxTokens);
        return { text: "", tokensIn: 0, tokensOut: 0, discarded: { reason: stopped, final: true } };
      }
      const response = await provider.complete({
        model: provider.defaultModel,
        messages: args.sendable(withAdded(conversation, added)),
        temperature: limits.temperature,
        maxTokens: limits.maxOutputTokens,
        ...(tools.length > 0 ? { tools, toolChoice: "none" as const } : {}),
        ...(native ? { responseSchema: { name: output.name, schema } } : {}),
      });
      const { promptTokens: tokensIn, completionTokens: tokensOut } = response.usage;
      used.tokensIn += tokensIn;
      used.tokensOut += tokensOut;
      used.model = response.model;
      const declined = refusalText(response);
      const unusable =
        declined === undefined ? discarded(response) : { reason: DECLINED, final: true };
      // A refusal's text is for people to read; what else is discarded is not.
      if (declined !== undefined) lastText = declined;
      else if (!unusable) lastText = response.content;
      return { text: response.content, tokensIn, tokensOut, discarded: unusable };
    },
  };

  const result = await generateStructured(
    model,
    {
      messages: [
        {
          role: "user",
          content:
            `Now write your final answer to the request as JSON for "${output.name}", from what ` +
            "this conversation says. Reply only with the JSON, without calling tools.",
        },
      ],
      schema: output.schema,
      schemaName: output.name,
    },
    { schemaTarget: SCHEMA_TARGET, rootKind, tolerateSchemaErrors: true }
  );

  if (stopped !== undefined) {
    const reason = `token-limit: ${tokenLimit!.maxTokens}`;
    return {
      response: stopped,
      outputError: stopped,
      blocked: { processor: "token-limit", reason },
      findings: [],
      ...used,
    };
  }
  const withheld = (blocked: ProcessorFinding, findings: ProcessorFinding[]) => ({
    response: refusalFor(blocked, "answer"),
    blocked,
    findings,
    ...used,
  });

  if (!result.ok) {
    const { value, findings, blocked } = filterTexts(
      { response: lastText, outputError: result.error! },
      processors
    );
    return blocked ? withheld(blocked, findings) : { ...value, findings, ...used };
  }

  const { value, findings, blocked } = filterTexts(extractJson(result.raw!), processors);
  if (blocked) return withheld(blocked, findings);
  const response = JSON.stringify(value);
  // What a filter changed has to fit the schema as well.
  const checked = findings.length > 0 ? await checkAnswer(output.schema, value) : result;
  if (!checked.ok) {
    return {
      response,
      outputError: `The answer does not match the schema after the agent's filters:\n${checked.error}`,
      findings,
      ...used,
    };
  }
  return { response, data: checked.data, findings, ...used };
}
