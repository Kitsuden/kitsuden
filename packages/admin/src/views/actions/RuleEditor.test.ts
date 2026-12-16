/**
 * The rule editor in the panel (docs/automation.md)
 * ============================================================================
 *
 * A person writes a rule without JSON for its shape: the event from the catalog, a branch with its
 * targets, a wait with its amount. What is saved is the rule the API documents; a saved rule opens
 * as it was stored, and its dry run shows the path the sample takes.
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/svelte";
import { afterEach, describe, expect, it, vi } from "vitest";

import { setLocale } from "$lib/i18n";

import RuleEditor from "./RuleEditor.svelte";

vi.setConfig({ testTimeout: 60_000 });

const API = import.meta.env.VITE_API_URL ?? "";

const catalog = {
  events: [
    {
      name: "crm:deal.won",
      source: "kon-crm",
      description: "A deal was won",
      payload: { amount: "number", dealId: "uuid" },
      listeners: [],
    },
  ],
  handlers: [
    {
      id: "core:webhook",
      source: "core",
      label: "Call a webhook",
      description: "Sends the event",
      config: { url: "where" },
    },
    { id: "core:branch", source: "core", label: "Branch", description: "Jumps", config: {} },
    { id: "core:wait", source: "core", label: "Wait", description: "Waits", config: {} },
    {
      id: "kon-crm:create-activity",
      source: "kon-crm",
      label: "Create an activity",
      description: "Adds a task",
      config: { dealId: "the deal" },
    },
  ],
  queues: [],
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- request bodies are compared whole
const calls: Array<{ url: string; method: string; body: any }> = [];

function stubFetch(dryRun?: unknown, stored?: unknown) {
  calls.length = 0;
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const json = (data: unknown, status = 200) =>
      new Response(JSON.stringify(data), {
        status,
        headers: { "Content-Type": "application/json" },
      });
    if (url === `${API}/api/automation/catalog`) return json(catalog);
    if (url.endsWith("/dry-run")) return json(dryRun);
    if (method === "GET" && url === `${API}/api/actions/r1` && stored) return json(stored);
    if (url.startsWith(`${API}/api/actions`))
      return json({ id: "r1" }, method === "POST" ? 201 : 200);
    return json({ error: "not found" }, 404);
  }) as typeof fetch;
}

afterEach(() => setLocale("en", { reload: false }));

describe("RuleEditor", () => {
  it("writes a rule with a branch and a wait and saves what the API documents", async () => {
    setLocale("en", { reload: false });
    stubFetch();
    const onSaved = vi.fn();
    render(RuleEditor, { props: { open: true, rule: null, onSaved } });

    await waitFor(() =>
      expect(screen.getAllByRole("option", { name: /crm:deal\.won/ }).length).toBeGreaterThan(0)
    );
    const dialog = screen.getByRole("dialog");

    await fireEvent.input(within(dialog).getByPlaceholderText("e.g. Follow up big deals"), {
      target: { value: "Big deals" },
    });
    const eventSelect = within(dialog)
      .getAllByRole("combobox")
      .find((el) =>
        Array.from((el as HTMLSelectElement).options).some((o) => o.value === "crm:deal.won")
      )!;
    await fireEvent.change(eventSelect, { target: { value: "crm:deal.won" } });

    // Step 1 (the default webhook) gets an id and a config.
    await fireEvent.input(within(dialog).getAllByLabelText("Step id")[0]!, {
      target: { value: "notify" },
    });
    await fireEvent.input(
      within(dialog)
        .getAllByRole("textbox")
        .find((el) => (el as HTMLTextAreaElement).value === "{}")!,
      {
        target: { value: '{"url":"https://example.com/h"}' },
      }
    );

    await fireEvent.click(within(dialog).getByRole("button", { name: /Add a branch/ }));
    await fireEvent.click(within(dialog).getByRole("button", { name: /Add a wait/ }));
    await fireEvent.input(within(dialog).getAllByLabelText("Step id")[2]!, {
      target: { value: "later" },
    });

    // The branch: event.amount at least 500, then the wait, else end.
    await fireEvent.input(within(dialog).getAllByLabelText("Field").at(-1)!, {
      target: { value: "event.amount" },
    });
    const ops = within(dialog)
      .getAllByRole("combobox")
      .filter((el) => Array.from((el as HTMLSelectElement).options).some((o) => o.value === "gte"));
    await fireEvent.change(ops.at(-1)!, { target: { value: "gte" } });
    await fireEvent.input(within(dialog).getAllByLabelText("Value").at(-1)!, {
      target: { value: "500" },
    });
    const targets = within(dialog)
      .getAllByRole("combobox")
      .filter((el) => Array.from((el as HTMLSelectElement).options).some((o) => o.value === "end"));
    await fireEvent.change(targets[0]!, { target: { value: "later" } });

    // The flow column says where the branch goes.
    await waitFor(() =>
      expect(dialog.textContent).toContain("Branch: if yes → step 3 (later); if not → End the rule")
    );
    expect(dialog.textContent).toMatch(/Wait 1 hour(?!s)/);

    await fireEvent.click(within(dialog).getByRole("button", { name: "Create" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());

    const saved = calls.find((c) => c.method === "POST")!;
    expect(saved.url).toBe(`${API}/api/actions`);
    expect(saved.body).toEqual({
      name: "Big deals",
      type: "rule",
      trigger: "event",
      triggerConfig: { eventName: "crm:deal.won" },
      config: {
        steps: [
          { id: "notify", handler: "core:webhook", config: { url: "https://example.com/h" } },
          {
            handler: "core:branch",
            config: {
              conditions: [{ field: "event.amount", op: "gte", value: 500 }],
              then: "later",
              else: "end",
            },
          },
          { id: "later", handler: "core:wait", config: { hours: 1 } },
        ],
      },
      status: "active",
    });
  });

  it("opens a stored rule, and its dry run marks the steps off the path", async () => {
    setLocale("es", { reload: false });
    const dryRun = {
      wouldRun: true,
      conditions: { passed: true, outcomes: [] },
      steps: [
        { handler: "core:branch", config: {}, preview: { passed: false, next: "end" } },
        { handler: "core:wait", id: "later", config: { days: 2 }, skipped: true },
      ],
    };
    const rule = {
      id: "r1",
      name: "Big deals",
      trigger: "event",
      triggerConfig: { eventName: "crm:deal.won" },
      config: {
        steps: [
          {
            handler: "core:branch",
            config: {
              conditions: [{ field: "event.amount", op: "gte", value: 500 }],
              then: "later",
              else: "end",
            },
          },
          { id: "later", handler: "core:wait", config: { days: 2 } },
        ],
      },
    };
    stubFetch(dryRun, rule);
    // What the actions list hands over: its rows carry no steps, so the editor reads the rule whole.
    const row = { id: "r1", name: "Big deals", trigger: "event" };
    render(RuleEditor, { props: { open: true, rule: row, onSaved: () => {} } });
    const dialog = await screen.findByRole("dialog");
    await waitFor(() =>
      expect(dialog.textContent).toContain(
        "Rama: si sí → paso 2 (later); si no → Terminar la regla"
      )
    );
    expect(dialog.textContent).toContain("Esperar 2 días");
    expect(calls.some((c) => c.method === "GET" && c.url === `${API}/api/actions/r1`)).toBe(true);

    await fireEvent.click(within(dialog).getByRole("button", { name: /Ejecutar en seco/ }));
    await waitFor(() => expect(dialog.textContent).toContain("fuera del camino"));
    const dry = calls.find((c) => c.url.endsWith("/dry-run"))!;
    expect(dry.body).toEqual({ event: "crm:deal.won", payload: {} });

    await fireEvent.click(within(dialog).getByRole("button", { name: "Guardar regla" }));
    await waitFor(() => expect(calls.some((c) => c.method === "PATCH")).toBe(true));
    const patch = calls.find((c) => c.method === "PATCH")!;
    expect(patch.url).toBe(`${API}/api/actions/r1`);
    expect(patch.body.config).toEqual(rule.config);
  });
});
