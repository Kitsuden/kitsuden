/**
 * The run settings of an agent in the panel
 * ============================================================================
 *
 * The form (routes/agent-permissions.ts, `/agents/:id/run-settings`) shows what is
 * set, what a run gets after the server caps and those caps; sends only what changed,
 * with `null` for a field left empty; and shows why the server refused a save.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/svelte";
import { afterEach, describe, expect, it, vi } from "vitest";

import { setLocale } from "$lib/i18n";
import type { AgentRunSettings as View } from "$lib/types/agents";

import AgentRunSettings from "./AgentRunSettings.svelte";

vi.setConfig({ testTimeout: 60_000 });

const URL_SETTINGS = `${import.meta.env.VITE_API_URL ?? ""}/api/v1/agents/a1/run-settings`;

const view = (extra: Partial<View> = {}): View => ({
  settings: {},
  effective: { maxSteps: 5, maxOutputTokens: 2048, temperature: 0.7 },
  caps: { maxSteps: 25, maxOutputTokens: 16_000 },
  providers: ["openai", "ollama"],
  ...extra,
});

const response = (body: unknown, status = 200) =>
  ({ ok: status < 400, status, statusText: "", json: async () => body }) as Response;

/** Serves `initial`; a PUT answers `saved` and its body is kept. */
function serve(initial: View, saved: { body: unknown; status?: number } = { body: initial }) {
  const puts: unknown[] = [];
  global.fetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    if (String(url) !== URL_SETTINGS) return response({ options: { kons: ["kon:crm"] } });
    if (init?.method !== "PUT") return response(initial);
    puts.push(JSON.parse(String(init.body)));
    return response(saved.body, saved.status);
  }) as typeof fetch;
  return puts;
}

async function open(initial: View, saved?: { body: unknown; status?: number }) {
  setLocale("en");
  const puts = serve(initial, saved);
  render(AgentRunSettings, { agentId: "a1" });
  await screen.findByLabelText("Steps per run");
  return puts;
}

const type = (label: string, value: string) =>
  fireEvent.input(screen.getByLabelText(label), { target: { value } });
const save = () => fireEvent.click(screen.getByRole("button", { name: "Save run settings" }));

afterEach(() => vi.restoreAllMocks());

describe("AgentRunSettings", () => {
  it("describes each limit with the value in use and the server cap", async () => {
    await open(
      view({
        settings: { maxSteps: 40 },
        effective: { maxSteps: 25, maxOutputTokens: 2048, temperature: 0.7 },
      })
    );
    const steps = screen.getByLabelText("Steps per run");
    expect(steps).toHaveValue(40);
    expect(steps).toHaveAccessibleDescription(/In use: 25\. Server cap: 25\./);
    const length = screen.getByLabelText("Answer length (tokens)");
    expect(length).toHaveValue(null);
    expect(length).toHaveAccessibleDescription(/In use: 2048\. Server cap: 16000\./);
    expect(screen.getByLabelText("Temperature")).toHaveAccessibleDescription(/In use: 0\.7\./);
  });

  it("sends only what changed", async () => {
    const puts = await open(view({ settings: { maxSteps: 8, model: "gpt-6-luna" } }));
    expect(screen.getByRole("button", { name: "Save run settings" })).toBeDisabled();
    await type("Temperature", "0");
    await save();
    await waitFor(() => expect(puts).toEqual([{ temperature: 0 }]));
  });

  it("an emptied field is sent as null", async () => {
    const puts = await open(
      view({ settings: { maxSteps: 8, model: "gpt-6-luna", provider: "openai" } })
    );
    await type("Steps per run", "");
    await type("Model", "  ");
    await fireEvent.change(screen.getByLabelText("Provider"), { target: { value: "" } });
    await save();
    await waitFor(() => expect(puts).toEqual([{ maxSteps: null, provider: null, model: null }]));
  });

  // The browser checks the whole form: a stored value its field refuses would block every save.
  it.each([
    ["a temperature of two decimals", { temperature: 0.75 }],
    ["a temperature the API took with more", { temperature: 0.755 }],
    ["limits over the server's caps", { maxSteps: 40, maxOutputTokens: 32_000 }],
    ["an answer length that is no round number", { maxSteps: 1, maxOutputTokens: 1001 }],
  ])("saves another field with %s stored", async (_what, settings) => {
    const puts = await open(view({ settings }));
    await type("Model", "gpt-6-luna");
    await save();
    await waitFor(() => expect(puts).toEqual([{ model: "gpt-6-luna" }]));
  });

  it("after a refused save, shows the server's reason and keeps what was typed", async () => {
    // As `parseToolset` words it (apps/api/src/lib/mcp-settings.ts).
    const reason = "kon:crm has no toolset 'nope'. Its toolsets: assistant, sales.";
    await open(view(), {
      status: 422,
      body: { error: "Validation failed", message: reason },
    });
    await type("Kon tools", "kon:crm/nope");
    await save();
    expect(await screen.findByText(reason)).toBeInTheDocument();
    expect(screen.getByLabelText("Kon tools")).toHaveValue("kon:crm/nope");
  });

  it("offers only the configured providers, and keeps showing one that no longer is", async () => {
    await open(view({ settings: { provider: "deepseek" } }));
    const options = [...screen.getByLabelText<HTMLSelectElement>("Provider").options];
    expect(options.map((o) => o.value)).toEqual(["", "openai", "ollama", "deepseek"]);
    expect(screen.getByLabelText("Provider")).toHaveValue("deepseek");
    expect(screen.getByText(/has no key on this server/)).toBeInTheDocument();
  });

  it("warns about Anthropic when it is, or may be, the provider", async () => {
    await open(view({ providers: ["openai", "anthropic", "ollama"] }));
    // No provider chosen: the server's may be Anthropic.
    expect(screen.getByText(/below 16,000/)).toBeInTheDocument();
    await fireEvent.change(screen.getByLabelText("Provider"), { target: { value: "openai" } });
    expect(screen.queryByText(/below 16,000/)).not.toBeInTheDocument();
    await fireEvent.change(screen.getByLabelText("Provider"), { target: { value: "anthropic" } });
    expect(screen.getByText(/below 16,000/)).toBeInTheDocument();
  });

  it("says why the settings could not be loaded, and tries again", async () => {
    setLocale("en");
    global.fetch = vi.fn(async () => response({ error: "Agent not found" }, 404)) as typeof fetch;
    render(AgentRunSettings, { agentId: "a1" });
    expect(await screen.findByText("Agent not found")).toBeInTheDocument();
    serve(view());
    await fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByLabelText("Steps per run")).toBeInTheDocument();
  });
});
