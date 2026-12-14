/**
 * Deleting an account and `auth:user.deleted` (routes/account-deletion.ts, lib/auth.ts)
 * ============================================================================
 *
 * The core had no way to delete an account, and the kons never heard of one. What must hold:
 *   · DELETE /api/admin/accounts/:id is for human administrators, with `confirm` repeating the id;
 *   · nobody deletes their own account there, nor the last administrator;
 *   · the deletion revokes the person's agent keys and goes through better-auth's deleteUser;
 *   · better-auth's `user.delete.after` hook emits `auth:user.deleted` with the id alone.
 */
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  actor: { id: "u_admin", role: "admin" } as { id: string; role: string },
  target: { role: "user" } as null | { role: string },
  admins: 2,
  deleted: [] as string[],
  revoked: [] as Array<{ id: string; reason: string; by: string | null }>,
}));

vi.mock("../../apps/api/src/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  auth: {
    api: {
      getSession: vi.fn(async () => ({
        user: { ...state.actor, email: "a@example.test" },
        session: { id: "s1", userId: state.actor.id },
      })),
    },
    $context: Promise.resolve({
      internalAdapter: {
        deleteUser: vi.fn(async (id: string) => {
          state.deleted.push(id);
        }),
      },
    }),
  },
}));

vi.mock("../../apps/api/src/db", () => {
  // `select({ role })…limit(1)` reads the target; `select({ value: count() })…where()` counts admins.
  let counting = false;
  const chain = {
    select: (fields: Record<string, unknown>) => {
      counting = "value" in fields;
      return chain;
    },
    from: () => chain,
    where: () => chain,
    limit: async () => (state.target ? [state.target] : []),
    then: (resolve: (rows: unknown[]) => unknown) =>
      resolve(counting ? [{ value: state.admins }] : state.target ? [state.target] : []),
  };
  return { db: chain, isLiteMode: false };
});

vi.mock("../../apps/api/src/services/agent-auth", () => ({
  revokeKeysOfFormerAdmin: vi.fn(async (id: string, reason: string, by: string | null) => {
    state.revoked.push({ id, reason, by });
    return ["k1"];
  }),
}));

import { events } from "../../apps/api/src/lib/events";
import { accountDeletionRoutes } from "../../apps/api/src/routes/account-deletion";

const app = new Hono();
app.route("/api/admin/accounts", accountDeletionRoutes);
const del = (path: string) =>
  app.request(path, { method: "DELETE", headers: { cookie: "session=x" } });

beforeEach(() => {
  state.actor = { id: "u_admin", role: "admin" };
  state.target = { role: "user" };
  state.admins = 2;
  state.deleted = [];
  state.revoked = [];
});

describe("DELETE /api/admin/accounts/:id", () => {
  it("deletes the account through better-auth and revokes the keys it minted", async () => {
    const r = await del("/api/admin/accounts/u_ana?confirm=u_ana");
    expect(r.status, await r.clone().text()).toBe(200);
    const body = (await r.json()) as Record<string, unknown>;
    expect((body.data ?? body) as unknown).toEqual({ deleted: true, id: "u_ana", revokedKeys: 1 });
    expect(state.deleted).toEqual(["u_ana"]);
    expect(state.revoked).toEqual([{ id: "u_ana", reason: "deleted", by: "u_admin" }]);
  });

  it("wants confirm, and it must repeat the id", async () => {
    expect((await del("/api/admin/accounts/u_ana")).status).toBe(422);
    expect((await del("/api/admin/accounts/u_ana?confirm=u_other")).status).toBe(400);
    expect(state.deleted).toEqual([]);
    expect(state.revoked).toEqual([]);
  });

  it("does not delete one's own account, nor the last administrator", async () => {
    expect((await del("/api/admin/accounts/u_admin?confirm=u_admin")).status).toBe(409);
    state.target = { role: "admin" };
    state.admins = 1;
    expect((await del("/api/admin/accounts/u_boss?confirm=u_boss")).status).toBe(409);
    state.admins = 2;
    expect((await del("/api/admin/accounts/u_boss?confirm=u_boss")).status).toBe(200);
    expect(state.deleted).toEqual(["u_boss"]);
  });

  it("answers 404 for an account that does not exist", async () => {
    state.target = null;
    expect((await del("/api/admin/accounts/u_nobody?confirm=u_nobody")).status).toBe(404);
    expect(state.deleted).toEqual([]);
  });

  it("is for human administrators only", async () => {
    state.actor = { id: "u_editor", role: "editor" };
    expect((await del("/api/admin/accounts/u_ana?confirm=u_ana")).status).toBe(403);
    state.actor = { id: "agent-1", role: "agent" };
    expect((await del("/api/admin/accounts/u_ana?confirm=u_ana")).status).toBe(403);
    expect(state.deleted).toEqual([]);
  });
});

describe("auth:user.deleted", () => {
  it("better-auth's delete.after hook emits it with the id alone", async () => {
    const real = await vi.importActual<typeof import("../../apps/api/src/lib/auth")>(
      "../../apps/api/src/lib/auth"
    );
    expect(real.USER_DELETED_EVENT).toBe("auth:user.deleted");
    const after = (
      real.auth.options.databaseHooks as unknown as {
        user: { delete: { after: (user: Record<string, unknown>, ctx: null) => Promise<void> } };
      }
    ).user.delete.after;

    const heard: unknown[] = [];
    const listener = (payload: unknown) => heard.push(payload);
    events.on("auth:user.deleted", listener);
    try {
      await after({ id: "u_ana", email: "ana@example.test", name: "Ana" }, null);
    } finally {
      events.off("auth:user.deleted", listener);
    }
    expect(heard).toEqual([{ userId: "u_ana" }]);
  });
});
