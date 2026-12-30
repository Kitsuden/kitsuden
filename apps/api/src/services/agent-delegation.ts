/**
 * An agent acting for a person: who can be acted for, and with which scopes
 * ============================================================================
 *
 * The agent never lends the person anything, nor the person the agent: what runs
 * must be granted to each of them on its own (lib/operations-mcp.ts). Here, the
 * two inputs of that check: the person as the database knows them NOW, and the
 * agent's scopes without the grants that person could not have given it.
 *
 * And what may be stored of such a run. Traces are read by whoever administers the
 * agents, who may not see the documents that person sees: a trace keeps the
 * question, the tools it used and how long each text was, never the text.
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

/** A text as a trace may keep it: of a delegated run, only how long it was. */
export function traceText(text: string, delegated: boolean): string {
  return delegated ? `[not stored: ${text.length} characters]` : text;
}

/** The model writes the argument names too: one that is not shaped like a name is a text. */
const ARGUMENT_NAME = /^[\w.-]{1,64}$/;

/** A tool's arguments as a trace may keep them: of a delegated run, only their names. */
export function traceArguments(
  a: Record<string, unknown>,
  delegated: boolean
): Record<string, unknown> {
  if (!delegated) return a;
  return { argumentNames: argumentNames(a) };
}

/** The names of a delegated call's arguments, as they may be stored. */
export function argumentNames(a: Record<string, unknown> | null): string[] {
  return Object.keys(a ?? {})
    .sort()
    .map((name) => (ARGUMENT_NAME.test(name) ? name : traceText(name, true)));
}
