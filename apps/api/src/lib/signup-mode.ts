/**
 * Can strangers create accounts? (`KITSUDEN_SIGNUP=open|closed|readers`)
 * ============================================================================
 *
 * `readAccess: "authenticated"` means "anyone with an account": with sign-up
 * open and no way to close it, that was anyone on the internet. Closed by default
 * in production: an agent backend has no public accounts unless its operator
 * says so. A site with public accounts sets `KITSUDEN_SIGNUP=open`.
 *
 *   · `open`     anyone creates an account: password, magic link, social sign-in.
 *   · `closed`   nobody does; accounts are made by an administrator.
 *   · `readers`  a publication's readers: an account is created only by a magic
 *                link (`/api/auth/sign-in/magic-link`), which proves the address,
 *                with the role `user` (better-auth's default; `role` is not an
 *                input). Password sign-up and the first social sign-in stay
 *                closed, so the team's accounts are still made by hand. kon-members
 *                links each such account to a member (memberships, paywall) and
 *                kon-payments charges it: one identity for the reader. With
 *                `readers`, `readAccess: "authenticated"` means any reader.
 *
 * Unset, it is closed in production, with `KITSUDEN_PUBLIC=true`, and whenever
 * the API listens beyond loopback (security review 2026-11-03: a development API
 * on `0.0.0.0` took sign-ups from the whole network). Open only for a
 * development API on 127.0.0.1/::1, the default outside production.
 *
 * An unknown value counts as closed: a typo must not open registration.
 */

import { listensBeyondLoopback } from "./listen-host";
import { publicOrProduction } from "./placeholder-secrets";

type Env = Record<string, string | undefined>;

export type SignUpMode = "open" | "closed" | "readers";

export function signUpMode(env: Env = process.env): SignUpMode {
  const mode = env["KITSUDEN_SIGNUP"]?.trim().toLowerCase();
  if (mode === "open" || mode === "closed" || mode === "readers") return mode;
  if (mode) {
    console.warn(
      `[auth] KITSUDEN_SIGNUP must be "open", "closed" or "readers": treating "${mode}" as closed.`
    );
    return "closed";
  }
  return publicOrProduction(env) || listensBeyondLoopback(env) ? "closed" : "open";
}

/** Password sign-up and the first social sign-in: open only with `open`. */
export function signUpClosed(env: Env = process.env): boolean {
  return signUpMode(env) !== "open";
}

/** Whether a magic link may create an account: with `open`, and with `readers`. */
export function magicLinkSignUpClosed(env: Env = process.env): boolean {
  return signUpMode(env) === "closed";
}
