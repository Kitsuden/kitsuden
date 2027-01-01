/**
 * The permissions screen of an agent
 * ============================================================================
 *
 * It says which profile the agent has, shows what will change before saving, sends the
 * whole list, and never loses a scope it has no control for. The rules behind it are in
 * $lib/agents/access-model.test.ts.
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/svelte";
import { afterEach, describe, expect, it, vi } from "vitest";

import { confirmDialog } from "$lib/confirm.svelte";
import { setLocale } from "$lib/i18n";
import type { AccessCatalog, AgentAccess } from "$lib/types/agents";

import AgentPermissions from "./AgentPermissions.svelte";

vi.mock("$lib/confirm.svelte", () => ({ confirmDialog: vi.fn(async () => true) }));
vi.setConfig({ testTimeout: 60_000 });

const catalog: AccessCatalog = {
  presets: [
    { id: "connect-only", scopes: ["mcp:connect"] },
    { id: "read-only", scopes: ["mcp:connect", "mcp:read", "datasets:*:read"] },
    {
      id: "data-editor",
      scopes: ["mcp:connect", "mcp:read", "mcp:write", "datasets:*:read", "datasets:*:write"],
    },
    { id: "full-admin", scopes: ["admin"] },
  ],
  broad: ["admin", "mcp:connect", "mcp:read", "mcp:write", "mcp:admin", "mail:send"].map(
    (scope) => ({ scope, operations: [], datasets: [] })
  ),
  kons: [
    {
      konId: "kon-crm",
      kon: "crm",
      operations: [
        {
          konId: "kon-crm",
          kon: "crm",
          id: "list-contacts",
          scope: "kon:crm:list-contacts",
          method: "GET",
          path: "/api/crm",
          summary: "List contacts",
          sensitive: false,
          cost: 1,
          write: false,
          public: false,
          scopes: [],
        },
      ],
    },
  ],
  legacyKons: [],
  datasets: [{ slug: "clients", name: "Clients" }],
  datasetActions: ["read", "write", "delete"],
};

const accessOf = (scopes: string[]): AgentAccess => ({
  agentId: "a1",
  scopes,
  grants: scopes.filter((s) => !s.startsWith("!")),
  denies: scopes.filter((s) => s.startsWith("!")),
  broad: [],
  operations: [],
  datasets: [],
});

const response = (body: unknown, status = 200) =>
  ({ ok: status < 400, status, statusText: "", json: async () => body }) as Response;

async function open(
  scopes: string[],
  onSaved?: (s: string[]) => void,
  datasets: AgentAccess["datasets"] = []
) {
  setLocale("en");
  const puts: string[][] = [];
  global.fetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    if (String(url).endsWith("/agent-access/catalog")) return response(catalog);
    if (init?.method !== "PUT") return response({ ...accessOf(scopes), datasets });
    const sent = (JSON.parse(String(init.body)) as { scopes: string[] }).scopes;
    puts.push(sent);
    return response(accessOf(sent));
  }) as typeof fetch;
  render(AgentPermissions, { agentId: "a1", onSaved });
  await screen.findByTestId("access-now");
  return puts;
}

const saveButton = () => screen.getByRole("button", { name: "Save permissions" });
const level = (area: string, name: string) =>
  within(screen.getByRole("group", { name: `Access level: ${area}` })).getByRole("button", {
    name,
  });

afterEach(() => vi.clearAllMocks());

describe("AgentPermissions", () => {
  it("marks the profile the agent has, and only that one", async () => {
    await open(["mcp:connect", "mcp:read", "datasets:*:read"]);
    expect(screen.getByTestId("access-now")).toHaveTextContent("has access to Data tables (Read).");
    expect(screen.getByTestId("profile-read-only")).toHaveTextContent("Active");
    expect(screen.getByTestId("profile-read-only")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("profile-data-editor")).toHaveAttribute("aria-pressed", "false");
    expect(screen.getAllByText("Active")).toHaveLength(1);
    expect(level("Data tables", "Read")).toHaveAttribute("aria-pressed", "true");
    expect(level("Site content", "No access")).toHaveAttribute("aria-pressed", "true");
    expect(saveButton()).toBeDisabled();
  });

  it("raising the tables shows the change and saves the whole list", async () => {
    const onSaved = vi.fn();
    const puts = await open(["mcp:connect", "mcp:read", "datasets:*:read"], onSaved);
    await fireEvent.click(level("Data tables", "Read and edit"));
    const changes = screen.getByTestId("access-changes");
    expect(changes).toHaveTextContent("Data tables: Read → Read and edit");
    expect(changes).toHaveTextContent("Added: datasets:*:write");
    expect(screen.getByTestId("profile-data-editor")).toHaveTextContent("Not saved");
    expect(screen.getByTestId("profile-read-only")).toHaveTextContent("Active");
    // The sentence is about what is saved: it does not move yet.
    expect(screen.getByTestId("access-now")).toHaveTextContent("Data tables (Read).");

    await fireEvent.click(saveButton());
    await waitFor(() => expect(puts).toHaveLength(1));
    expect([...puts[0]!].sort()).toEqual(
      ["datasets:*:read", "datasets:*:write", "mcp:connect", "mcp:read", "mcp:write"].sort()
    );
    await waitFor(() =>
      expect(screen.getByTestId("profile-data-editor")).toHaveTextContent("Active")
    );
    expect(onSaved).toHaveBeenCalledWith(puts[0]);
    expect(confirmDialog).not.toHaveBeenCalled();
  });

  it("asks before giving control of the system, and a no saves nothing", async () => {
    const puts = await open(["mcp:connect"]);
    vi.mocked(confirmDialog).mockResolvedValueOnce(false);
    await fireEvent.click(screen.getByTestId("profile-full-admin"));
    expect(screen.queryByRole("group", { name: "Access level: Data tables" })).toBeNull();
    await fireEvent.click(saveButton());
    await waitFor(() => expect(confirmDialog).toHaveBeenCalledTimes(1));
    expect(puts).toEqual([]);
    expect(saveButton()).toBeEnabled();
    await fireEvent.click(saveButton());
    await waitFor(() => expect(puts).toEqual([["admin"]]));
  });

  it("a custom agent matches no profile and keeps what has no control here", async () => {
    const puts = await open([
      "mcp:connect",
      "datasets:clients:read",
      "kon:gone:*",
      "!kon:crm:list-contacts",
    ]);
    expect(screen.getByText("Custom: these permissions match no profile.")).toBeInTheDocument();
    expect(screen.getByTestId("area-data")).toHaveTextContent("Only: Clients (read).");
    expect(screen.getByTestId("area-mod:crm")).toHaveTextContent(
      "With exceptions: kon:crm:list-contacts."
    );
    expect(screen.getByTestId("access-others")).toHaveTextContent("kon:gone:*");
    await fireEvent.click(level("crm", "Everything"));
    await fireEvent.click(saveButton());
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]).toEqual(
      expect.arrayContaining(["datasets:clients:read", "kon:gone:*", "!kon:crm:list-contacts"])
    );
  });

  it("going back to the active profile, or Discard, leaves nothing to save", async () => {
    await open(["datasets:*:read", "mcp:read", "mcp:connect"]);
    await fireEvent.click(screen.getByTestId("profile-connect-only"));
    expect(saveButton()).toBeEnabled();
    await fireEvent.click(screen.getByTestId("profile-read-only"));
    expect(saveButton()).toBeDisabled();
    await fireEvent.click(level("crm", "Everything"));
    await fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    expect(screen.queryByTestId("access-changes")).toBeNull();
  });

  it("the detail edits the same list, by operation and as text", async () => {
    const puts = await open(["mcp:connect"]);
    await fireEvent.click(screen.getByText("Detail: operation by operation"));
    const choice = await screen.findByLabelText("Permission for kon:crm:list-contacts");
    await fireEvent.change(choice, { target: { value: "allow" } });
    expect(screen.getByTestId("area-mod:crm")).toHaveTextContent(
      "Opens 1 of the 1 permissions here."
    );
    await fireEvent.click(screen.getByRole("tab", { name: "As text" }));
    const text = screen.getByLabelText("Scopes (one per line)");
    expect(text).toHaveValue("mcp:connect\nkon:crm:list-contacts");
    await fireEvent.input(text, { target: { value: "mcp:connect\nmail:send\n" } });
    expect(text).toHaveValue("mcp:connect\nmail:send\n");
    await fireEvent.click(saveButton());
    await waitFor(() => expect(puts).toEqual([["mcp:connect", "mail:send"]]));
  });

  it("the sentence names the tools and the tables open by policy", async () => {
    const no = { state: "none", by: null } as const;
    await open(["mcp:connect", "mcp:read", "mcp:write"], undefined, [
      {
        slug: "clients",
        name: "Clients",
        read: { state: "policy", by: null },
        write: no,
        delete: no,
      },
    ]);
    const now = screen.getByTestId("access-now");
    expect(now).toHaveTextContent("Tools that read, Tools that write");
    expect(now).toHaveTextContent("By its tables' own policy it also gets: Clients (read).");
    expect(now).not.toHaveTextContent("only connects");
  });

  it("the sentence says what an admin has besides", async () => {
    await open(["admin", "user:on-behalf"]);
    expect(screen.getByTestId("access-now")).toHaveTextContent(
      "Besides: Act for the person who asks."
    );
  });

  it("asks too when it goes from creating tables to everything", async () => {
    const puts = await open(["mcp:admin"]);
    await fireEvent.click(screen.getByTestId("profile-full-admin"));
    expect(screen.getByTestId("access-changes")).toHaveTextContent("Profile: Custom → Full admin");
    await fireEvent.click(saveButton());
    await waitFor(() => expect(puts).toEqual([["admin"]]));
    expect(confirmDialog).toHaveBeenCalledTimes(1);
  });

  it("creating tables is asked in its own words, not as control of the system", async () => {
    await open(["mcp:connect"]);
    await fireEvent.click(level("System", "Create tables"));
    await fireEvent.click(saveButton());
    await waitFor(() => expect(confirmDialog).toHaveBeenCalledTimes(1));
    expect(vi.mocked(confirmDialog).mock.calls[0]![0]).toMatchObject({
      title: "Let this agent create data tables?",
    });
  });

  it("choosing the active profile keeps a denial just written", async () => {
    await open(["mcp:connect"]);
    await fireEvent.click(screen.getByText("Detail: operation by operation"));
    const choice = await screen.findByLabelText("Permission for kon:crm:list-contacts");
    await fireEvent.change(choice, { target: { value: "deny" } });
    await fireEvent.click(screen.getByTestId("profile-connect-only"));
    expect(screen.getByTestId("access-changes")).toHaveTextContent("Added: !kon:crm:list-contacts");
  });

  it("the same line twice in the text does not break the screen", async () => {
    await open(["mcp:connect"]);
    await fireEvent.click(screen.getByText("Detail: operation by operation"));
    await fireEvent.click(await screen.findByRole("tab", { name: "As text" }));
    const text = screen.getByLabelText("Scopes (one per line)");
    await fireEvent.input(text, { target: { value: "foo:bar\nfoo:bar" } });
    expect(screen.getByTestId("access-others")).toHaveTextContent("foo:bar");
  });

  it("an agent without permissions is said to have none", async () => {
    await open([]);
    expect(screen.getByTestId("access-now")).toHaveTextContent("it cannot even connect");
  });
});
