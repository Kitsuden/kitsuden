/**
 * `KITSUDEN_SIGNUP=readers`: a reader makes their own account by magic link, nobody else does
 * ============================================================================
 *
 * The mode is read once, when `lib/auth.ts` loads (`signup-mode.ts`), and this suite shares one
 * process with the others, so the test sets on `auth.options` what `readers` sets there:
 * password sign-up closed (`signUpClosed`), the magic link still allowed to create an account
 * (`magicLinkSignUpClosed`). Which mode sets which flag is pinned in tests/unit/listen-host.test.ts.
 *
 * What holds, on the real app and database:
 *   - a password sign-up is refused;
 *   - a magic link to a new address creates the account when the link is opened: role `user`
 *     (never staff), address verified, a session;
 *   - `auth:user.created` goes out once, with the account and a verified address, which is what
 *     kon-members needs to link or create the reader's member.
 */

import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { eq, sql } from "drizzle-orm";

import { db } from "../db";
import { authUsers } from "../db/schema";
import { app } from "../index";
import { auth, USER_CREATED_EVENT } from "../lib/auth";
import { hooks } from "../lib/events";

import { generateTestId, isDatabaseAvailable, testIp } from "./setup";

let dbAvailable = false;
const readerEmail = `test-reader-${generateTestId()}@example.com`;
const passwordEmail = `test-reader-pw-${generateTestId()}@example.com`;
const created: unknown[] = [];
const onCreated = (data: unknown) => void created.push(data);

const passwordOptions = () => auth.options.emailAndPassword as { disableSignUp?: boolean };
let passwordWas: boolean | undefined;

function post(path: string, body: unknown): Promise<Response> {
  return Promise.resolve(
    app.request(
      new Request(`http://localhost:3000${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Forwarded-For": testIp() },
        body: JSON.stringify(body),
      })
    )
  );
}

async function magicLinks(to: string): Promise<string[]> {
  const result = await db.execute(sql`
    SELECT payload FROM kitsuden_outbox
    WHERE name = 'system.magic-link' AND payload->>'to' = ${to}
    ORDER BY created_at DESC
  `);
  const rows = (Array.isArray(result) ? result : (result as { rows: unknown[] }).rows) as Array<{
    payload: { url: string };
  }>;
  return rows.map((r) => r.payload.url);
}

async function cleanUp() {
  await db.execute(sql`
    DELETE FROM kitsuden_outbox
    WHERE name = 'system.magic-link' AND payload->>'to' IN (${readerEmail}, ${passwordEmail})
  `);
  await db.execute(sql`DELETE FROM auth_users WHERE email IN (${readerEmail}, ${passwordEmail})`);
}

describe("KITSUDEN_SIGNUP=readers", () => {
  beforeAll(async () => {
    dbAvailable = await isDatabaseAvailable();
    if (!dbAvailable) return;
    await cleanUp();
    passwordWas = passwordOptions().disableSignUp;
    passwordOptions().disableSignUp = true;
    hooks.on(USER_CREATED_EVENT, onCreated);
  });

  afterAll(async () => {
    hooks.off(USER_CREATED_EVENT, onCreated);
    if (!dbAvailable) return;
    passwordOptions().disableSignUp = passwordWas;
    await cleanUp();
  });

  it("refuses a password sign-up", async () => {
    if (!dbAvailable) return;
    const res = await post("/api/auth/sign-up/email", {
      email: passwordEmail,
      password: "TestPassword123!",
      name: "Not a reader",
    });
    expect(res.status).toBe(400);
    const rows = await db.select().from(authUsers).where(eq(authUsers.email, passwordEmail));
    expect(rows).toHaveLength(0);
  });

  it("a magic link makes a reader: role user, verified address, one auth:user.created", async () => {
    if (!dbAvailable) return;
    const res = await post("/api/auth/sign-in/magic-link", {
      email: readerEmail,
      callbackURL: "/",
    });
    expect(res.status).toBe(200);

    // Nothing exists until the link is opened: asking for one creates no account.
    expect(await db.select().from(authUsers).where(eq(authUsers.email, readerEmail))).toHaveLength(
      0
    );

    const [link] = await magicLinks(readerEmail);
    expect(link).toBeDefined();
    const url = new URL(link!);
    const verify = await app.request(
      new Request(`http://localhost:3000${url.pathname}${url.search}`, {
        headers: { "X-Forwarded-For": testIp() },
      })
    );
    expect(verify.status).toBe(302);
    expect(verify.headers.getSetCookie().some((c) => c.includes("session_token="))).toBe(true);

    const [user] = await db
      .select({ id: authUsers.id, role: authUsers.role, verified: authUsers.emailVerified })
      .from(authUsers)
      .where(eq(authUsers.email, readerEmail));
    expect(user).toBeDefined();
    expect(user!.role).toBe("user");
    expect(user!.verified).toBe(true);

    const mine = created.filter((d) => (d as { email?: string }).email === readerEmail);
    expect(mine).toEqual([
      { userId: user!.id, email: readerEmail, name: expect.anything(), emailVerified: true },
    ]);
  });
});
