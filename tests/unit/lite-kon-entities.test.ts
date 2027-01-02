/**
 * Lite mode has ONE connection, held by the request's transaction: an entity's definition read on the
 * global db from inside a request waits for that same request for ever, and the whole API with it.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ lite: true, global: vi.fn() }));
vi.mock("../../apps/api/src/db", () => ({
  get isLiteMode() {
    return state.lite;
  },
  db: { execute: state.global },
}));

const { konEntities } = await import("../../apps/api/src/lib/kon-entities");
const { runInRequestScope } = await import("../../packages/engine/src/request-scope");

const row = {
  id: "00000000-0000-4000-8000-000000000001",
  kon_id: "kon-shop",
  slug: "shop-items",
  name: "Items",
  schema: [{ key: "name", type: "text", label: "name", required: true }],
  policy_json: {},
};
const request = (execute: unknown) => ({ tx: { execute } }) as never;

beforeEach(() => {
  state.lite = true;
  state.global.mockReset().mockResolvedValue({ rows: [row] });
});

describe("reading an entity's definition", () => {
  it("in lite mode, inside a request, uses the request's connection and never the global one", async () => {
    const own = vi.fn().mockResolvedValue({ rows: [row] });
    const found = await runInRequestScope(request(own), () => konEntities.describe("shop-items"));
    expect(found?.slug).toBe("shop-items");
    expect(own).toHaveBeenCalled();
    expect(state.global).not.toHaveBeenCalled();
  });

  it("in lite mode, outside a request, uses the global connection", async () => {
    expect((await konEntities.describe("shop-items"))?.slug).toBe("shop-items");
    expect(state.global).toHaveBeenCalled();
  });

  it("on Postgres stays the system's, also inside a request: row policies must not hide it", async () => {
    state.lite = false;
    const own = vi.fn();
    await runInRequestScope(request(own), () => konEntities.describe("shop-items"));
    expect(state.global).toHaveBeenCalled();
    expect(own).not.toHaveBeenCalled();
  });
});
