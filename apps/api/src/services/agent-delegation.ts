/**
 * An agent acting for a person: who can be acted for, and with which scopes
 * ============================================================================
 *
 * The agent never lends the person anything, nor the person the agent: what runs
 * must be granted to each of them on its own (lib/operations-mcp.ts). Here, the
 * two inputs of that check: the person as the database knows them NOW, and the
 * agent's scopes without the grants that person could not have given it.
 */

import { isDenial } from "@kitsuden/shared";
import { eq } from "drizzle-orm";

import { db } from "../db";
import { authUsers } from "../db/schema-core";
import { humanCanDelegate } from "../lib/oauth/tokens";

/** A person an agent acts for, as read from the database. */
export interface Delegate {
  userId: string;
  role: "admin" | "editor";
  name: string;
  email: string;
}

/** The agent's scopes when it acts for `role`: every denial, and the grants that role can delegate. */
export function delegatedScopes(role: Delegate["role"], scopes: readonly string[]): string[] {
  return scopes.filter((s) => isDenial(s) || humanCanDelegate(role, s));
}

/**
 * The person `userId` is now, and what the agent keeps when acting for them.
 * Refused unless the account exists and is an administrator's or an editor's.
 * Call it again before each use: an account can be deleted or demoted meanwhile.
 */
export async function delegateOf(
  userId: string,
  agentScopes: string[]
): Promise<{ ok: true; person: Delegate; scopes: string[] } | { ok: false; reason: string }> {
  const [account] = await db
    .select({ role: authUsers.role, name: authUsers.name, email: authUsers.email })
    .from(authUsers)
    .where(eq(authUsers.id, userId))
    .limit(1);
  if (!account) return { ok: false, reason: "the person's account no longer exists" };
  const { role, name, email } = account;
  if (role !== "admin" && role !== "editor") {
    return {
      ok: false,
      reason: "the person is not an administrator or an editor",
    };
  }
  return {
    ok: true,
    person: { userId, role, name, email },
    scopes: delegatedScopes(role, agentScopes),
  };
}
