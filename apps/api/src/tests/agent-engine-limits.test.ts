/**
 * The engine runs with the agent's own model and limits (`run_settings`):
 * `runAgent` for real on the test Postgres, against a fake provider.
 */

import { createHash } from "node:crypto";

import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import { eq, inArray } from "drizzle-orm";

import { db } from "../db";
import { agentIdentities } from "../db/schema";
import { konAgentRunOptions } from "../lib/kon-setup";
import { effectiveLimits, type RunSettings } from "../lib/run-settings";
import { createAgent } from "../services/agent-auth";
import { cacheIdentity, runAgent, type AgentEngineOptions } from "../services/agent-engine";
import { rememberPausedRun, resumeRun } from "../services/agent-resume";

import { startFakeLlm, type FakeTurn } from "./helpers/fake-llm";
import { generateTestId, isDatabaseAvailable } from "./setup";

const ENV = [
  "KITSUDEN_LLM_MODEL",
  "OPENAI_MODEL",
  "ANTHROPIC_API_KEY",
  "AGENT_MAX_STEPS",
  "AGENT_MAX_OUTPUT_TOKENS",
] as const;
const saved = ENV.map((name) => [name, process.env[name]] as const);

let dbAvailable = false;
let llm: ReturnType<typeof startFakeLlm> | undefined;
const createdAgents: string[] = [];

/** A turn that asks for a tool: a run of these never reaches a final answer. */
const ASKS_FOR_A_TOOL: FakeTurn = {
  toolCalls: [{ name: "kitsuden_system_status", arguments: {} }],
};

async function newAgent(runSettings?: RunSettings) {
  const { agent } = await createAgent({
    name: `limits-${generateTestId()}`,
    scopes: ["mcp:connect", "mcp:read"],
    systemPrompt: "Engine limits.",
  });
  createdAgents.push(agent.id);
  if (runSettings) await setRunSettings(agent.id, runSettings);
  return agent.id;
}

async function setRunSettings(id: string, runSettings: RunSettings) {
  await db.update(agentIdentities).set({ runSettings }).where(eq(agentIdentities.id, id));
}

function run(agentId: string, options: Partial<AgentEngineOptions> = {}) {
  return runAgent({
    agentId,
    message: `question ${generateTestId()}`,
    enableMemory: false,
    enableBrainSearch: false,
    ...options,
  });
}

beforeAll(async () => {
  dbAvailable = await isDatabaseAvailable();
  for (const name of ENV) delete process.env[name];
});

afterEach(() => {
  llm?.stop();
  llm = undefined;
});

afterAll(async () => {
  for (const [name, value] of saved) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  if (createdAgents.length) {
    await db.delete(agentIdentities).where(inArray(agentIdentities.id, createdAgents));
  }
});

describe("the engine's limits", () => {
  it("without run settings: the usual model, tokens, temperature and 5 steps", async () => {
    if (!dbAvailable) return;
    llm = startFakeLlm([ASKS_FOR_A_TOOL]);
    const result = await run(await newAgent());
    expect(llm.requests).toHaveLength(5);
    expect(llm.requests[0]).toMatchObject({
      model: "gpt-4o-mini",
      max_tokens: 2048,
      temperature: 0.7,
    });
    expect(result.response).toBe(
      "I reached this agent's limit of 5 steps without a final answer. Please narrow your request."
    );
  });

  it("uses the agent's model and limits", async () => {
    if (!dbAvailable) return;
    llm = startFakeLlm([ASKS_FOR_A_TOOL]);
    const agentId = await newAgent({
      maxSteps: 8,
      maxOutputTokens: 4096,
      temperature: 0,
      model: "m1",
    });
    const result = await run(agentId);
    expect(llm.requests).toHaveLength(8);
    for (const request of llm.requests) {
      expect(request).toMatchObject({ model: "m1", max_tokens: 4096, temperature: 0 });
    }
    expect(result.model).toBe("m1");
    expect(result.response).toContain("8 steps");
  });

  it("lets a run lower the agent's limits, never raise them", async () => {
    if (!dbAvailable) return;
    const agentId = await newAgent({ maxSteps: 8 });

    llm = startFakeLlm([ASKS_FOR_A_TOOL]);
    await run(agentId, { limits: { maxSteps: 2, maxOutputTokens: 512 } });
    expect(llm.requests).toHaveLength(2);
    expect(llm.requests[0].max_tokens).toBe(512);
    llm.stop();

    llm = startFakeLlm([ASKS_FOR_A_TOOL]);
    await run(agentId, { limits: { maxSteps: 40, maxOutputTokens: 30_000 } });
    expect(llm.requests).toHaveLength(8);
    expect(llm.requests[0].max_tokens).toBe(2048);
  });

  it("keeps a run's limits when it continues after a decision", async () => {
    if (!dbAvailable) return;
    const agentId = await newAgent();
    const proposalId = crypto.randomUUID();
    await rememberPausedRun({
      proposalId,
      agentId,
      sessionId: crypto.randomUUID(),
      traceId: null,
      toolName: "kitsuden_create_record",
      options: { limits: { maxSteps: 2 } },
      resume: {},
    });
    llm = startFakeLlm([ASKS_FOR_A_TOOL]);
    await resumeRun({ proposalId, decision: "rejected" });
    expect(llm.requests).toHaveLength(2);
  });

  it("takes only numbers as a kon's run limits", () => {
    const options = konAgentRunOptions({
      agentId: "a",
      message: "m",
      limits: { maxSteps: 3, maxOutputTokens: "9000", temperature: 2 } as never,
    });
    expect(options.limits).toEqual({ maxSteps: 3 });
  });

  it("refuses a run whose provider has no key here, without calling another", async () => {
    if (!dbAvailable) return;
    llm = startFakeLlm([{ text: "from the wrong model" }]);
    const agentId = await newAgent({ provider: "anthropic" });
    await expect(run(agentId)).rejects.toThrow(
      "This agent uses the provider 'anthropic', which has no key on this server."
    );
    expect(llm.requests).toHaveLength(0);
  });
});

/**
 * On the key and scope themselves: `runAgent` records the message in the session
 * before reading the session's history, so a run without `history` is never
 * cacheable and no cache hit can be produced through it.
 */
describe("the engine's cache and the agent's settings", () => {
  const messages = [{ role: "user" as const, content: "what do I owe?" }];

  function identity(
    settings: RunSettings,
    asked?: AgentEngineOptions["limits"],
    model = settings.model ?? "gpt-4o-mini"
  ) {
    return cacheIdentity({
      agentId: "a1",
      provider: { name: "openai", defaultModel: model },
      messages,
      tools: [],
      written: "what do I owe?",
      settings,
      limits: effectiveLimits(settings, asked),
      asked,
    });
  }

  it("keeps the key and scope of an agent without settings", () => {
    const before = createHash("sha256")
      .update(
        JSON.stringify({
          provider: "openai",
          model: "gpt-4o-mini",
          messages,
          tools: [],
          written: "what do I owe?",
        })
      )
      .digest("hex");
    const expected = { key: `kitsuden:agent:cache:${before}`, scope: "a1:openai" };
    expect(identity({})).toEqual(expected);
    // Neither changes what a final answer says.
    expect(identity({ maxSteps: 8 }, { maxSteps: 2 })).toEqual(expected);
  });

  it("separates each model, temperature and answer length", () => {
    const all = [
      identity({}),
      identity({ model: "m1" }),
      identity({ model: "m2" }),
      identity({ temperature: 0 }),
      identity({ maxOutputTokens: 4096 }),
      identity({}, { maxOutputTokens: 512 }),
    ];
    expect(new Set(all.map((i) => i.key)).size).toBe(all.length);
    expect(new Set(all.map((i) => i.scope)).size).toBe(all.length);
  });
});
