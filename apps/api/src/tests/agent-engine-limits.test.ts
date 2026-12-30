/**
 * The engine runs with the agent's own model and limits (`run_settings`):
 * `runAgent` for real on the test Postgres, against a fake provider.
 */

import { createHash } from "node:crypto";

import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import { and, eq, inArray } from "drizzle-orm";

import { db } from "../db";
import { agentIdentities, agentProposals, agentRunResumes, agentTraces } from "../db/schema";
import { approvalsSnapshot, saveAgentMode, saveApprovalsConfig } from "../lib/approvals";
import { konAgentRunOptions } from "../lib/kon-setup";
import { effectiveLimits, type RunSettings } from "../lib/run-settings";
import { createAgent } from "../services/agent-auth";
import { cacheIdentity, runAgent, type AgentEngineOptions } from "../services/agent-engine";
import type { ProcessorConfig } from "../services/agent-processors";
import { rememberPausedRun, resumeRun, type ResumableRunOptions } from "../services/agent-resume";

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

describe("a run that continues after a decision", () => {
  const WRITE = "kitsuden_create_record";
  const writes = (title: string): FakeTurn => ({
    toolCalls: [{ name: WRITE, arguments: { collection: "nowhere", data: { title } } }],
  });
  let before = false;
  beforeAll(async () => {
    if (!dbAvailable) return;
    before = (await approvalsSnapshot()).config.enabled;
    await saveApprovalsConfig({ enabled: true }, "agent-engine-limits");
  });
  afterAll(async () => {
    if (dbAvailable) await saveApprovalsConfig({ enabled: before }, "agent-engine-limits");
  });

  it("keeps what its caller set: limits, tools and filters, each time it continues", async () => {
    if (!dbAvailable) return;
    const { agent } = await createAgent({
      name: `resume-${generateTestId()}`,
      scopes: ["mcp:connect", "mcp:read", "mcp:write"],
    });
    createdAgents.push(agent.id);
    await saveAgentMode(agent.id, "propose", "agent-engine-limits");
    const waiting = async () => {
      const [row] = await db
        .select()
        .from(agentRunResumes)
        .where(and(eq(agentRunResumes.agentId, agent.id), eq(agentRunResumes.status, "waiting")));
      return row!;
    };
    const mail = "somebody@example.com";
    const caller = {
      allowedTools: [WRITE],
      limits: { maxSteps: 2, maxOutputTokens: 512 },
      processors: [{ id: "personal-data" as const, strategy: "redact" as const }],
    };

    // As a kon starts it, paused on a write.
    llm = startFakeLlm([writes("one"), { text: `write to ${mail}` }]);
    const paused = await runAgent(
      konAgentRunOptions({ agentId: agent.id, message: "go", resume: { queue: "x" }, ...caller })
    );
    expect(paused.response).toBe("write to [email removed]");
    llm.stop();
    const first = await waiting();
    expect(first.runOptions).toEqual(caller);

    // It continues and is paused again, until the steps its caller gave it run out.
    llm = startFakeLlm([writes("two")]);
    const again = await resumeRun({ proposalId: first.proposalId, decision: "rejected" });
    expect(again!.response).toContain("limit of 2 steps");
    expect(llm.requests).toHaveLength(2);
    for (const request of llm.requests) {
      expect(request.max_tokens).toBe(512);
      expect(request.tools.map((t: { function: { name: string } }) => t.function.name)).toEqual([
        WRITE,
      ]);
    }
    llm.stop();
    const second = await waiting();
    expect(second.proposalId).not.toBe(first.proposalId);
    expect(second.runOptions).toEqual(caller);

    llm = startFakeLlm([{ text: `write to ${mail}` }]);
    const last = await resumeRun({ proposalId: second.proposalId, decision: "rejected" });
    expect(last!.response).toBe("write to [email removed]");
  });

  /** A run paused with these options, as an earlier version may have stored them. */
  async function pausedWith(
    runOptions: ResumableRunOptions,
    { id, own }: { id?: string; own?: ProcessorConfig[] } = {}
  ) {
    const agentId = await newAgent();
    if (own) {
      await db
        .update(agentIdentities)
        .set({ processors: own })
        .where(eq(agentIdentities.id, agentId));
    }
    const [proposal] = await db
      .insert(agentProposals)
      .values({
        ...(id ? { id } : {}),
        agentId,
        channel: "mcp",
        method: "POST",
        path: `mcp:${WRITE}`,
        fingerprint: generateTestId(),
        reason: "sensitive",
        expiresAt: new Date(Date.now() + 3_600_000),
      })
      .returning({ id: agentProposals.id });
    const proposalId = proposal!.id;
    await rememberPausedRun({
      proposalId,
      agentId,
      sessionId: crypto.randomUUID(),
      traceId: null,
      toolName: WRITE,
      options: {},
      resume: {},
    });
    await db
      .update(agentRunResumes)
      .set({ runOptions })
      .where(eq(agentRunResumes.proposalId, proposalId));
    return proposalId;
  }
  const status = "kitsuden_system_status";
  const offered = () =>
    (llm!.requests[0].tools ?? []).map((t: { function: { name: string } }) => t.function.name);

  it.each(["all", "kon:nope, all"])(
    "with the toolset %j, which narrowed nothing when it was stored, it has its usual tools",
    async (toolset) => {
      if (!dbAvailable) return;
      const proposalId = await pausedWith({ toolset });
      llm = startFakeLlm([{ text: "done" }]);
      expect((await resumeRun({ proposalId, decision: "rejected" }))!.response).toBe("done");
      expect(offered()).toContain(status);
      expect(offered().length).toBeGreaterThan(1);
      llm.stop();
      // What did narrow it still does.
      const narrowed = await pausedWith({ toolset, allowedTools: [status] });
      llm = startFakeLlm([{ text: "done" }]);
      await resumeRun({ proposalId: narrowed, decision: "rejected" });
      expect(offered()).toEqual([status]);
    }
  );

  it("with a kon's toolset, only its tools", async () => {
    if (!dbAvailable) return;
    const proposalId = await pausedWith({ toolset: "kon:nope" });
    llm = startFakeLlm([{ text: "done" }]);
    await resumeRun({ proposalId, decision: "rejected" });
    expect(offered()).toEqual([]);
  });

  /** An id that reads as a phone number, as one in eight does. */
  const LIKE_A_PHONE = "72068857-a68e-4f57-a178-548bf3a1f46a";
  const mail = "somebody@example.com";
  const filters = (strategy: "block" | "redact"): ProcessorConfig[] => [
    { id: "personal-data", strategy },
    { id: "injection", strategy },
  ];
  /** The last message the model got. */
  const asked = () => JSON.stringify(llm!.requests[0].messages.at(-1));

  describe.each(["block", "redact"] as const)("with filters that %s", (strategy) => {
    it.each(["the caller's", "the agent's"])(
      "%s do not run on the decision, which the core writes, but do on the answer",
      async (whose) => {
        if (!dbAvailable) return;
        const list = filters(strategy);
        const forget = async () => {
          await db.delete(agentRunResumes).where(eq(agentRunResumes.proposalId, LIKE_A_PHONE));
          await db.delete(agentProposals).where(eq(agentProposals.id, LIKE_A_PHONE));
        };
        for (const [text, delivered] of [
          ["done", "done"],
          [
            `write to ${mail}`,
            strategy === "redact"
              ? "write to [email removed]"
              : "The answer was withheld by a filter (personal-data: email).",
          ],
        ] as const) {
          await forget();
          try {
            const proposalId = await (whose === "the caller's"
              ? pausedWith({ processors: list }, { id: LIKE_A_PHONE })
              : pausedWith({}, { id: LIKE_A_PHONE, own: list }));
            llm = startFakeLlm([{ text }]);
            const resumed = await resumeRun({
              proposalId,
              decision: "executed",
              result: { status: 201, id: LIKE_A_PHONE },
            });
            expect(resumed!.response).toBe(delivered);
            expect(llm.requests).toHaveLength(1);
            expect(asked()).toContain(`your proposal ${LIKE_A_PHONE} (`);
            expect(asked()).toContain(`it wrote the record ${LIKE_A_PHONE}.`);
          } finally {
            llm?.stop();
            await forget();
          }
        }
      }
    );

    it("a person's message is filtered, also in a run that may be resumed, whatever the kon passes", async () => {
      if (!dbAvailable) return;
      const agentId = await newAgent();
      llm = startFakeLlm([{ text: "done" }]);
      const smuggled = { messageFromCore: true };
      const result = await runAgent(
        konAgentRunOptions({
          agentId,
          message: `what about ${LIKE_A_PHONE}?`,
          processors: filters(strategy),
          resume: { queue: "x" },
          ...smuggled,
        })
      );
      if (strategy === "block") {
        expect(result.blocked).toMatchObject({ processor: "personal-data", where: "message" });
        expect(llm.requests).toHaveLength(0);
      } else {
        expect(result.response).toBe("done");
        expect(asked()).toContain("[phone removed]");
        expect(asked()).not.toContain(LIKE_A_PHONE);
      }
    });
  });
});

describe("the estimated cost of a run", () => {
  const costOf = async (settings: RunSettings | undefined, model?: string) => {
    llm = startFakeLlm([
      { text: "done", usage: { in: 1_000_000, out: 1_000_000 }, ...(model ? { model } : {}) },
    ]);
    const { traceId } = await run(await newAgent(settings));
    llm.stop();
    const [trace] = await db.select().from(agentTraces).where(eq(agentTraces.id, traceId));
    expect(trace!.tokensIn).toBe(1_000_000);
    return trace!.estimatedCost;
  };

  it("of the model the rate was written for, as before", async () => {
    if (!dbAvailable) return;
    expect(await costOf(undefined)).toBeCloseTo(0.75, 6);
    // The provider names the version that answered.
    expect(await costOf(undefined, "gpt-4o-mini-2024-07-18")).toBeCloseTo(0.75, 6);
  });

  it("of another model: none, rather than a wrong one", async () => {
    if (!dbAvailable) return;
    expect(await costOf({ model: "gpt-4o" })).toBeNull();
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
