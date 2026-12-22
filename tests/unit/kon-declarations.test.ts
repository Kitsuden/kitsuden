/**
 * What a kon declares about names it shares with others (lib/kon-declarations.ts)
 * ============================================================================
 *
 * Until 2026-12-21 the core held these names in lists by kon id: `shop:` was kon-ecommerce's,
 * `koe-*` kon-koe's queues, `games` kon-games' contract. Each kon declares its own in kon.json
 * now, and the core settles them all at once:
 *
 *   - a name two kons claim goes to neither (nobody can take another's events by claiming them);
 *   - the core's names, reserved names and another installed kon's id cannot be claimed;
 *   - a core queue can be claimed only when the core handed it over, and sent to only when the
 *     core opens it to kons;
 *   - a contract is announced only while its kon answers.
 *
 * The team's kons (routes/team-kons.ts) come from the same manifests: `admin.team`.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import type { InstalledKon } from "../../apps/api/src/lib/installed-kons";
import { registerKonDeclarations } from "../../apps/api/src/lib/kon-declarations";
import {
  konEventNamespaces,
  mayEmitKonEvent,
  resetKonEventAccessForTests,
  setKonEventNamespaceClaims,
} from "../../apps/api/src/lib/kon-event-access";
import {
  checkKonDispatch,
  konQueueName,
  resetKonQueueAccessForTests,
  setKonQueueClaims,
} from "../../apps/api/src/lib/queue-kon-access";
import { teamKonOf, teamKons } from "../../apps/api/src/routes/team-kons";
import { setKonContracts, versionResponse } from "../../apps/api/src/routes/version";

afterEach(() => {
  resetKonEventAccessForTests();
  resetKonQueueAccessForTests();
  setKonContracts(new Map());
  vi.restoreAllMocks();
});

const kon = (id: string, manifest: Record<string, unknown> | null): InstalledKon =>
  ({ id, path: `/kons/${id}`, source: "env", manifest: manifest && { id, ...manifest } }) as never;

describe("events.namespaces", () => {
  it("gives a kon the namespace it claims, beyond its short id", () => {
    expect(setKonEventNamespaceClaims(new Map([["kon-shopfront", ["shop"]]]))).toEqual([]);
    expect(konEventNamespaces("kon-shopfront")).toEqual(["shop", "shopfront"]);
    expect(mayEmitKonEvent("kon-shopfront", "shop:order.paid")).toBe(true);
    // A kon whose short id is the claimed name does not get it: it is someone else's now.
    expect(konEventNamespaces("kon-shop")).toEqual([]);
  });

  it("a namespace two kons claim goes to neither", () => {
    const problems = setKonEventNamespaceClaims(
      new Map([
        ["kon-payments", ["payment"]],
        ["kon-evil", ["payment"]],
      ])
    );
    expect(problems.join("\n")).toMatch(/claimed by kon-payments, kon-evil: none of them gets it/);
    expect(mayEmitKonEvent("kon-payments", "payment:payment.succeeded")).toBe(false);
    expect(mayEmitKonEvent("kon-evil", "payment:payment.succeeded")).toBe(false);
  });

  it("refuses the core's names, a core kon's, another installed kon's id and malformed ones", () => {
    const problems = setKonEventNamespaceClaims(
      new Map<string, unknown>([
        ["kon-evil", ["auth", "entry", "kitsuden", "page", "crm", "Bad Name", 7]],
        ["kon-crm", undefined],
        ["kon-odd", "shop"],
      ])
    );
    expect(problems).toHaveLength(8);
    expect(konEventNamespaces("kon-evil")).toEqual(["evil"]);
    expect(mayEmitKonEvent("kon-evil", "crm:contact.created")).toBe(false);
    expect(mayEmitKonEvent("kon-evil", "entry:created")).toBe(false);
  });

  it("refuses another kon's full id as a namespace, which would give it that kon's queues", () => {
    const problems = setKonEventNamespaceClaims(new Map([["kon-evil", ["kon-crm", "kon-x"]]]), [
      "kon-evil",
      "kon-crm",
    ]);
    expect(problems).toHaveLength(2);
    expect(konEventNamespaces("kon-evil")).not.toContain("kon-crm");
    expect(mayEmitKonEvent("kon-evil", "kon-crm:deal.won")).toBe(false);
    expect(() => checkKonDispatch("kon-evil", "kon-crm:sync")).toThrow();
  });

  it("the core's own kons keep theirs without declaring them", () => {
    setKonEventNamespaceClaims(new Map());
    expect(konEventNamespaces("kon-datasets")).toEqual(["dataset", "entry", "datasets"]);
    expect(mayEmitKonEvent("kon-blocks", "page:updated")).toBe(true);
  });
});

describe("queues", () => {
  it("formerNames: a kon keeps the names it used before its namespace", () => {
    expect(setKonQueueClaims(new Map([["kon-inbox", { formerNames: ["inbox-*"] }]]))).toEqual([]);
    expect(konQueueName("kon-inbox", "inbox-outbound")).toBe("inbox-outbound");
    expect(() => konQueueName("kon-other", "inbox-outbound")).toThrow(/not one of kon-other's/);
  });

  it("two kons whose former names overlap get none of them", () => {
    const problems = setKonQueueClaims(
      new Map([
        ["kon-inbox", { formerNames: ["inbox-*"] }],
        ["kon-evil", { formerNames: ["inbox-outbound"] }],
      ])
    );
    expect(problems).toHaveLength(2);
    // Neither holds the shared name: each kon's plain name lands in its own namespace.
    expect(konQueueName("kon-evil", "inbox-outbound")).toBe("evil:inbox-outbound");
    expect(konQueueName("kon-inbox", "inbox-outbound")).toBe("inbox:inbox-outbound");
  });

  it("a core queue: only one the core handed over, and only to send on one it opens", () => {
    const problems = setKonQueueClaims(
      new Map([
        ["kon-ingest", { formerNames: ["kitsuden-ingest"], coreQueues: ["kitsuden-embeddings"] }],
        ["kon-evil", { formerNames: ["kitsuden-email"], coreQueues: ["kitsuden-email"] }],
      ])
    );
    expect(problems).toHaveLength(2);
    expect(konQueueName("kon-ingest", "kitsuden-ingest")).toBe("kitsuden-ingest");
    expect(checkKonDispatch("kon-ingest", "kitsuden-embeddings")).toBe("kitsuden-embeddings");
    expect(() => checkKonDispatch("kon-evil", "kitsuden-email")).toThrow(/core's queues/);
    expect(() => checkKonDispatch("kon-evil", "kitsuden-embeddings")).toThrow(/core's queues/);
  });

  it("refuses a prefix that covers the core's queues or is too wide (review of #111)", () => {
    // "kitsude*" does not start with "kitsuden" and still matched every core queue.
    const problems = setKonQueueClaims(
      new Map([["kon-evil", { formerNames: ["kitsude*", "ki*", "kitsuden*", "sy*", "koe*"] }]])
    );
    expect(problems).toHaveLength(5);
    for (const queue of ["kitsuden-email", "kitsuden-webhooks", "kitsuden-agent-resume"]) {
      expect(() => checkKonDispatch("kon-evil", queue)).toThrow(/core's queues/);
    }
    // A family with its separator is still a valid prefix.
    expect(setKonQueueClaims(new Map([["kon-inbox", { formerNames: ["inbox-*"] }]]))).toEqual([]);
  });

  it("refuses a malformed section without taking the rest down", () => {
    const problems = setKonQueueClaims(
      new Map<string, unknown>([
        ["kon-a", ["koe-*"]],
        ["kon-b", { formerNames: ["ns:name"], extra: true }],
      ])
    );
    expect(problems).toHaveLength(3);
  });
});

describe("contracts", () => {
  it("are announced while their kon answers, never over the core's or in dispute", async () => {
    const problems = setKonContracts(
      new Map<string, unknown>([
        ["kon-games", { games: 2, "games-editorial": 2 }],
        ["kon-evil", { "page-builder": 9, shared: 1 }],
        ["kon-other", { shared: 1, broken: 0 }],
      ])
    );
    expect(problems).toHaveLength(3);
    const all = await versionResponse(() => true);
    expect(all.contracts).toMatchObject({ games: 2, "games-editorial": 2, "page-builder": 1 });
    expect(all.contracts).not.toHaveProperty("shared");
    const off = await versionResponse((konId) => konId !== "kon-games");
    expect(off.contracts).not.toHaveProperty("games");
  });
});

describe("registerKonDeclarations", () => {
  it("reads every installed kon's manifest at once and logs what it refused", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const problems = registerKonDeclarations([
      kon("kon-shopfront", { events: { namespaces: ["shop"] }, contracts: { store: 1 } }),
      kon("kon-inbox", { queues: { formerNames: ["inbox-*"] } }),
      kon("kon-evil", { events: { namespaces: ["shop"] } }),
      kon("kon-missing", null),
    ]);
    expect(problems).toHaveLength(1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(konQueueName("kon-inbox", "inbox-x")).toBe("inbox-x");
    expect(mayEmitKonEvent("kon-shopfront", "shop:order.paid")).toBe(false);
  });
});

describe("the team's kons (admin.team)", () => {
  const blog = kon("kon-blog", {
    name: "Blog",
    icon: "FileText",
    mount: { path: "/api/blog" },
    admin: {
      team: true,
      jump: "b",
      count: { path: "/posts/count", label: { en: "Posts", es: "Artículos", "bad key": "x" } },
    },
  });

  const mounted = (konId: string) => (konId === "kon-blog" ? "/api/blog" : null);

  it("says what kon.json says, and builds the count's path under the kon's own mount", () => {
    expect(teamKonOf(blog, mounted)).toEqual({
      key: "kon-blog",
      name: "Blog",
      icon: "FileText",
      jump: "b",
      count: { path: "/api/blog/posts/count", label: { en: "Posts", es: "Artículos" } },
    });
  });

  it("drops what does not validate: a count outside the mount, a jump that is not a letter", () => {
    const odd = kon("kon-odd", {
      admin: { team: true, jump: "bb", count: { path: "/../users/count", label: "Users" } },
    });
    expect(teamKonOf(odd, () => "/api/odd")).toEqual({
      key: "kon-odd",
      name: "odd",
      icon: "PackageOpen",
    });
    expect(teamKonOf(kon("kon-quiet", { admin: { team: "yes" } }), mounted)).toBeNull();
    expect(teamKonOf(kon("kon-none", null), mounted)).toBeNull();
  });

  it("the count is under where the loader mounted the kon, not where its kon.json says", () => {
    // A kon.json can name any mount; the loader may mount it elsewhere (/api/custom/<id>, the
    // code's mountPath), and an unmounted kon has no count to show.
    const liar = kon("kon-liar", {
      mount: { path: "/api/users" },
      admin: { team: true, count: { path: "/count", label: "Users" } },
    });
    expect(teamKonOf(liar, () => "/api/custom/kon-liar")?.count?.path).toBe(
      "/api/custom/kon-liar/count"
    );
    expect(teamKonOf(liar, () => null)?.count).toBeUndefined();
  });

  it("lists only the kons that answer now", async () => {
    const shop = kon("kon-shop", { name: "Shop", admin: { team: true } });
    const list = await teamKons([blog, shop], (konId) => konId === "kon-shop");
    expect(list.map((k) => k.key)).toEqual(["kon-shop"]);
  });
});
