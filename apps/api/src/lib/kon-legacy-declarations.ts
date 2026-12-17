/**
 * What the core applied for the kons of Kitsuden/kitsuden-kons before they declared it themselves
 * ============================================================================
 *
 * Until 2026-12-07 the core named these kons in its own lists: role gates in
 * `middleware/auth-guard.ts`, own body limits in `lib/body-limit.ts`, the magic-link limit in
 * `lib/rate-limiter.ts` and the event grants in `lib/kon-event-access.ts`. Each kon now declares
 * them (kon.json `http` and `events`, `rateLimits` in its definition), and the core applies what it
 * declares (lib/kon-http.ts).
 *
 * A kon published before that declares none of it. With a new core and that kon, `/api/crm` would
 * be open to any account, the dms files would lose their admin gate and `/api/members/signin`
 * would send magic links without a brake. So until the kons' minimum supported versions declare
 * it, the core keeps these entries, with the same shape the kons now declare, and applies one
 * ONLY when the kon declares nothing of that kind:
 *
 * - `http`: when its kon.json has no `http` section (lib/kon-http.ts `registerKonHttp`).
 * - `events`: when the emitting kon shares nothing (lib/kon-event-access.ts).
 * - `rateLimits`: each route the kon does not limit itself (lib/module-loader.ts), and at startup
 *   for a kon reserved for activation without a restart, whose code limits cannot be read then.
 *
 * Every entry is a copy of what that kon declares from the versions of Kitsuden/kitsuden-kons#35
 * on. Remove an entry when those versions are the oldest the core supports; do not add new ones:
 * a kon declares what it needs.
 */
import type { KonRateLimit } from "@kitsuden/shared";

import type { KonHttpDeclaration } from "./kon-http";

const WRITE = ["POST", "PUT", "PATCH", "DELETE"];

/** kon.json `http`, by kon id. */
export const LEGACY_KON_HTTP: Readonly<Record<string, KonHttpDeclaration>> = {
  "kon-academy-lms": { ownBodyLimit: ["/media"] },
  "kon-autobattler": { gates: [{ path: "/sets/import", role: "staff" }] },
  "kon-blog": {
    gates: [
      { path: "/source", role: "staff", withoutKonScope: true },
      { path: "/", methods: WRITE, role: "staff" },
    ],
  },
  "kon-booking": { gates: [{ path: "/", role: "session" }] },
  "kon-cardsim": {
    gates: [
      {
        path: "/games",
        methods: WRITE,
        pattern: "^/games(/[^/]+/(cards|sync-catalog))?/?$",
        role: "staff",
      },
    ],
  },
  "kon-crm": { gates: [{ path: "/", role: "staff", pattern: "^/(?!public(/|$))" }] },
  "kon-directory": { gates: [{ path: "/", role: "session" }] },
  "kon-dms": {
    gates: [{ path: "/", pattern: "^/(versions/[^/]+/files|files/[^/]+/download)/?$" }],
    ownBodyLimit: ["/"],
  },
  "kon-esports": { gates: [{ path: "/pro-matches", methods: WRITE, role: "staff" }] },
  "kon-games": {
    gates: [
      {
        path: "/",
        methods: ["PATCH"],
        pattern: "^/[^/]+/blocks/[^/]+/editorial/?$",
        role: "staff",
        agentScope: "content:edit",
      },
      {
        path: "/",
        methods: ["PUT"],
        pattern: "^/[^/]+/blocks/order/?$",
        role: "staff",
        agentScope: "content:edit",
      },
      { path: "/", methods: WRITE, role: "staff" },
    ],
  },
  "kon-koe": { ownBodyLimit: ["/media"] },
  "kon-streamers": { gates: [{ path: "/", methods: WRITE, role: "staff" }] },
  "kon-vlkr": { ownBodyLimit: ["/"] },
};

/** kon.json `events` (what the emitter shares), by emitting kon id. */
export const LEGACY_KON_EVENTS: Readonly<
  Record<string, { public?: string[]; subscribers?: Record<string, string[]> }>
> = {
  "kon-blog": { public: ["blog:post:published"] },
  "kon-crm": {
    subscribers: {
      "kon-ecommerce": ["crm:quote.accepted"],
      "kon-newsletter": ["crm:address.suppressed", "crm:address.unsuppressed"],
    },
  },
  "kon-ecommerce": { subscribers: { "kon-crm": ["shop:order.paid"] } },
  "kon-newsletter": {
    subscribers: {
      "kon-crm": [
        "newsletter:member.subscribed",
        "newsletter:address.suppressed",
        "newsletter:address.unsuppressed",
      ],
    },
  },
  "kon-payments": {
    subscribers: {
      "kon-crm": ["payment:payment.succeeded", "payment:payment.refunded"],
      "kon-ecommerce": ["payment:payment.succeeded", "payment:payment.refunded"],
      "kon-members": [
        "payment:subscription.*",
        "payment:payment.failed",
        "payment:payment.refunded",
      ],
    },
  },
};

/** `rateLimits` of the kon's definition, by kon id. */
export const LEGACY_KON_RATE_LIMITS: Readonly<Record<string, readonly KonRateLimit[]>> = {
  // kon-members 2.0.0 has no sign-in of its own (the reader is a core account, signed in by the
  // core's magic link, which keeps its own limit): see LEGACY_RATE_LIMITS_UNTIL.
  "kon-members": [
    {
      path: "/signin",
      limit: 5,
      window: 3600,
      message: "Too many sign-in links requested. Try again later.",
      failClosed: true,
    },
  ],
};

/**
 * The kon version from which a kon's legacy limits no longer apply, because the route they
 * guarded is gone. Without it, a new core put a limit on a path that answers 404 and said on
 * every start that it was applying the kon's former rules.
 */
export const LEGACY_RATE_LIMITS_UNTIL: Readonly<Record<string, string>> = {
  "kon-members": "2.0.0",
};

/** `a < b` for plain `x.y.z` versions; a pre-release counts as its release. */
function olderThan(a: string, b: string): boolean {
  const parts = (v: string) =>
    v
      .split("-")[0]!
      .split(".")
      .map((n) => Number.parseInt(n, 10) || 0);
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) < (y[i] ?? 0);
  }
  return false;
}

/**
 * The legacy limits that still apply to this kon at this version. A version the core cannot read
 * keeps them: being without a brake on a route that sends email is worse than a spare one.
 */
export function legacyRateLimitsFor(
  konId: string,
  version?: string | null
): readonly KonRateLimit[] {
  const rules = LEGACY_KON_RATE_LIMITS[konId] ?? [];
  const until = LEGACY_RATE_LIMITS_UNTIL[konId];
  if (!rules.length || !until || !version || !/^\d+\.\d+/.test(version)) return rules;
  return olderThan(version, until) ? rules : [];
}

const warned = new Set<string>();

/** Says once per kon and kind that the core applied its former rules for it. */
export function warnLegacyKonDeclaration(konId: string, kind: string): void {
  const key = `${konId}:${kind}`;
  if (warned.has(key)) return;
  warned.add(key);
  console.warn(
    `  ⚠️  ${konId} declares no ${kind}: the core applies the rules it held for it before ` +
      `2026-12-07 (lib/kon-legacy-declarations.ts). Update the kon.`
  );
}

/**
 * The limits a kon gets: its own, plus each former core limit on a route it does not limit itself.
 */
export function konRateLimitsWithLegacy(
  konId: string,
  own: readonly KonRateLimit[] | undefined,
  version?: string | null
): KonRateLimit[] {
  const rules = [...(own ?? [])];
  for (const legacy of legacyRateLimitsFor(konId, version)) {
    if (rules.some((r) => r.path === legacy.path)) continue;
    warnLegacyKonDeclaration(konId, `rate limit on ${legacy.path}`);
    rules.push(legacy);
  }
  return rules;
}
