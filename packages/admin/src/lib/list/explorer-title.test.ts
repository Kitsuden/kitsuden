/**
 * A grid view's `titleField` (kon.json) names the column that says whose row it is. It wins over
 * the guess, even when it is the table's primary key, which the list hides otherwise:
 * kon-office's `office_desks` is keyed by the agent's id and has no other column to name a row.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const get = vi.fn();
vi.mock("$lib/api", () => ({ api: { get: (...a: unknown[]) => get(...a) } }));
vi.mock("$lib/explorer-tables", () => ({ knownTables: async () => new Set<string>() }));

import { explorerSource } from "./source";

const schema = {
  properties: {
    agent_id: { type: "string", maxLength: 64 },
    seat: { type: "integer" },
    look: { type: "string", maxLength: 32 },
    updated_by: { type: "string" },
  },
  "x-kitsuden": { primaryKey: "agent_id" },
};

const input = {
  konId: "kon-office",
  viewId: "seats",
  table: "office_desks",
  label: "Seats",
  singular: "Seat",
};

describe("explorerSource titleField", () => {
  beforeEach(() => {
    get.mockReset();
    get.mockResolvedValue(schema);
  });

  it("without one, guesses and keeps the primary key hidden", async () => {
    const s = await explorerSource(input);
    expect(s.titleField).not.toBe("agent_id");
    expect(s.fields.find((f) => f.key === "agent_id")?.hidden).toBe(true);
  });

  it("with one, names the row by it, primary key or not", async () => {
    const s = await explorerSource({ ...input, titleField: "agent_id" });
    expect(s.titleField).toBe("agent_id");
  });

  it("ignores a titleField the table does not have", async () => {
    const s = await explorerSource({ ...input, titleField: "nope" });
    expect(s.titleField).not.toBe("nope");
  });
});
