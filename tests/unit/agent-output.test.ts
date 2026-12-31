/**
 * An agent run's answer as validated data (`ctx.agents.run({ output })`): what the model
 * is asked, how often, and what the caller gets when it never answers in shape.
 */
import { createRequire } from "node:module";

import { describe, expect, it } from "vitest";
import { z, type ZodTypeAny } from "zod";
import { z as zod3 } from "zod/v3";

import { outputProblem, structuredAnswer } from "../../apps/api/src/services/agent-output";
import type { ProcessorConfig } from "../../apps/api/src/services/agent-processors";
import type {
  LLMMessage,
  LLMProviderAdapter,
  LLMRequestOptions,
  LLMResponse,
  LLMTool,
} from "../../apps/api/src/services/llm";
import { toJsonSchema } from "../../packages/engine/src/llm/structured";

const Contact = z.object({ name: z.string(), age: z.number() });
const GOOD = '{"name":"Ada","age":36}';
const BAD = '{"name":"Ada","age":"thirty"}';

const TOOL: LLMTool = {
  type: "function",
  function: { name: "look_up", description: "Looks up", parameters: { type: "object" } },
};
const CONVERSATION: LLMMessage[] = [
  { role: "system", content: "You are the agent." },
  { role: "user", content: "Who is it?" },
  {
    role: "assistant",
    content: "",
    toolCalls: [{ id: "c1", type: "function", function: { name: "look_up", arguments: "{}" } }],
  },
  { role: "tool", content: "Ada, 36", toolCallId: "c1" },
  { role: "assistant", content: "It is Ada, who is 36.", providerContent: [{ type: "text" }] },
];

type Turn = string | { content: string; finishReason?: string; refusal?: string; tokens?: number };

/** A provider that answers `turns` in order, and keeps a copy of what it was sent. */
function fake(turns: Turn[], structuredMode: LLMProviderAdapter["structuredMode"] = "json_schema") {
  const requests: LLMRequestOptions[] = [];
  const provider: LLMProviderAdapter = {
    name: "openai",
    defaultModel: "configured",
    structuredMode,
    isConfigured: () => true,
    embed: async () => [],
    async complete(request): Promise<LLMResponse> {
      const turn = turns[requests.push(structuredClone(request)) - 1];
      if (turn === undefined) throw new Error("one call too many");
      const {
        content,
        finishReason = "stop",
        refusal,
        tokens = 10,
      } = typeof turn === "string" ? { content: turn } : turn;
      return {
        content,
        finishReason,
        ...(refusal === undefined ? {} : { refusal }),
        model: "answered",
        provider: "openai",
        usage: { promptTokens: tokens, completionTokens: 5, totalTokens: tokens + 5 },
      };
    },
  };
  return { provider, requests };
}

function ask(
  { provider }: ReturnType<typeof fake>,
  over: Partial<Parameters<typeof structuredAnswer>[0]> & { schema?: ZodTypeAny } = {}
) {
  const { schema = Contact, ...rest } = over;
  return structuredAnswer({
    provider,
    conversation: CONVERSATION,
    tools: [TOOL],
    output: { name: "contact", schema },
    limits: { maxSteps: 5, maxOutputTokens: 700, temperature: 0.2 },
    sendable: (messages) => messages,
    processors: [],
    tokensSpent: 0,
    answeredBy: "the-loops",
    ...rest,
  });
}

const contents = (request: LLMRequestOptions) => request.messages.map((m) => m.content).join("\n");

describe("an answer in shape", () => {
  it("the first time: the data, in one call that carries the whole conversation", async () => {
    const llm = fake([GOOD]);
    const answer = await ask(llm);
    expect(answer).toEqual({
      data: { name: "Ada", age: 36 },
      response: GOOD,
      findings: [],
      tokensIn: 10,
      tokensOut: 5,
      model: "answered",
    });
    expect(llm.requests).toHaveLength(1);
    const [request] = llm.requests;
    expect(request!.messages.slice(0, -1)).toEqual(CONVERSATION);
    expect(request!.messages.at(-1)).toMatchObject({ role: "user" });
    expect(request).toMatchObject({
      model: "configured",
      maxTokens: 700,
      temperature: 0.2,
      tools: [TOOL],
      toolChoice: "none",
    });
  });

  it("the schema goes as standard JSON Schema, not in OpenAPI's dialect", async () => {
    const llm = fake(['{"note":null}']);
    const answer = await ask(llm, { schema: z.object({ note: z.string().nullable() }) });
    expect(answer.data).toEqual({ note: null });
    expect(llm.requests[0]!.responseSchema).toMatchObject({
      name: "contact",
      schema: { type: "object", properties: { note: { type: ["string", "null"] } } },
    });
  });

  it("without tools, it says nothing about them", async () => {
    const llm = fake([GOOD]);
    await ask(llm, { tools: [] });
    expect(llm.requests[0]).not.toHaveProperty("tools");
    expect(llm.requests[0]).not.toHaveProperty("toolChoice");
  });

  it("data is what the schema makes of it; response is the JSON alone", async () => {
    const llm = fake(["Here it is, for ana@example.com:\n```json\n" + GOOD + "\n```"]);
    const schema = Contact.transform((c) => ({ ...c, seen: new Date(0) }));
    const answer = await ask(llm, { schema });
    expect(answer.data).toEqual({ name: "Ada", age: 36, seen: new Date(0) });
    expect(answer.response).toBe(GOOD);
  });
});

describe("a provider that only takes the schema in the prompt", () => {
  it("one system message, the first, with the agent's prompt and the schema", async () => {
    const llm = fake([BAD, GOOD], "prompt");
    expect((await ask(llm)).data).toEqual({ name: "Ada", age: 36 });
    for (const request of llm.requests) {
      expect(request.messages.map((m) => m.role).lastIndexOf("system")).toBe(0);
      expect(request.messages[0]!.content).toContain("You are the agent.");
      expect(request.messages[0]!.content).toContain('"age"');
      expect(request).not.toHaveProperty("responseSchema");
    }
  });

  it("also when the root is not an object, which the native modes refuse", async () => {
    const llm = fake(['["a","b"]']);
    expect((await ask(llm, { schema: z.array(z.string()) })).data).toEqual(["a", "b"]);
    expect(llm.requests[0]).not.toHaveProperty("responseSchema");
    expect(llm.requests[0]!.messages[0]!.content).toContain('"array"');
  });

  it("asks for an object only when the schema is one", async () => {
    const array = fake(["none", '["a"]'], "prompt");
    await ask(array, { schema: z.array(z.string()) });
    expect(contents(array.requests[1]!)).toContain("valid JSON value");
    expect(contents(array.requests[1]!)).toContain("only with the JSON value.");
    expect(contents(array.requests[1]!)).not.toMatch(/JSON object/);
    const object = fake(["none", GOOD], "prompt");
    await ask(object);
    expect(contents(object.requests[1]!)).toContain("valid JSON object");
    expect(contents(object.requests[1]!)).toContain("only with the JSON object.");
  });
});

describe("an answer out of shape", () => {
  it("is tried again with what was wrong", async () => {
    const llm = fake([BAD, GOOD]);
    const answer = await ask(llm);
    expect(answer).toMatchObject({ data: { name: "Ada", age: 36 }, tokensIn: 20, tokensOut: 10 });
    expect(llm.requests).toHaveLength(2);
    const added = llm.requests[1]!.messages.slice(CONVERSATION.length + 1);
    expect(added.map((m) => m.role)).toEqual(["assistant", "user"]);
    expect(added[0]!.content).toBe(BAD);
    expect(added[1]!.content).toContain("- age: Invalid input: expected number, received string");
  });

  it("three times: no data, why, and the last text", async () => {
    const llm = fake([BAD, "not json", '{"name":1}']);
    const answer = await ask(llm);
    expect(answer).not.toHaveProperty("data");
    expect(answer.outputError).toMatch(/^No valid output after 3 attempts/);
    expect(answer.outputError).toContain("- name:");
    expect(answer.response).toBe('{"name":1}');
    expect(llm.requests).toHaveLength(3);
  });

  it("a schema that throws on an answer counts as out of shape", async () => {
    const schema = z.object({ link: z.string().transform((s) => new URL(s).host) });
    const llm = fake(['{"link":"nowhere"}', '{"link":"https://example.com/a"}']);
    expect((await ask(llm, { schema })).data).toEqual({ link: "example.com" });
    expect(contents(llm.requests[1]!)).toContain("Invalid URL");
  });

  it("a check that has to wait is waited for, also after the filters", async () => {
    const schema = Contact.refine(async (c) => c.name !== "Ada", "nobody by that name");
    const llm = fake([GOOD, '{"name":"leo@example.com","age":3}']);
    const answer = await ask(llm, {
      schema,
      processors: [{ id: "personal-data", strategy: "redact" }],
    });
    expect(answer.data).toEqual({ name: "[email removed]", age: 3 });
    expect(contents(llm.requests[1]!)).toContain("nobody by that name");
    expect(llm.requests).toHaveLength(2);
  });
});

describe("an answer that cannot be used", () => {
  const cases = [
    { turn: { content: "half-an-ans", finishReason: "schema_enforcement_failed" }, says: /schema/ },
    { turn: { content: '{"name":"half', finishReason: "length" }, says: /cut .*token limit/ },
    // Cut where it happens to be valid: still cut.
    { turn: { content: GOOD, finishReason: "max_tokens" }, says: /cut .*token limit/ },
    { turn: { content: "  \n" }, says: /empty/ },
  ];
  for (const { turn, says } of cases) {
    it(`${turn.finishReason ?? "empty"}: a failed attempt, and it is not put back`, async () => {
      const llm = fake([turn, GOOD]);
      expect((await ask(llm)).data).toEqual({ name: "Ada", age: 36 });
      const added = llm.requests[1]!.messages.slice(CONVERSATION.length + 1);
      expect(added.map((m) => m.role)).toEqual(["user"]);
      expect(added[0]!.content).toMatch(says);
      if (turn.content.trim()) expect(contents(llm.requests[1]!)).not.toContain(turn.content);

      const never = await ask(fake([turn, turn, turn]));
      expect(never).not.toHaveProperty("data");
      expect(never.outputError).toMatch(/^No valid output after 3 attempts/);
      expect(never.outputError).toMatch(says);
      // The last text there was to read.
      expect(never.response).toBe("It is Ada, who is 36.");
    });
  }

  it("a refusal is final: it is not asked again", async () => {
    const llm = fake([BAD, { content: "The model declined.", finishReason: "refusal" }]);
    const answer = await ask(llm);
    expect(llm.requests).toHaveLength(2);
    expect(answer).not.toHaveProperty("data");
    expect(answer.outputError).toMatch(/declined/);
    expect(answer.response).toBe("The model declined.");
    expect(answer).toMatchObject({ tokensIn: 20, tokensOut: 10 });
  });

  it("nor is one as OpenAI reports it", async () => {
    for (const [turn, response] of [
      [{ content: "", refusal: "I will not." }, "I will not."],
      [
        { content: '{"name":"half', finishReason: "content_filter" },
        "The model declined to answer.",
      ],
    ] as const) {
      const llm = fake([turn]);
      const answer = await ask(llm);
      expect(llm.requests).toHaveLength(1);
      expect(answer).toMatchObject({ response, outputError: "The model declined to answer." });
      expect(answer).not.toHaveProperty("data");
    }
  });
});

describe("the agent's filters", () => {
  const personal = (strategy: ProcessorConfig["strategy"]): ProcessorConfig[] => [
    { id: "personal-data", strategy },
  ];
  const Person = z.object({ who: z.object({ mails: z.array(z.string()) }), n: z.number() });
  const MAILS = '{"who":{"mails":["ana@example.com","none"]},"n":1}';

  it("redact: every text of the object, and the response with it", async () => {
    const answer = await ask(fake([MAILS]), { schema: Person, processors: personal("redact") });
    expect(answer.data).toEqual({ who: { mails: ["[email removed]", "none"] }, n: 1 });
    expect(JSON.parse(answer.response)).toEqual(answer.data);
    expect(answer.findings).toEqual([
      { processor: "personal-data", reason: "personal-data: email" },
    ]);
  });

  it("redact: keys too, without losing an entry", async () => {
    const answer = await ask(fake(['{"ana@example.com":1,"leo@example.com":2,"__proto__":3}']), {
      schema: z.record(z.string(), z.number()),
      processors: personal("redact"),
    });
    expect(JSON.stringify(answer)).not.toContain("example.com");
    expect(Object.values(JSON.parse(answer.response)).sort()).toEqual([1, 2, 3]);
  });

  it("redact: what no longer fits the schema is not data", async () => {
    const llm = fake(['{"mail":"ana@example.com"}']);
    const schema = z.object({ mail: z.email() });
    const answer = await ask(llm, { schema, processors: personal("redact") });
    expect(answer).not.toHaveProperty("data");
    expect(answer.outputError).toContain("- mail:");
    expect(JSON.stringify(answer)).not.toContain("ana@example.com");
    // Asking again would bring the same text.
    expect(llm.requests).toHaveLength(1);
  });

  it("redact: the last text and the error, when there is no data", async () => {
    const schema = z.strictObject({ a: z.string() });
    const wrong = '{"ana@example.com":1}';
    const answer = await ask(fake([wrong, wrong, wrong]), {
      schema,
      processors: personal("redact"),
    });
    expect(answer.outputError).toContain("Unrecognized key");
    expect(answer.response).toBe('{"[email removed]":1}');
    expect(JSON.stringify(answer)).not.toContain("ana@example.com");
  });

  it("block: nothing of it, in shape or not", async () => {
    const reason = { processor: "personal-data", reason: "personal-data: email" };
    const good = await ask(fake([MAILS]), { schema: Person, processors: personal("block") });
    const wrong = await ask(fake([MAILS, MAILS, MAILS]), { processors: personal("block") });
    for (const answer of [good, wrong]) {
      expect(answer.blocked).toEqual(reason);
      expect(answer).not.toHaveProperty("data");
      expect(answer.response).toContain("withheld");
      expect(JSON.stringify(answer)).not.toContain("ana@example.com");
    }
  });

  it("warn: the data as it is, and the finding", async () => {
    const answer = await ask(fake([MAILS]), { schema: Person, processors: personal("warn") });
    expect(answer.data).toEqual(JSON.parse(MAILS));
    expect(answer.findings).toHaveLength(1);
  });
});

describe("the run's token limit", () => {
  const limit = (strategy: ProcessorConfig["strategy"]): ProcessorConfig[] => [
    { id: "token-limit", strategy, maxTokens: 100 },
  ];
  const stopped = {
    outputError: expect.stringContaining("token limit (100)"),
    blocked: { processor: "token-limit", reason: "token-limit: 100" },
  };

  it("already passed: the model is not called", async () => {
    const llm = fake([]);
    const answer = await ask(llm, { processors: limit("block"), tokensSpent: 101 });
    expect(answer).toMatchObject({
      ...stopped,
      tokensIn: 0,
      tokensOut: 0,
      model: "the-loops",
    });
    expect(answer).not.toHaveProperty("data");
    expect(llm.requests).toHaveLength(0);
  });

  it("passed between two attempts: no more calls, and what was spent counts", async () => {
    const llm = fake([{ content: BAD, tokens: 90 }]);
    const answer = await ask(llm, { processors: limit("block"), tokensSpent: 10 });
    expect(answer).toMatchObject({ ...stopped, tokensIn: 90, tokensOut: 5 });
    expect(llm.requests).toHaveLength(1);
  });

  it("passed by the answer itself: it is already paid for", async () => {
    const llm = fake([{ content: GOOD, tokens: 500 }]);
    expect((await ask(llm, { processors: limit("block") })).data).toEqual({ name: "Ada", age: 36 });
  });

  it("a limit that only warns stops nothing", async () => {
    const llm = fake([BAD, GOOD]);
    const answer = await ask(llm, { processors: limit("warn"), tokensSpent: 1000 });
    expect(answer.data).toEqual({ name: "Ada", age: 36 });
  });
});

describe("the customer-data guard", () => {
  it("sees every message list, and the model gets what it returns", async () => {
    const llm = fake([BAD, BAD, GOOD], "prompt");
    const seen: LLMMessage[][] = [];
    await ask(llm, {
      sendable: (messages) => {
        seen.push(structuredClone(messages));
        return messages.map((m) => ({ ...m, content: m.content.replaceAll("Ada", "[cut]") }));
      },
    });
    expect(seen).toHaveLength(3);
    expect(JSON.stringify(seen)).toContain("Ada");
    expect(llm.requests).toHaveLength(3);
    expect(JSON.stringify(llm.requests)).not.toContain("Ada");
    expect(contents(llm.requests[2]!)).toContain("[cut]");
  });
});

describe("what is refused as an output", () => {
  const problem = async (output: { name: unknown; schema: unknown }) =>
    outputProblem(
      output,
      await toJsonSchema(output.schema as ZodTypeAny, "output", "draft-2020-12")
    );

  it("nothing wrong", async () => {
    expect(await problem({ name: "contact-2", schema: Contact })).toBeNull();
    expect(await problem({ name: "a".repeat(64), schema: z.array(z.any()) })).toBeNull();
  });

  it("a name with anything but lowercase letters, digits and hyphens, or too long", async () => {
    for (const name of ["Bad Name", "", "a".repeat(65), "contact\n", undefined, 1]) {
      expect(await problem({ name, schema: Contact }), String(name)).toMatch(/output\.name/);
    }
    expect(outputProblem(null, {})).toMatch(/output\.name/);
  });

  it("a schema over 32 KB as JSON Schema", async () => {
    const of = (length: number) => z.object({ a: z.string().describe("é".repeat(length)) });
    // Two bytes each.
    expect(await problem({ name: "big", schema: of(33 * 512) })).toMatch(/32 KB/);
    expect(await problem({ name: "big", schema: of(31 * 512) })).toBeNull();
  });

  it("a schema that has no JSON Schema", async () => {
    const schema = z.object({ when: z.date() });
    expect(await problem({ name: "x", schema })).toMatch(
      /Date cannot be represented in JSON Schema/
    );
  });

  it("another copy of Zod 4 works; Zod 3, or something else, is refused by name", async () => {
    // The CommonJS build is a second copy, with its own classes.
    const other = createRequire(import.meta.url)("zod").z as typeof z;
    expect(other).not.toBe(z);
    const schema = other.object({ name: other.string(), age: other.number().nullable() });
    expect(await problem({ name: "x", schema })).toBeNull();
    const llm = fake(['{"name":"Ada"}', '{"name":"Ada","age":null}']);
    expect((await ask(llm, { schema })).data).toEqual({ name: "Ada", age: null });
    expect(llm.requests[0]!.responseSchema!.schema).toMatchObject({
      properties: { age: { type: ["number", "null"] } },
    });
    expect(contents(llm.requests[1]!)).toContain("- age:");

    for (const foreign of [
      zod3.object({ a: zod3.string() }),
      { safeParse: () => ({}) },
      undefined,
    ]) {
      expect(await problem({ name: "x", schema: foreign })).toMatch(/not a Zod 4 schema/);
    }
  });
});
