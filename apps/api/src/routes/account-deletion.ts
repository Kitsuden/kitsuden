/**
 * Deleting an account
 * ============================================================================
 *
 * `DELETE /api/admin/accounts/:id?confirm=<id>`: an administrator deletes someone's account.
 * Until this existed the core had no way to do it (better-auth's `/delete-user` is off), so a
 * person who asked to be forgotten was removed by hand in `psql`, and the kons never knew.
 *
 * The deletion goes through better-auth's `internalAdapter.deleteUser`: it removes the sessions,
 * the linked accounts and the user, and runs the `user.delete.after` hook of lib/auth.ts, which
 * emits `auth:user.deleted` with `{ userId }` once the transaction committed. The kons listen to
 * that event to erase what they keep about the person (docs/kons/events.md). Rows of the core
 * that point at the user follow their foreign keys (`cascade` or `set null`).
 *
 * ── THE PROTECTIONS ────────────────────────────────────────────────────────
 *
 *   · `confirm` must repeat the id: a request built by mistake does not delete anyone.
 *   · Not oneself: an administrator who deletes their own account is locked out by one click.
 *   · Not the last administrator, for the same reason as `PATCH /users/:id/role`.
 *   · Humans only: an agent with the `admin` scope does not delete people.
 *   · The static agent keys the person minted are revoked first (`revokeKeysOfFormerAdmin`),
 *     as when an administrator is demoted.
 */
import { defineOperation } from "@kitsuden/shared";
import { count, eq } from "drizzle-orm";
import type { MiddlewareHandler } from "hono";
import { z } from "zod";

import { operationsRouter, type AnyOperation } from "../../../../packages/engine/src/operations";
import { db } from "../db";
import { authUsers } from "../db/schema";
import { auth } from "../lib/auth";
import { registerCoreOperations } from "../lib/core-operations";
import { optionalAuth, requireAuth } from "../middleware/auth";
import { requireAdminRole } from "../middleware/auth-guard";
import { revokeKeysOfFormerAdmin } from "../services/agent-auth";

import { humansOnly } from "./approvals";

export const ACCOUNT_DELETION_ROUTE = "/api/admin/accounts";

type Refusal = { error: string; message: string; code: string };

/** Why this administrator may not delete that account, or null. */
export async function accountDeletionRefusal(
  actorId: string | undefined,
  targetId: string
): Promise<{ status: 404 | 409; body: Refusal } | null> {
  if (actorId === targetId) {
    return {
      status: 409,
      body: {
        error: "You cannot delete your own account here",
        message: "Ask another administrator; that way nobody is locked out by one click.",
        code: "KITSUDEN_E_CONFLICT",
      },
    };
  }
  const [target] = await db
    .select({ role: authUsers.role })
    .from(authUsers)
    .where(eq(authUsers.id, targetId))
    .limit(1);
  if (!target) {
    return {
      status: 404,
      body: {
        error: "User not found",
        message: "No account has that id.",
        code: "KITSUDEN_E_NOT_FOUND",
      },
    };
  }
  if (target.role === "admin") {
    const [{ value: admins }] = await db
      .select({ value: count() })
      .from(authUsers)
      .where(eq(authUsers.role, "admin"));
    if (Number(admins) <= 1) {
      return {
        status: 409,
        body: {
          error: "They are the last administrator",
          message:
            "Deleting them would leave the installation with nobody to administer it. Appoint another one first.",
          code: "KITSUDEN_E_CONFLICT",
        },
      };
    }
  }
  return null;
}

export const accountDeletionOperations: AnyOperation[] = [
  defineOperation({
    id: "delete-user-account",
    method: "DELETE",
    route: "/:id",
    access: "session",
    permission: { roles: ["admin"] },
    before: [requireAdminRole as unknown as MiddlewareHandler, humansOnly],
    sensitive: true,
    mcp: { exclude: "Deleting a person's account is decided by a human administrator." },
    tags: ["users"],
    summary: "Delete a user account (admin)",
    description:
      "Deletes the account, its sessions and its sign-in methods, revokes the agent keys it minted and emits auth:user.deleted so every kon erases what it keeps about the person. `confirm` must repeat the id. Refused for one's own account and for the last administrator.",
    input: {
      params: z.object({ id: z.string().min(1).max(255) }),
      query: z.object({ confirm: z.string().min(1).max(255) }),
    },
    output: {
      schema: z.object({ deleted: z.literal(true), id: z.string(), revokedKeys: z.number().int() }),
    },
    handle: async ({ params, query }, { c, user }) => {
      const id = (params as { id: string }).id;
      if ((query as { confirm: string }).confirm !== id) {
        return c.json(
          {
            error: "Confirmation does not match",
            message: "Repeat the account's id in `confirm` to delete it.",
            code: "KITSUDEN_E_VALIDATION",
          },
          400
        );
      }
      const actorId = (user as { id?: string } | null)?.id;
      const refusal = await accountDeletionRefusal(actorId, id);
      if (refusal) return c.json(refusal.body, refusal.status);

      const revokedKeys = (await revokeKeysOfFormerAdmin(id, "deleted", actorId ?? null)).length;
      const context = await auth.$context;
      await context.internalAdapter.deleteUser(id);

      console.info(`[System] ${actorId ?? "?"} deleted the account ${id}`);
      return { deleted: true as const, id, revokedKeys };
    },
  }),
];

registerCoreOperations({
  konId: "kon-accounts",
  mountPath: ACCOUNT_DELETION_ROUTE,
  description: "Deleting a person's account (administrators only); kons hear auth:user.deleted.",
  operations: accountDeletionOperations,
});

const context = { auth: { requireAuth, optionalAuth } } as never;
export const accountDeletionRoutes = operationsRouter(
  "kon-accounts",
  accountDeletionOperations,
  context
);
