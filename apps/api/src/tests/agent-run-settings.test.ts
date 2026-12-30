/**
 * Per-agent run settings against the REAL app and test Postgres (migration
 * 0105): the admin routes, who reaches them, and their place in the agent's
 * versions.
 */

import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { and, eq, inArray, sql } from "drizzle-orm";

import { db } from "../db";
import { agentIdentities, agentVersions } from "../db/schema";
import { app } from "../index";
import { createAgent } from "../services/agent-auth";

import { enterAs, generateTestId, isDatabaseAvailable } from "./setup";

let dbAvailable = false;
let admin = { cookie: "", userId: "" };
let editor = { cookie: "", userId: "" };
const createdAgents: string[] = [];
const savedKey = process.env.DEEPSEEK_API_KEY;

async function newAgent(scopes: string[] = ["mcp:connect"]) {
  const { agent, plainApiKey } = await createAgent({
    name: `run-${generateTestId()}`,
    scopes,
    systemPrompt: "Run settings.",
    rateLimit: 100_000,
  });
  createdAgents.push(agent.id);
  return { id: agent.id, token: plainApiKey };
}

function request(
  method: string,
  path: string,
  o: { cookie?: string; token?: string; body?: unknown } = {}
): Promise<Response> {
  const headers: Record<string, string> = { origin: "http://localhost:4321" };
  if (o.token) headers.Authorization = `Bearer ${o.token}`;
  if (o.cookie) headers.Cookie = o.cookie;
  if (o.body !== undefined) headers["Content-Type"] = "application/json";
  return Promise.resolve(
    app.request(
      new Request(`http://localhost:3000${path}`, {
        method,
        headers,
        body: o.body === undefined ? undefined : JSON.stringify(o.body),
      })
    )
  );
}

const asAdmin = (method: string, path: string, body?: unknown) =>
  request(method, path, { cookie: admin.cookie, body });

const route = (id: string) => `/api/v1/agents/${id}/run-settings`;

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON bodies read in the test
async function ok(r: Response): Promise<any> {
  expect(r.status, await r.clone().text()).toBe(200);
  return r.json();
}

async function stored(id: string): Promise<unknown> {
  const [row] = await db.select().from(agentIdentities).where(eq(agentIdentities.id, id));
  return row!.runSettings;
}

async function latestVersion(id: string) {
  const list = await ok(await asAdmin("GET", `/api/v1/agents/${id}/versions`));
  return list.versions[0] as { version: number; note: string | null; model: string | null };
}

beforeAll(async () => {
  dbAvailable = await isDatabaseAvailable();
  if (!dbAvailable) return;
  const id = generateTestId();
  admin = await enterAs(app, {
    email: `run-admin-${id}@example.com`,
    password: "Test-password-123!",
    name: "Run Admin",
    role: "admin",
  });
  editor = await enterAs(app, {
    email: `run-editor-${id}@example.com`,
    password: "Test-password-123!",
    name: "Run Editor",
    role: "editor",
  });
});

afterAll(async () => {
  if (savedKey === undefined) delete process.env.DEEPSEEK_API_KEY;
  else process.env.DEEPSEEK_API_KEY = savedKey;
  if (dbAvailable && createdAgents.length > 0) {
    await db.delete(agentIdentities).where(inArray(agentIdentities.id, createdAgents));
  }
});

describe("agent run settings", () => {
  it("reads an agent without settings as today's limits", async () => {
    if (!dbAvailable) return;
    const a = await newAgent();
    const body = await ok(await asAdmin("GET", route(a.id)));
    expect(body).toEqual({
      settings: {},
      effective: { maxSteps: 5, maxOutputTokens: 2048, temperature: 0.7 },
      caps: { maxSteps: 25, maxOutputTokens: 16000 },
      providers: expect.arrayContaining(["ollama"]),
    });
    expect((await asAdmin("GET", route("no-such-agent"))).status).toBe(404);
    expect((await asAdmin("PUT", route("no-such-agent"), {})).status).toBe(404);
  });

  it("saves only what is sent, and null removes a field", async () => {
    if (!dbAvailable) return;
    const a = await newAgent();
    const first = await ok(await asAdmin("PUT", route(a.id), { maxSteps: 10, model: "m1" }));
    expect(first.settings).toEqual({ maxSteps: 10, model: "m1" });
    expect(first.effective.maxSteps).toBe(10);
    expect(await latestVersion(a.id)).toMatchObject({ note: "run settings", model: "m1" });

    const second = await ok(await asAdmin("PUT", route(a.id), { model: null }));
    expect(second.settings).toEqual({ maxSteps: 10 });
    expect(await stored(a.id)).toEqual({ maxSteps: 10 });
  });

  it("refuses with a 422 what cannot run, and leaves the row as it was", async () => {
    if (!dbAvailable) return;
    delete process.env.DEEPSEEK_API_KEY;
    const a = await newAgent();
    await ok(await asAdmin("PUT", route(a.id), { maxSteps: 4 }));
    for (const body of [{ maxSteps: 99 }, { provider: "deepseek" }, { toolset: "read" }]) {
      const r = await asAdmin("PUT", route(a.id), body);
      expect(r.status, JSON.stringify(body)).toBe(422);
      expect(await stored(a.id)).toEqual({ maxSteps: 4 });
    }
  });

  it("a stored provider whose key was removed does not block other fields", async () => {
    if (!dbAvailable) return;
    process.env.DEEPSEEK_API_KEY = "test-key";
    const a = await newAgent();
    await ok(await asAdmin("PUT", route(a.id), { provider: "deepseek" }));
    delete process.env.DEEPSEEK_API_KEY;
    const saved = await ok(await asAdmin("PUT", route(a.id), { maxSteps: 7 }));
    expect(saved.settings).toEqual({ provider: "deepseek", maxSteps: 7 });
  });

  it("an editor and an agent without admin are refused; an admin agent cannot write", async () => {
    if (!dbAvailable) return;
    const target = await newAgent();
    const plain = await newAgent();
    const adminAgent = await newAgent(["admin"]);
    for (const method of ["GET", "PUT"]) {
      const body = method === "PUT" ? { maxSteps: 3 } : undefined;
      const byEditor = await request(method, route(target.id), { cookie: editor.cookie, body });
      expect(byEditor.status, `editor ${method}`).toBe(403);
      const byAgent = await request(method, route(target.id), { token: plain.token, body });
      expect(byAgent.status, `agent ${method}`).toBe(403);
    }
    const write = await request("PUT", route(target.id), {
      token: adminAgent.token,
      body: { maxSteps: 3 },
    });
    expect(write.status).toBe(403);
    expect(await stored(target.id)).toEqual({});
  });

  it("restoring a version brings its settings and its model back", async () => {
    if (!dbAvailable) return;
    const a = await newAgent();
    // Listing gives an agent without versions its first one.
    const initial = (await latestVersion(a.id)).version;
    await ok(await asAdmin("PUT", route(a.id), { maxSteps: 10, model: "m1" }));
    const first = await latestVersion(a.id);
    await ok(await asAdmin("PUT", route(a.id), { maxSteps: 3, model: "m2" }));

    await ok(await asAdmin("POST", `/api/v1/agents/${a.id}/versions/${first.version}/restore`));
    expect(await stored(a.id)).toEqual({ maxSteps: 10, model: "m1" });
    const [version] = await db
      .select()
      .from(agentVersions)
      .where(and(eq(agentVersions.agentId, a.id), eq(agentVersions.version, first.version)));
    expect(version!.model).toBe("m1");
    expect((await latestVersion(a.id)).model).toBe("m1");

    // A version from before any setting leaves the agent with none.
    await ok(await asAdmin("POST", `/api/v1/agents/${a.id}/versions/${initial}/restore`));
    expect(await stored(a.id)).toEqual({});
  });

  it("an agent without settings keeps the hash of migration 0074's definition", async () => {
    if (!dbAvailable) return;
    const a = await newAgent();
    const result = await db.execute(sql`
      SELECT d.model, d.hash,
             encode(sha256(convert_to(
               coalesce(a.system_prompt, '') || chr(10) || '' || chr(10) || jsonb_build_object(
                 'type', a.type,
                 'allowedTools', coalesce(a.allowed_tools, '[]'::jsonb),
                 'capabilities', coalesce(a.capabilities, '[]'::jsonb),
                 'scopes', coalesce(a.scopes, '[]'::jsonb),
                 'mcpSettings', coalesce(a.mcp_settings, '{}'::jsonb)
               )::text, 'UTF8'
             )), 'hex') AS before
        FROM agent_identities a
       CROSS JOIN LATERAL kitsuden_agent_definition(a.id) d
       WHERE a.id = ${a.id}
    `);
    const rows = Array.isArray(result) ? result : (result as { rows: unknown[] }).rows;
    const row = rows[0] as { model: string | null; hash: string; before: string };
    expect(row.model).toBeNull();
    expect(row.hash).toBe(row.before);
  });
});
