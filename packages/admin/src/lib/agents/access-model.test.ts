/**
 * What the permissions screen says about a list of scopes, and what each click writes.
 */
import { AGENT_PRESETS } from "@kitsuden/shared";
import { describe, expect, it } from "vitest";

import type { AccessCatalog, AccessOperation } from "$lib/types/agents";

import {
  accessAreas,
  accessChanges,
  applyProfile,
  areaState,
  extraScopes,
  beyondAdmin,
  extraStates,
  isFullAdmin,
  looseTools,
  otherScopes,
  profileOf,
  sameScopes,
  setAreaLevel,
  toggleScope,
} from "./access-model";

const op = (kon: string, id: string, scopes: string[] = [], method = "GET"): AccessOperation => ({
  konId: `kon-${kon}`,
  kon,
  id,
  scope: `kon:${kon}:${id}`,
  method,
  path: `/api/${kon}`,
  summary: id,
  sensitive: false,
  cost: 1,
  write: method !== "GET",
  public: false,
  scopes,
});

const catalog: AccessCatalog = {
  presets: [
    { id: "connect-only", scopes: ["mcp:connect"] },
    { id: "read-only", scopes: ["mcp:connect", "mcp:read", "datasets:*:read"] },
    {
      id: "content-editor",
      scopes: ["mcp:connect", "mcp:read", "content:edit", "kon:blog:*", "kon:blocks:*"],
    },
    {
      id: "data-editor",
      scopes: ["mcp:connect", "mcp:read", "mcp:write", "datasets:*:read", "datasets:*:write"],
    },
    { id: "full-admin", scopes: ["admin"] },
  ],
  broad: [
    "admin",
    "mcp:connect",
    "mcp:read",
    "mcp:write",
    "mcp:admin",
    "content:edit",
    "memory:read",
    "memory:write",
    "reports:read",
    "brain:read",
    "brain:write",
    "mail:send",
    "user:on-behalf",
    "kon:*",
    "datasets:*:read",
    "datasets:*:write",
    "datasets:*:delete",
    "blog:*",
    "blocks:*",
    "crm:*",
    "datasets:*",
    "maps:*",
  ].map((scope) => ({ scope, operations: [], datasets: [] })),
  kons: [
    { konId: "kon-blog", kon: "blog", operations: [op("blog", "create-post", [], "POST")] },
    { konId: "kon-blocks", kon: "blocks", operations: [op("blocks", "list")] },
    {
      konId: "kon-crm",
      kon: "crm",
      operations: [op("crm", "list-contacts", ["crm:view"]), op("crm", "delete-contact")],
    },
    { konId: "kon-brain", kon: "brain", operations: [op("brain", "search", ["brain:read"])] },
    {
      konId: "kon-reports",
      kon: "reports",
      operations: [
        op("reports", "run", ["reports:read"]),
        op("reports", "save", ["reports:write"], "POST"),
      ],
    },
    { konId: "kon-datasets", kon: "datasets", operations: [op("datasets", "create-dataset")] },
  ],
  legacyKons: [{ konId: "kon-maps", kon: "maps", mountPath: "/api/maps" }],
  datasets: [
    { slug: "clients", name: "Clients" },
    { slug: "payroll", name: "Payroll" },
  ],
  datasetActions: ["read", "write", "delete"],
};

const preset = (id: string) => [...catalog.presets.find((p) => p.id === id)!.scopes];
const area = (key: string) => accessAreas(catalog).find((a) => a.key === key)!;
const level = (scopes: string[], key: string) => areaState(catalog, scopes, area(key)).level;

describe("areas come from the catalog", () => {
  it("one module per mounted kon that is not content", () => {
    expect(accessAreas(catalog).map((a) => a.key)).toEqual([
      "content",
      "data",
      "memory",
      "reports",
      "system",
      "mod:crm",
      "mod:datasets",
      "mod:maps",
    ]);
  });

  it("an install without kons nor datasets still has the core areas", () => {
    const bare = { ...catalog, kons: [], legacyKons: [], datasets: [] };
    const areas = accessAreas(bare);
    expect(areas.map((a) => a.key)).toEqual(["content", "data", "memory", "reports", "system"]);
    const read = setAreaLevel(bare, [], areas[1]!, "read");
    expect(areaState(bare, read, areas[1]!).level).toBe("read");
  });
});

describe("the level shown is true", () => {
  it.each([
    ["connect-only", "none", "none"],
    ["read-only", "none", "read"],
    ["content-editor", "edit", "none"],
    ["data-editor", "none", "edit"],
  ])("%s: content %s, tables %s", (id, content, data) => {
    expect(level(preset(id), "content")).toBe(content);
    expect(level(preset(id), "data")).toBe(data);
  });

  it("one table is custom, never «read», even when it is every table of today", () => {
    expect(level(["datasets:clients:read"], "data")).toBeNull();
    expect(level(["datasets:clients:read", "datasets:payroll:read"], "data")).toBeNull();
  });

  it("custom says which tables, by their name", () => {
    const state = areaState(catalog, ["datasets:clients:*", "!datasets:payroll:*"], area("data"));
    expect(state).toMatchObject({ level: null, granted: 3, total: 6 });
    expect(state.tables).toEqual([{ name: "Clients", actions: ["read", "write", "delete"] }]);
  });

  it("writing without reading is custom", () => {
    expect(level(["datasets:*:write"], "data")).toBeNull();
  });

  it("a module needs its whole kon; one operation or `kon:*` is custom or a hint", () => {
    expect(level(["crm:*"], "mod:crm")).toBe("all");
    expect(level(["kon:crm:*"], "mod:crm")).toBe("all");
    expect(level(["maps:*"], "mod:maps")).toBe("all");
    expect(level(["kon:crm:list-contacts"], "mod:crm")).toBeNull();
    // `kon:*` opens the operations but does not make the agent the kon's administrator.
    const state = areaState(catalog, ["kon:*"], area("mod:crm"));
    expect(state).toMatchObject({ level: null, granted: 2, total: 2, outside: ["kon:*"] });
  });

  it("the brain and reports kons are their area, not a module besides", () => {
    expect(level(["kon:brain:search"], "memory")).toBeNull();
    expect(level(["memory:read", "brain:read"], "memory")).toBe("read");
    expect(level(["reports:read"], "reports")).toBe("read");
  });

  it("the scopes of the datasets kon are not mixed with the tables", () => {
    expect(level(["kon:datasets:*"], "mod:datasets")).toBe("all");
    expect(level(["kon:datasets:*"], "data")).toBe("none");
  });

  it("names a grant of another area that opens a module", () => {
    // `datasets:*` is every action on every table AND the whole `datasets` kon.
    const state = areaState(catalog, ["datasets:*"], area("mod:datasets"));
    expect(state).toMatchObject({ level: null, outside: ["datasets:*"] });
    expect(level(["datasets:*"], "data")).toBe("delete");
  });

  it("names the wildcard that opens an area from outside", () => {
    const state = areaState(catalog, ["*:read"], area("data"));
    expect(state).toMatchObject({ level: null, granted: 2, outside: ["*:read"] });
    expect(state.tables.map((d) => d.name)).toEqual(["Clients", "Payroll"]);
    expect(level(["mcp:*"], "system")).toBeNull();
    // What the level already gives is not custom because something else gives it too.
    expect(level(["datasets:*:read", "*:read"], "data")).toBe("read");
  });

  it("a whole kon that is an area counts its operations, and so does its denial", () => {
    const state = areaState(catalog, ["kon:reports:*"], area("reports"));
    expect(state).toMatchObject({ level: null, granted: 2 });
    expect(areaState(catalog, ["kon:brain:*"], area("memory")).granted).toBe(1);
    const denied = areaState(catalog, ["reports:read", "!kon:reports:*"], area("reports"));
    expect(denied.denials).toEqual(["!kon:reports:*"]);
  });

  it("a level is not shown when a grant of the area goes beyond it", () => {
    expect(level(["datasets:*:read", "datasets:gone:write"], "data")).toBeNull();
    expect(level(["memory:*", "brain:*"], "memory")).toBeNull();
    // Within the level, a narrower grant adds nothing.
    expect(level(["datasets:*:read", "datasets:gone:read"], "data")).toBe("read");
    expect(level(["kon:crm:*", "crm:view"], "mod:crm")).toBe("all");
  });

  it("everything granted and everything denied is not «everything»", () => {
    const state = areaState(catalog, ["crm:*", "!crm:*"], area("mod:crm"));
    expect(state).toMatchObject({ level: null, granted: 0 });
  });

  it("a denial is an exception on the level, not another level", () => {
    const state = areaState(catalog, [...preset("read-only"), "!datasets:payroll:*"], area("data"));
    expect(state).toMatchObject({ level: "read", denials: ["!datasets:payroll:*"] });
    expect(areaState(catalog, ["crm:*", "!crm:delete-contact"], area("mod:crm")).denials).toEqual([
      "!crm:delete-contact",
    ]);
  });
});

describe("a click changes its area and nothing else", () => {
  it("from connect only, each tables level gives the matching profile", () => {
    const read = setAreaLevel(catalog, ["mcp:connect"], area("data"), "read");
    expect(sameScopes(read, preset("read-only"))).toBe(true);
    const edit = setAreaLevel(catalog, read, area("data"), "edit");
    expect(sameScopes(edit, preset("data-editor"))).toBe(true);
    const none = setAreaLevel(catalog, edit, area("data"), "none");
    expect(none).toEqual(["mcp:connect"]);
  });

  it("every level of every area reads back as itself", () => {
    for (const a of accessAreas(catalog))
      for (const l of a.levels) {
        const scopes = setAreaLevel(catalog, ["mcp:connect"], a, l.id);
        expect([a.key, areaState(catalog, scopes, a).level]).toEqual([a.key, l.id]);
      }
  });

  it("keeps the read tools while another area needs them", () => {
    const both = setAreaLevel(catalog, preset("content-editor"), area("data"), "read");
    const back = setAreaLevel(catalog, both, area("data"), "none");
    expect(sameScopes(back, preset("content-editor"))).toBe(true);
  });

  it("keeps the tools a module's actions need", () => {
    const before = [...preset("data-editor"), "kon:crm:*"];
    const next = setAreaLevel(catalog, before, area("data"), "none");
    expect(next).toEqual(expect.arrayContaining(["mcp:read", "mcp:write", "kon:crm:*"]));
  });

  it("does not give tools to a REST-only agent because of another area", () => {
    const next = setAreaLevel(catalog, ["datasets:*:read"], area("mod:crm"), "all");
    expect(next).not.toContain("mcp:read");
  });

  it("keeps denials, unknown scopes and the other areas", () => {
    const before = ["mail:send", "other:thing", "kon:gone:*", "crm:*", "!datasets:payroll:*"];
    const next = setAreaLevel(catalog, before, area("data"), "delete");
    for (const s of before) expect(next).toContain(s);
  });
});

describe("profiles", () => {
  it("recognises each profile whatever the order", () => {
    for (const p of catalog.presets)
      expect(profileOf(catalog, [...p.scopes].reverse())).toEqual({ id: p.id, exceptions: false });
    expect(profileOf(catalog, ["mcp:connect", "crm:*"])).toBeNull();
    expect(profileOf(catalog, [])).toBeNull();
  });

  it("recognises a profile given when a kon of its list was still mounted", () => {
    const full = AGENT_PRESETS.find((p) => p.id === "content-editor")!;
    expect(full.scopes).toContain("kon:media:*");
    expect(profileOf(catalog, full.scopes)?.id).toBe("content-editor");
  });

  it("choosing one replaces what was granted and keeps the denials", () => {
    const next = applyProfile(["crm:*", "!kon:blog:create-post"], preset("full-admin"));
    expect(next).toEqual(["admin", "!kon:blog:create-post"]);
    expect(profileOf(catalog, next)).toEqual({ id: "full-admin", exceptions: true });
    expect(isFullAdmin(next)).toBe(true);
  });
});

describe("extras and what is left", () => {
  it("offers the known scopes no area holds", () => {
    expect(extraScopes(catalog)).toEqual([
      "mcp:connect",
      "mcp:read",
      "mcp:write",
      "mail:send",
      "user:on-behalf",
      "kon:*",
    ]);
  });

  it("an extra given by another scope, or denied, says so", () => {
    const of = (scopes: string[], scope: string) =>
      extraStates(catalog, scopes).find((e) => e.scope === scope);
    expect(of(["mcp:*"], "mcp:read")).toMatchObject({ on: false, givenBy: "mcp:*" });
    expect(of(["mail:send", "!mail:send"], "mail:send")).toMatchObject({
      on: true,
      denial: "!mail:send",
    });
    // Full admin gives them all but acting for the person who asks.
    expect(extraStates(catalog, ["admin"]).map((e) => e.scope)).toEqual(["user:on-behalf"]);
  });

  it("lists what the screen has no control for", () => {
    expect(
      otherScopes(catalog, ["mcp:connect", "crm:*", "*:read", "kon:gone:*", "!crm:delete-contact"])
    ).toEqual(["*:read", "kon:gone:*"]);
    expect(otherScopes(catalog, ["foo:bar", "foo:bar"])).toEqual(["foo:bar"]);
  });

  it("names the MCP tools that no area explains", () => {
    expect(looseTools(catalog, ["mcp:connect", "mcp:read", "mcp:write"])).toEqual([
      "mcp:read",
      "mcp:write",
    ]);
    expect(looseTools(catalog, [...preset("read-only"), "mcp:write"])).toEqual(["mcp:write"]);
    for (const id of ["connect-only", "read-only", "content-editor", "data-editor"])
      expect([id, looseTools(catalog, preset(id))]).toEqual([id, []]);
  });

  it("full admin does not give what only its own name gives", () => {
    const scopes = ["admin", "crm:*", "user:on-behalf", "mcp-external:github:*"];
    expect(beyondAdmin(scopes)).toEqual(["user:on-behalf", "mcp-external:github:*"]);
  });

  it("toggles one scope", () => {
    expect(toggleScope(["mcp:connect"], "mail:send", true)).toEqual(["mcp:connect", "mail:send"]);
    expect(toggleScope(["mail:send", "crm:*"], "mail:send", false)).toEqual(["crm:*"]);
  });
});

describe("changes before saving", () => {
  it("says the areas that move and the exact scopes", () => {
    const c = accessChanges(catalog, preset("read-only"), [...preset("data-editor"), "mail:send"]);
    expect(c.areas.map((a) => [a.area.key, a.from.level, a.to.level])).toEqual([
      ["data", "read", "edit"],
    ]);
    expect(c.added).toEqual(["mcp:write", "datasets:*:write", "mail:send"]);
    expect(c.removed).toEqual([]);
    expect(c.givesControl).toBeNull();
  });

  it("the same list in another order is not a change", () => {
    const c = accessChanges(catalog, preset("read-only"), preset("read-only").reverse());
    expect(c).toMatchObject({ areas: [], added: [], removed: [] });
  });

  it("marks what gives control of the system, only when it is new", () => {
    const gives = (saved: string[], draft: string[]) =>
      accessChanges(catalog, saved, draft).givesControl;
    expect(gives([], ["admin"])).toBe("admin");
    expect(gives([], ["mcp:admin"])).toBe("system");
    expect(gives([], ["mcp:*"])).toBe("system");
    expect(gives(["admin"], ["admin", "crm:*"])).toBeNull();
    expect(gives(["admin"], ["mcp:admin"])).toBeNull();
    // From creating tables to everything is a rise too.
    expect(gives(["mcp:admin"], ["admin"])).toBe("admin");
    expect(gives(["mcp:*"], ["admin"])).toBe("admin");
    // And so is lifting a denial from who has control.
    expect(gives(["admin", "!mcp:admin"], ["admin"])).toBe("admin");
    expect(gives(["admin", "!crm:*"], ["admin", "!crm:*", "!blog:*"])).toBeNull();
    expect(gives(["crm:*", "!crm:view"], ["crm:*"])).toBeNull();
  });

  it("notices a removed denial and a table that goes from some to all", () => {
    expect(accessChanges(catalog, ["crm:*", "!crm:*"], ["crm:*"]).removed).toEqual(["!crm:*"]);
    const c = accessChanges(catalog, ["datasets:clients:read"], ["datasets:payroll:read"]);
    expect(c.added).toEqual(["datasets:payroll:read"]);
    expect(c.areas).toHaveLength(1);
  });
});
