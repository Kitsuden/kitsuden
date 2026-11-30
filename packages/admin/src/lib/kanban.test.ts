/** The kanban's columns and card facts ($lib/kanban.ts). */
import { describe, expect, it } from "vitest";

import {
  cardFacts,
  columnOf,
  humanize,
  kanbanColumns,
  titleFieldOf,
  type SchemaProperty,
} from "./kanban";

/** The games table, as `/api/explorer/schema/json/games` describes it. */
const games: Record<string, SchemaProperty> = {
  id: { type: "string", format: "uuid", readOnly: true },
  title: { type: "string" },
  slug: { type: "string" },
  subtitle: { type: "string" },
  description: { type: "object" },
  excerpt: { type: "string" },
  release_date: { type: "string", format: "date-time" },
  status: { type: "string", enum: ["draft", "published", "archived"] },
  // varchar(255): short text all the same.
  developer: { type: "string", maxLength: 255 },
  publisher: { type: "string", maxLength: 255 },
  metacritic_score: { type: "integer" },
  user_rating: { type: "number" },
  cover_art_id: { type: "string" },
  trailer_url: { type: "string", format: "uri" },
  specs: { type: "object" },
  is_featured_on_home: { type: "boolean" },
  created_at: { type: "string", format: "date-time", readOnly: true },
  updated_at: { type: "string", format: "date-time", readOnly: true },
  search_vector: { type: "string" },
};

const rows = [
  {
    id: "1",
    title: "Dawnwalker",
    status: "published",
    release_date: "2026-09-03",
    developer: "Rebel Wolves",
    publisher: "Bandai",
    metacritic_score: null,
    is_featured_on_home: false,
  },
  {
    id: "2",
    title: "Aniimo",
    status: "published",
    release_date: "2026-11-01",
    developer: "Pawprint",
    publisher: "Pawprint",
    metacritic_score: null,
    is_featured_on_home: true,
  },
];

describe("kanban columns", () => {
  it("every value of the enum, in its order, even with no card in it", () => {
    const cols = kanbanColumns(rows, "status", {
      values: games.status!.enum,
      noValue: "No status",
    });
    expect(cols.map((c) => c.label)).toEqual(["Draft", "Published", "Archived"]);
  });

  it("then values the rows have that the schema does not list, then the empty column", () => {
    const cols = kanbanColumns(
      [...rows, { id: "3", status: "review" }, { id: "4", status: null }],
      "status",
      { values: ["draft", "published"], noValue: "No status" }
    );
    expect(cols).toEqual([
      { value: "draft", label: "Draft" },
      { value: "published", label: "Published" },
      { value: "review", label: "Review" },
      { value: null, label: "No status" },
    ]);
    expect(columnOf({ status: "" }, "status")).toBeNull();
    expect(columnOf({ status: "draft" }, "status")).toBe("draft");
  });

  it("labels are whole words, never cut", () => {
    expect(humanize("in_progress")).toBe("In progress");
    expect(humanize("releaseDate")).toBe("Release date");
  });
});

describe("card facts", () => {
  it("three facts the rows fill: a date first, then short text; no ids, slugs, long text or links", () => {
    const facts = cardFacts(games, rows, { title: "title", groupBy: "status" });
    expect(facts.map((f) => f.key)).toEqual(["release_date", "developer", "publisher"]);
    expect(facts[0]).toMatchObject({ kind: "date", label: "Release date" });
  });

  it("a yes/no that is almost always no does not push out a filled field", () => {
    const many = Array.from({ length: 10 }, (_, i) => ({
      ...rows[0],
      id: String(i),
      developer: i < 7 ? "Studio" : null,
      is_featured_on_home: i === 0,
    }));
    const keys = cardFacts(games, many, { title: "title", groupBy: "status" }).map((f) => f.key);
    expect(keys).toContain("developer");
    expect(keys).not.toContain("is_featured_on_home");
  });

  it("the kon's own card fields win, minus the title and the column field", () => {
    const facts = cardFacts(games, rows, {
      title: "title",
      groupBy: "status",
      explicit: ["title", "status", "metacritic_score", "developer"],
    });
    expect(facts.map((f) => [f.key, f.kind])).toEqual([
      ["metacritic_score", "number"],
      ["developer", "text"],
    ]);
  });

  it("the title is the kon's first card field, else a usual name", () => {
    expect(titleFieldOf(games)).toBe("title");
    expect(titleFieldOf(games, ["name"])).toBe("name");
    expect(titleFieldOf({ amount: { type: "number" } })).toBeNull();
  });
});
