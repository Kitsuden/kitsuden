/**
 * What each LLM provider puts on the wire for an output schema and
 * `toolChoice`, checked on the request body with fake clients (no network).
 */

import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { AnthropicProvider } from "../../apps/api/src/services/llm/anthropic-provider";
import { DeepSeekProvider } from "../../apps/api/src/services/llm/deepseek-provider";
import { OllamaProvider } from "../../apps/api/src/services/llm/ollama-provider";
import { OpenAIProvider } from "../../apps/api/src/services/llm/openai-provider";
import type { LLMProviderAdapter, LLMRequestOptions } from "../../apps/api/src/services/llm/types";
import { generateStructured, toJsonSchema } from "../../packages/engine/src/llm/structured";

// Request bodies are read field by field, across three SDKs.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Body = Record<string, any>;

const options: LLMRequestOptions = {
  system: "be brief",
  messages: [{ role: "user", content: "hi" }],
  maxTokens: 500,
  temperature: 0.2,
  topP: 0.9,
  tools: [
    {
      type: "function",
      function: {
        name: "look",
        description: "Looks",
        parameters: { type: "object", properties: { q: { type: "string" } } },
      },
    },
  ],
};

/** The SDKs are imported on first use: the fake takes the client's place before that. */
function inject(provider: LLMProviderAdapter, client: unknown): void {
  (provider as unknown as { clientPromise: Promise<unknown> }).clientPromise =
    Promise.resolve(client);
}

function openAiCompatible(Provider: typeof OpenAIProvider | typeof DeepSeekProvider) {
  const bodies: Body[] = [];
  const provider = new Provider({ apiKey: "test" });
  inject(provider, {
    chat: {
      completions: {
        create: async (body: Body) => {
          bodies.push(body);
          if (body.stream) return (async function* () {})();
          return { choices: [], model: "m" };
        },
      },
    },
  });
  return { provider, bodies };
}

describe("an OpenAI refusal", () => {
  const choice = { index: 0, finish_reason: "stop" };
  const refusing = (refusal?: string) => {
    const provider = new OpenAIProvider({ apiKey: "test" });
    const create = async (body: Body) =>
      body.stream
        ? (async function* () {
            for (const piece of refusal?.split(/(?= )/) ?? []) {
              yield { model: "m", choices: [{ index: 0, delta: { refusal: piece } }] };
            }
            yield { model: "m", choices: [{ ...choice, delta: {} }] };
          })()
        : { model: "m", choices: [{ ...choice, message: { content: null, refusal } }] };
    inject(provider, { chat: { completions: { create } } });
    return provider;
  };

  it("is told apart, whole or streamed, and the rest of the answer is as it was", async () => {
    const before = { content: "", finishReason: "stop" };
    for (const ask of [
      (p: OpenAIProvider) => p.complete(options),
      (p: OpenAIProvider) => p.completeStream(options, () => {}),
    ]) {
      expect(await ask(refusing("I will not."))).toMatchObject({
        ...before,
        refusal: "I will not.",
      });
      const plain = await ask(refusing());
      expect(plain).toMatchObject(before);
      expect(plain).not.toHaveProperty("refusal");
    }
  });
});

function ollama() {
  const bodies: Body[] = [];
  const provider = new OllamaProvider();
  inject(provider, {
    chat: async (body: Body) => {
      bodies.push(body);
      return { message: { content: "" } };
    },
  });
  return { provider, bodies };
}

const MESSAGE = {
  content: [{ type: "text", text: "{}" }],
  model: "claude-opus-5-5",
  stop_reason: "end_turn",
  usage: { input_tokens: 1, output_tokens: 2 },
};

function anthropic(fallbacks: boolean) {
  const api = () => ({
    create: vi.fn(async (_body: Body) => MESSAGE),
    stream: vi.fn((_body: Body) => ({ on: vi.fn(), finalMessage: async () => MESSAGE })),
  });
  const client = { messages: api(), beta: { messages: api() } };
  const provider = new AnthropicProvider({ apiKey: "test", fallbacks });
  inject(provider, client);
  const used = fallbacks ? client.beta.messages : client.messages;
  const sent = (): Body => (used.create.mock.calls[0] ?? used.stream.mock.calls[0])![0];
  return { provider, used, sent };
}

/** Every object node of a schema, at any depth. */
function nodes(value: unknown): Body[] {
  if (!value || typeof value !== "object") return [];
  const own = Array.isArray(value) ? [] : [value as Body];
  return [...own, ...Object.values(value).flatMap(nodes)];
}

const Answer = z.object({
  a: z.string().nullable(),
  b: z.number().min(1).optional(),
  list: z.array(z.object({ n: z.number().max(5) })).max(3),
});

async function responseSchema(schema: z.ZodTypeAny = Answer) {
  return { name: "answer", schema: await toJsonSchema(schema, "answer", "draft-2020-12") };
}

describe("without the new fields", () => {
  // Captured from the providers as they were before output schemas existed.
  const OPENAI =
    '"messages":[{"role":"system","content":"be brief"},{"role":"user","content":"hi"}],"temperature":0.2,"max_tokens":500,"top_p":0.9,"tools":[{"type":"function","function":{"name":"look","description":"Looks","parameters":{"type":"object","properties":{"q":{"type":"string"}}}}}]';
  const STREAM = ',"stream":true,"stream_options":{"include_usage":true}';
  const OLLAMA =
    '{"model":"llama3.2","messages":[{"role":"system","content":"be brief"},{"role":"user","content":"hi"}],"options":{"temperature":0.2,"num_predict":500,"top_p":0.9}}';
  const ANTHROPIC_TAIL =
    '"max_tokens":16000,"system":"be brief","messages":[{"role":"user","content":"hi"}],"tools":[{"name":"look","description":"Looks","input_schema":{"type":"object","properties":{"q":{"type":"string"}}}}]}';

  it.each([
    ["openai", OpenAIProvider, "gpt-4o-mini"],
    ["deepseek", DeepSeekProvider, "deepseek-chat"],
  ] as const)("%s sends the same body, whole and streamed", async (_, Provider, model) => {
    const { provider, bodies } = openAiCompatible(Provider);

    await provider.complete(options);
    await provider.completeStream(options, () => {});

    expect(bodies.map((b) => JSON.stringify(b))).toEqual([
      `{"model":"${model}",${OPENAI}}`,
      `{"model":"${model}",${OPENAI}${STREAM}}`,
    ]);
  });

  it("ollama sends the same body", async () => {
    const { provider, bodies } = ollama();

    await provider.complete(options);

    expect(JSON.stringify(bodies[0])).toBe(OLLAMA);
  });

  it.each([
    [false, `{"model":"claude-opus-5-5",${ANTHROPIC_TAIL}`],
    [
      true,
      `{"model":"claude-opus-5-5","betas":["server-side-fallback-2026-07-01"],"fallbacks":"default",${ANTHROPIC_TAIL}`,
    ],
  ])("anthropic sends the same body (fallbacks: %s)", async (fallbacks, expected) => {
    const { provider, sent } = anthropic(fallbacks);

    await provider.complete(options);

    expect(JSON.stringify(sent())).toBe(expected);
  });
});

describe("structuredMode", () => {
  it("says which providers take a schema natively", () => {
    expect(new OpenAIProvider().structuredMode).toBe("json_schema");
    expect(new AnthropicProvider().structuredMode).toBe("json_schema");
    expect(new DeepSeekProvider().structuredMode).toBe("prompt");
    expect(new OllamaProvider().structuredMode).toBe("prompt");
  });
});

describe("OpenAI", () => {
  it("sends the schema as response_format and tool_choice none, whole and streamed", async () => {
    const { provider, bodies } = openAiCompatible(OpenAIProvider);
    const schema = await responseSchema();
    const asked: LLMRequestOptions = { ...options, responseSchema: schema, toolChoice: "none" };

    await provider.complete(asked);
    await provider.completeStream(asked, () => {});

    expect(bodies).toHaveLength(2);
    for (const body of bodies) {
      expect(body.response_format).toEqual({
        type: "json_schema",
        json_schema: { name: "answer", schema: schema.schema, strict: false },
      });
      expect(body.tool_choice).toBe("none");
    }
  });

  it("leaves tool_choice out when there are no tools", async () => {
    const { provider, bodies } = openAiCompatible(OpenAIProvider);

    await provider.complete({ ...options, tools: undefined, toolChoice: "none" });

    expect(bodies[0]).not.toHaveProperty("tool_choice");
  });
});

describe("DeepSeek and Ollama", () => {
  it("DeepSeek does not send the schema, and does honor tool_choice", async () => {
    const plain = openAiCompatible(DeepSeekProvider);
    const asked = openAiCompatible(DeepSeekProvider);

    await plain.provider.complete(options);
    await asked.provider.complete({ ...options, responseSchema: await responseSchema() });
    await asked.provider.complete({ ...options, toolChoice: "none" });

    expect(asked.bodies[0]).toEqual(plain.bodies[0]);
    expect(asked.bodies[1]!.tool_choice).toBe("none");
  });

  it("Ollama's body does not change", async () => {
    const plain = ollama();
    const asked = ollama();

    await plain.provider.complete(options);
    await asked.provider.complete({
      ...options,
      responseSchema: await responseSchema(),
      toolChoice: "none",
    });

    expect(asked.bodies[0]).toEqual(plain.bodies[0]);
  });
});

describe("Anthropic", () => {
  it.each([
    ["plain API", false, 500],
    ["beta API with fallbacks", true, 500],
    ["streamed for a long output", false, 32_000],
    ["streamed with fallbacks", true, 32_000],
  ])("sends output_config.format (%s)", async (_, fallbacks, maxTokens) => {
    const { provider, sent } = anthropic(fallbacks);

    await provider.complete({
      ...options,
      maxTokens,
      responseSchema: await responseSchema(),
      toolChoice: "none",
    });

    const body = sent();
    expect(Object.keys(body.output_config)).toEqual(["format"]);
    expect(Object.keys(body.output_config.format)).toEqual(["type", "schema"]);
    expect(body.output_config.format.type).toBe("json_schema");
    expect(body.tool_choice).toEqual({ type: "none" });
    // The model's own thinking stays, and no tool is forced to carry the answer.
    expect(body).not.toHaveProperty("thinking");
    expect(body.tools.map((t: Body) => t.name)).toEqual(["look"]);
    expect(body.system).toBe("be brief");
  });

  it("sends it on completeStream too", async () => {
    const { provider, sent } = anthropic(false);

    await provider.completeStream({ ...options, responseSchema: await responseSchema() }, () => {});

    expect(sent().output_config.format.type).toBe("json_schema");
  });

  it("closes every object and keeps no limit the API refuses", async () => {
    const { provider, sent } = anthropic(false);

    await provider.complete({ ...options, responseSchema: await responseSchema() });

    const all = nodes(sent().output_config.format.schema);
    const objects = all.filter((n) => n.type === "object");
    expect(objects).toHaveLength(2);
    for (const node of objects) expect(node.additionalProperties).toBe(false);
    for (const node of all) {
      expect(node).not.toHaveProperty("nullable");
      expect(node).not.toHaveProperty("minimum");
      expect(node).not.toHaveProperty("maximum");
      expect(node).not.toHaveProperty("maxItems");
    }
    // Nullable stays nullable, and a removed limit is still told to the model.
    const { a, b } = sent().output_config.format.schema.properties;
    expect(a.type).toEqual(["string", "null"]);
    expect(b.description).toContain("minimum: 1");
  });

  it("keeps reused and nullable objects native", async () => {
    const { provider, sent } = anthropic(false);
    const Point = z.object({ x: z.number() }).meta({ id: "Point" });
    const schema = await responseSchema(z.object({ from: Point, to: Point.nullable() }));

    await provider.complete({ ...options, responseSchema: schema });

    const sentSchema = sent().output_config.format.schema;
    expect(sentSchema.$defs.Point.additionalProperties).toBe(false);
  });

  it("keeps plain, strict, nested and optional objects native", async () => {
    const { provider, sent } = anthropic(false);
    const Inner = z.object({ id: z.string(), note: z.string().optional() });
    const schema = await responseSchema(
      z.object({
        inner: Inner,
        list: z.array(Inner).optional(),
        maybe: Inner.nullable(),
        strict: z.strictObject({ id: z.string() }),
        empty: z.object({}),
      })
    );

    await provider.complete({ ...options, responseSchema: schema });

    expect(sent().output_config.format.type).toBe("json_schema");
    expect(sent().system).toBe("be brief");
  });

  it("leaves tool_choice out when there are no tools", async () => {
    const { provider, sent } = anthropic(false);

    await provider.complete({ ...options, tools: undefined, toolChoice: "none" });

    expect(sent()).not.toHaveProperty("tool_choice");
  });

  // Native mode cannot say these: forcing them through would change or refuse the request.
  it.each([
    ["a map", z.object({ counts: z.record(z.string(), z.number()) })],
    ["an untyped value", z.object({ anything: z.unknown() })],
    ["a map that may be null", z.object({ m: z.record(z.string(), z.string()).nullable() })],
    ["a tuple", z.object({ pair: z.tuple([z.string(), z.number()]) })],
    ["a root that is not an object", z.array(z.string())],
    ["a schema that refers to itself", recursive()],
    ["a recursive field", z.object({ tree: recursive() })],
    ["two schemas that refer to each other", z.object({ author: mutuallyRecursive() })],
    ["two checks on one string", z.object({ a: z.string().startsWith("a").endsWith("b") })],
    ["a loose object without keys", z.object({ o: z.looseObject({}) })],
    ["a passthrough object", z.object({ o: z.object({}).passthrough() })],
    ["a catchall without keys", z.object({ o: z.object({}).catchall(z.number()) })],
    ["a loose object with keys", z.object({ o: z.looseObject({ id: z.string() }) })],
    ["a catchall with keys", z.object({ o: z.object({ id: z.string() }).catchall(z.number()) })],
    ["a loose record", z.object({ o: z.looseRecord(z.string().regex(/^x/), z.number()) })],
  ])("asks for %s in the system prompt instead", async (_, zod) => {
    const { provider, sent } = anthropic(false);
    const schema = await responseSchema(zod);

    await provider.complete({ ...options, responseSchema: schema });

    expect(sent()).not.toHaveProperty("output_config");
    expect(sent().system).toContain("be brief\n\n");
    expect(sent().system).toContain(JSON.stringify(schema.schema));
  });
});

function mutuallyRecursive(): z.ZodTypeAny {
  const Author: z.ZodTypeAny = z
    .object({
      get books() {
        return z.array(Book);
      },
    })
    .meta({ id: "Author" });
  const Book: z.ZodTypeAny = z
    .object({
      get author() {
        return Author;
      },
    })
    .meta({ id: "Book" });
  return Author;
}

function recursive(): z.ZodTypeAny {
  const Tree: z.ZodTypeAny = z.object({
    get children() {
      return z.array(Tree);
    },
  });
  return Tree;
}

describe("toJsonSchema and generateStructured", () => {
  const Nullable = z.object({ a: z.string().nullable() });

  it("keep the OpenAPI dialect unless asked for another", async () => {
    const before = await toJsonSchema(Nullable, "x");
    expect((before.properties as Body).a).toEqual({ type: "string", nullable: true });

    const seen: Body[] = [];
    const provider = {
      name: "fake",
      structuredMode: "json_schema" as const,
      complete: async (request: { schema: Body }) => {
        seen.push(request.schema);
        return { text: '{"a":null}', tokensIn: 0, tokensOut: 0 };
      },
    };
    const input = { messages: [], schema: Nullable };
    await generateStructured(provider, input);
    await generateStructured(provider, input, { schemaTarget: "draft-2020-12" });

    expect(seen[0]).toEqual(before);
    expect(seen[1]).toEqual(await toJsonSchema(Nullable, "x", "draft-2020-12"));
    expect(seen[1]!.properties.a.type).toEqual(["string", "null"]);
  });
});
