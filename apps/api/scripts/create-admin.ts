/**
 * `kitsuden createadmin`: creates an administrator from the server's own shell, like Django's
 * `createsuperuser`. No setup token: whoever can run this already holds the database.
 *
 *   bun run scripts/create-admin.ts                     asks for the name, email and password
 *   bun run scripts/create-admin.ts --email a@b.c --name "Ada"
 *   KITSUDEN_ADMIN_EMAIL=… KITSUDEN_ADMIN_NAME=… KITSUDEN_ADMIN_PASSWORD=… \
 *     bun run scripts/create-admin.ts --no-input        for scripts and CI
 *
 * The password is never read from the command line (it would stay in the shell's history and in
 * `ps`): it is typed, hidden, twice, or comes from KITSUDEN_ADMIN_PASSWORD.
 *
 * Like `db/seed-user.ts`, it never promotes an account that already exists: with open sign-up,
 * anyone can register an address first, with a password of their own. Promote such an account from
 * the panel (Users) once you know it is yours.
 *
 * Works on any database `src/db` reaches: lite mode (DATABASE_URL=lite) included. In the Docker
 * stack, run it inside the API container with the admin connection:
 *   docker compose exec kitsuden_api sh /app/docker/as-admin.sh bun run scripts/create-admin.ts
 */
import "./lib/real-postgres-only";

import { stdin, stdout } from "node:process";
import { createInterface } from "node:readline";

import { eq } from "drizzle-orm";

import { db } from "../src/db";
import { authUsers } from "../src/db/schema";
import { auth } from "../src/lib/auth";
import { insertCredentialUser } from "../src/lib/first-run";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function fail(message: string): never {
  console.error(`✗ ${message}`);
  process.exit(1);
}

function flag(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  if (i < 0) return undefined;
  const value = process.argv[i + 1];
  if (value === undefined || value.startsWith("--")) fail(`--${name} needs a value`);
  return value;
}

/** One line from the terminal; `hidden` echoes nothing (a password). */
function ask(question: string, hidden = false): Promise<string> {
  return new Promise((done) => {
    const rl = createInterface({ input: stdin, output: stdout, terminal: true });
    if (hidden) {
      // readline writes what is typed through _writeToOutput: keep only the question.
      (rl as unknown as { _writeToOutput: (s: string) => void })._writeToOutput = (s: string) => {
        if (s.startsWith(question)) stdout.write(s);
      };
    }
    rl.question(question, (answer) => {
      rl.close();
      if (hidden) stdout.write("\n");
      done(answer);
    });
  });
}

async function main() {
  if (process.argv.includes("--password")) {
    fail(
      "The password is not taken from the command line: type it when asked, or set KITSUDEN_ADMIN_PASSWORD."
    );
  }
  const noInput = process.argv.includes("--no-input");
  const interactive = !noInput && stdin.isTTY === true;

  let name = flag("name") ?? process.env.KITSUDEN_ADMIN_NAME?.trim() ?? "";
  let email = flag("email") ?? process.env.KITSUDEN_ADMIN_EMAIL?.trim() ?? "";
  let password = process.env.KITSUDEN_ADMIN_PASSWORD ?? "";

  const context = await auth.$context;
  const { minPasswordLength, maxPasswordLength } = context.password.config;

  if (!interactive && (!name || !email || !password)) {
    fail(
      "No terminal to ask on: pass --name and --email (or KITSUDEN_ADMIN_NAME and KITSUDEN_ADMIN_EMAIL) " +
        "and set KITSUDEN_ADMIN_PASSWORD."
    );
  }
  while (!name.trim()) name = (await ask("Name: ")).trim();
  while (!EMAIL.test(email)) {
    if (email) console.error("  That does not look like an email address.");
    email = (await ask("Email: ")).trim();
  }
  email = email.toLowerCase();

  const existing = await db
    .select({ id: authUsers.id, role: authUsers.role })
    .from(authUsers)
    .where(eq(authUsers.email, email))
    .limit(1);
  if (existing[0]?.role === "admin") fail(`${email} is already an administrator.`);
  if (existing.length) {
    fail(
      `An account with ${email} already exists and is not an administrator. This command does not promote it:\n` +
        "  whoever registered it knows its password. Promote it from the panel (Users) once you know it is\n" +
        "  yours, or use another address."
    );
  }

  if (interactive && !password) {
    for (;;) {
      password = await ask(`Password (${minPasswordLength}+ characters): `, true);
      if (password.length < minPasswordLength || password.length > maxPasswordLength) {
        console.error(
          `  It needs between ${minPasswordLength} and ${maxPasswordLength} characters.`
        );
        continue;
      }
      if ((await ask("Password again: ", true)) === password) break;
      console.error("  The two do not match.");
    }
  }
  if (password.length < minPasswordLength || password.length > maxPasswordLength) {
    fail(`The password needs between ${minPasswordLength} and ${maxPasswordLength} characters.`);
  }

  await db.transaction(async (tx) => {
    const user = await insertCredentialUser(tx, { name: name.trim(), email, password });
    // Verified: on a fresh install there may be no way to send the verification email yet.
    await tx
      .update(authUsers)
      .set({ role: "admin", emailVerified: true })
      .where(eq(authUsers.id, user.id));
  });
  password = "";
  console.log(`✓ Administrator ${email} created. Sign in with it in the panel.`);
  process.exit(0);
}

main().catch((error: unknown) => {
  console.error(
    "✗ Could not create the administrator:",
    error instanceof Error ? error.message : error
  );
  process.exit(1);
});
