/**
 * The kon catalog an agent searches before building a kon: the CLI's matching
 * (packages/cli/src/kons/catalog.ts), where it reads the catalog from, and the step
 * the agent guide (llms.txt) puts first under "Building something new".
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { generateAgentGuide, KON_CATALOG_URL } from "../../apps/api/src/lib/agent-guide";
import {
  catalogSource,
  DEFAULT_CATALOG_URL,
  matchCatalog,
  similarKons,
  wordsOf,
  type CatalogKon,
} from "../../packages/cli/src/kons/catalog";

const KONS: CatalogKon[] = [
  {
    id: "kon-booking",
    name: "Booking",
    description: "Reservations with availability",
    keywords: ["appointments"],
  },
  { id: "kon-crm", name: "CRM", description: "Contacts and deals, with a booking link" },
  { id: "kon-wiki", name: "Wiki", description: "Pages", formerIds: ["kon-docs"] },
];

describe("wordsOf", () => {
  it("lower case, no accents, no short or common words, no repeats", () => {
    expect(wordsOf("Un sistema de RESERVAS para las citas, reservas")).toEqual([
      "sistema",
      "reservas",
      "citas",
    ]);
    expect(wordsOf("facturación")).toEqual(["facturacion"]);
  });
});

describe("matchCatalog", () => {
  it("a word in the id beats the same word in a description", () => {
    const r = matchCatalog(KONS, ["booking"]);
    expect(r.map((m) => m.kon.id)).toEqual(["kon-booking", "kon-crm"]);
    expect(r[0]!.score).toBeGreaterThan(r[1]!.score);
  });

  it("a kon that mentions more of the words comes first", () => {
    const r = matchCatalog(KONS, ["contacts", "deals", "booking"]);
    expect(r[0]!.kon.id).toBe("kon-crm");
  });

  it("operation summaries count, and the ones that matched come back", () => {
    const ops = new Map([["kon-wiki", [{ id: "export-pdf", summary: "Export a page as PDF" }]]]);
    const r = matchCatalog(KONS, ["pdf"], ops);
    expect(r).toHaveLength(1);
    expect(r[0]!.kon.id).toBe("kon-wiki");
    expect(r[0]!.operations.map((o) => o.id)).toEqual(["export-pdf"]);
  });

  it("with no words, every kon", () => {
    expect(matchCatalog(KONS, [])).toHaveLength(3);
  });
});

describe("similarKons (make kon)", () => {
  it("the same id, with or without kon-, or a former id", () => {
    expect(similarKons(KONS, "booking").same?.id).toBe("kon-booking");
    expect(similarKons(KONS, "kon-booking").same?.id).toBe("kon-booking");
    expect(similarKons(KONS, "docs").same?.id).toBe("kon-wiki");
  });

  it("close: a word of the name in an id, name, keyword or feature, never the description", () => {
    expect(similarKons(KONS, "appointments-desk").close.map((k) => k.id)).toEqual(["kon-booking"]);
    // "booking" is in the CRM's description only.
    expect(similarKons(KONS, "booking").close).toEqual([]);
  });
});

describe("catalogSource", () => {
  const saved = process.env.KITSUDEN_KON_CATALOG;
  let dir: string | null = null;
  afterEach(() => {
    if (saved === undefined) delete process.env.KITSUDEN_KON_CATALOG;
    else process.env.KITSUDEN_KON_CATALOG = saved;
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = null;
  });

  it("an explicit request wins; KITSUDEN_KON_CATALOG=off turns it off", () => {
    process.env.KITSUDEN_KON_CATALOG = "off";
    expect(catalogSource("x.json")).toBe("x.json");
    expect(catalogSource()).toBeNull();
  });

  it("a kons repository above the folder, or a kitsuden-kons beside one, else the official URL", () => {
    delete process.env.KITSUDEN_KON_CATALOG;
    dir = mkdtempSync(join(tmpdir(), "kon-catalog-source-"));
    const repo = join(dir, "kitsuden-kons");
    mkdirSync(join(repo, "kons", "kon-a"), { recursive: true });
    writeFileSync(join(repo, "catalog.json"), "{}");
    mkdirSync(join(dir, "project", "apps"), { recursive: true });
    expect(catalogSource(undefined, join(repo, "kons", "kon-a"))).toBe(join(repo, "catalog.json"));
    expect(catalogSource(undefined, join(dir, "project", "apps"))).toBe(join(repo, "catalog.json"));
    rmSync(join(repo, "catalog.json"));
    // Without its catalog.json, that repository is passed over (whatever lies above the
    // temp folder decides the rest: on CI, the official URL).
    expect(catalogSource(undefined, join(dir, "project", "apps"))?.startsWith(dir)).toBe(false);
  });
});

describe("the agent guide", () => {
  it("names the same catalog as the CLI", () => {
    expect(KON_CATALOG_URL).toBe(DEFAULT_CATALOG_URL);
  });

  it("puts the search for an existing kon before building one", () => {
    const index = generateAgentGuide({ baseUrl: "https://x.test/api", routes: [] });
    const section = index.split("## Building something new")[1]!.split("\n## ")[0]!;
    const search = section.indexOf("kitsuden kon search <words>");
    expect(search).toBeGreaterThan(-1);
    expect(search).toBeLessThan(section.indexOf("kitsuden make kon <name>"));
    expect(section).toContain(KON_CATALOG_URL);
    expect(section).toContain("kitsuden kon add");
  });
});
