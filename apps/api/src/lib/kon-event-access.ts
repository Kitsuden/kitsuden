/**
 * Who may emit and who may hear a kon event (docs/kons/events.md)
 * ============================================================================
 *
 * The event bus (lib/events.ts) is one in-process emitter. Before this module
 * any kon could `ctx.events.on("koe:message.received")` and get another kon's
 * payloads (a visitor's message text, an order's buyer email), and any kon
 * could emit under another kon's name or the core's (`entry:created`). Each
 * kon now gets `ctx.events` bound to its id (lib/kon-setup.ts):
 *
 *   EMIT   only under its own namespaces: its short id (`kon-crm` → `crm:`)
 *          plus the names it claims in kon.json (`events.namespaces`, for
 *          events named before the rule, `shop:` of kon-ecommerce). Anything
 *          else is dropped and logged; the request is not failed.
 *
 *   LISTEN freely to its own namespaces and to the core's events
 *          (`CORE_EVENT_NAMESPACES`). Another kon's event is delivered only
 *          when the emitting kon allows it: `events.public` (any kon) or
 *          `events.subscribers["<listener id>"]`, declared in `defineKon` or
 *          kon.json. Otherwise the handler is not called and the refusal is
 *          logged once per pair.
 *
 * The check runs at DELIVERY, not only at subscription: the emitting kon may
 * load after the listener, and its declaration is what decides.
 *
 * It is not a sandbox. A kon is code running in the API process and can
 * import the bus itself; this binding stops one kon reading or forging
 * another's events through the API the core hands it, and makes the refusal
 * visible. Installing a kon is still a decision to trust it.
 *
 * Pure apart from the module-level registry: no database, no logger import
 * (the loader's kon messages go to the console too), so tests load it alone.
 */

import {
  isKonEventName,
  konEventNamespace,
  matchesKonEventPattern,
  type KonEvents,
  type KonEventsDeclaration,
} from "@kitsuden/shared";

/**
 * Namespaces the core emits in. Any kon may listen to them; no kon may emit
 * in them unless `CORE_KON_EVENT_NAMESPACES` gives it one (`kon-datasets`,
 * the core's own datasets module, emits `entry:` and `dataset:`).
 */
export const CORE_EVENT_NAMESPACES: readonly string[] = [
  "auth",
  "connections",
  "dataset",
  "entry",
  // The page builder (`kon-blocks`, a core module): page:updated / page:deleted, heard by
  // visual editors and the site cache.
  "page",
  "post",
  // Content releases (lib/releases.ts): release:published / release:reverted.
  "release",
];

/** Reserved for the core as well, though nothing is emitted there yet. */
const RESERVED_NAMESPACES = new Set([
  ...CORE_EVENT_NAMESPACES,
  "core",
  "kitsuden",
  "kon",
  "system",
]);

/**
 * The core's own kons whose events were named before the rule "namespace = short id": they emit
 * the core's namespaces above.
 */
const CORE_KON_EVENT_NAMESPACES: Readonly<Record<string, readonly string[]>> = {
  "kon-blocks": ["page"],
  "kon-datasets": ["dataset", "entry"],
};

/**
 * Names a kon claims in kon.json (`events.namespaces`), for events named before the rule
 * "namespace = short id" (`kon-ecommerce` emits `shop:`). Renaming an event breaks every rule
 * on it, so the kon keeps the name and the namespace is its own: a `kon-shop` does not get
 * `shop:`. Set by the loader from every installed kon (`setKonEventNamespaceClaims`).
 *
 * The core names no kon here. Until 2026-12-21 it held this list itself (kon-ecommerce,
 * kon-payments), and until 2026-12-07 the kons' subscriptions too; the kons declare both now.
 */
const claimedNamespaces = new Map<string, readonly string[]>();

const NAMESPACE = /^[a-z][a-z0-9-]{0,39}$/;

/** Every namespace a kon holds beyond its short id: the core's kons and what was claimed. */
export function konEventNamespaceAliases(): ReadonlyMap<string, readonly string[]> {
  return new Map([...Object.entries(CORE_KON_EVENT_NAMESPACES), ...claimedNamespaces]);
}

/**
 * Takes the claims of every installed kon at once (`events.namespaces` of each kon.json) and says
 * what it refused. A claim is refused, for every claimant, when two kons claim the same name, when
 * it is the core's or reserved, or when it is another installed kon's short id: nobody gets a
 * namespace that is in dispute, so no kon can take another's events by claiming its name.
 */
export function setKonEventNamespaceClaims(
  claims: ReadonlyMap<string, unknown>,
  installedIds: readonly string[] = [...claims.keys()]
): string[] {
  claimedNamespaces.clear();
  const problems: string[] = [];
  const shortIds = new Map(installedIds.map((id) => [shortId(id), id]));
  const byName = new Map<string, string[]>();
  for (const [konId, raw] of claims) {
    if (raw === undefined) continue;
    if (!Array.isArray(raw)) {
      problems.push(`${konId}: events.namespaces must be a list of names; ignored`);
      continue;
    }
    for (const name of raw) {
      if (typeof name !== "string" || !NAMESPACE.test(name)) {
        problems.push(`${konId}: events.namespaces "${String(name)}" is not a namespace; ignored`);
        continue;
      }
      if (RESERVED_NAMESPACES.has(name) || name.startsWith("kitsuden")) {
        problems.push(`${konId}: events.namespaces "${name}" is the core's; ignored`);
        continue;
      }
      // `kon-<id>:` is a kon's full id as a namespace (its queues use it too): never another's.
      if (name.startsWith("kon-")) {
        problems.push(`${konId}: events.namespaces "${name}" is a kon id; ignored`);
        continue;
      }
      const owner = shortIds.get(name);
      if (owner && owner !== konId) {
        problems.push(`${konId}: events.namespaces "${name}" is ${owner}'s id; ignored`);
        continue;
      }
      if (Object.values(CORE_KON_EVENT_NAMESPACES).some((list) => list.includes(name))) {
        problems.push(`${konId}: events.namespaces "${name}" belongs to a core kon; ignored`);
        continue;
      }
      const list = byName.get(name) ?? [];
      if (!list.includes(konId)) list.push(konId);
      byName.set(name, list);
    }
  }
  for (const [name, kons] of byName) {
    if (kons.length > 1) {
      problems.push(
        `events.namespaces "${name}" is claimed by ${kons.join(", ")}: none of them gets it`
      );
      continue;
    }
    const konId = kons[0]!;
    claimedNamespaces.set(konId, [...(claimedNamespaces.get(konId) ?? []), name]);
  }
  return problems;
}

// Until 2026-12-07 two lists here named published kons: `DEFAULT_PUBLIC_EVENTS`
// (`blog:post:published`) and `LEGACY_EVENT_GRANTS` (what kon-crm, kon-ecommerce, kon-members and
// kon-newsletter heard). Their emitters now declare them in kon.json (`events.public`,
// `events.subscribers`), so the core holds no kon's subscriptions.

// ─────────────────────────────────────────────────────────────────────────────
// Who owns a namespace, and what its owner shares
// ─────────────────────────────────────────────────────────────────────────────

const sharing = new Map<string, Pick<KonEventsDeclaration, "public" | "subscribers">>();

function shortId(konId: string): string {
  return konId.replace(/^kon-/, "");
}

function aliasOwner(namespace: string): string | null {
  for (const [konId, list] of konEventNamespaceAliases()) {
    if (list.includes(namespace)) return konId;
  }
  return null;
}

/** The namespaces a kon emits in. */
export function konEventNamespaces(konId: string): string[] {
  const own = [...(konEventNamespaceAliases().get(konId) ?? [])];
  const short = shortId(konId);
  const ownerOfShort = aliasOwner(short);
  if (!RESERVED_NAMESPACES.has(short) && (ownerOfShort === null || ownerOfShort === konId)) {
    if (!own.includes(short)) own.push(short);
  }
  return own;
}

/** The kon that owns a namespace: the alias table, else `kon-<namespace>`. */
function namespaceOwner(namespace: string): string {
  return aliasOwner(namespace) ?? `kon-${namespace}`;
}

/** What a kon shares, from its declaration. Called by the loader with every kon it announces. */
export function setKonEventSharing(
  konId: string,
  declaration: KonEventsDeclaration | undefined
): string[] {
  const problems: string[] = [];
  if (!declaration || (!declaration.public && !declaration.subscribers)) {
    sharing.delete(konId);
    return problems;
  }
  const own = konEventNamespaces(konId);
  const outside = (pattern: string) => !own.includes(konEventNamespace(pattern) ?? "");
  for (const pattern of declaration.public ?? []) {
    if (outside(pattern)) {
      problems.push(`events.public: "${pattern}" is not in this kon's namespace; ignored`);
    }
  }
  for (const [listener, list] of Object.entries(declaration.subscribers ?? {})) {
    for (const pattern of list) {
      if (outside(pattern)) {
        problems.push(
          `events.subscribers["${listener}"]: "${pattern}" is not in this kon's namespace; ignored`
        );
      }
    }
  }
  sharing.set(konId, { public: declaration.public, subscribers: declaration.subscribers });
  return problems;
}

/** Forgets what a kon shared (it was turned off, or is being announced again). */
export function forgetKonEventSharing(konId: string): void {
  sharing.delete(konId);
}

/** What `owner` shares: what it declared, and nothing when it declared nothing. */
function sharedBy(owner: string): Pick<KonEventsDeclaration, "public" | "subscribers"> | undefined {
  // A kon may also have been loaded by its short id.
  return sharing.get(owner) ?? sharing.get(shortId(owner));
}

// ─────────────────────────────────────────────────────────────────────────────
// The two questions
// ─────────────────────────────────────────────────────────────────────────────

/** Whether `konId` may emit `name`. */
export function mayEmitKonEvent(konId: string, name: unknown): boolean {
  if (!isKonEventName(name)) return false;
  return konEventNamespaces(konId).includes(konEventNamespace(name) ?? "");
}

/** Whether `konId` may hear `name`. */
export function mayListenToKonEvent(konId: string, name: unknown): boolean {
  if (typeof name !== "string" || name === "") return false;
  const namespace = konEventNamespace(name);
  // A name with no namespace (`entry.created`) is the core's old dotted form.
  if (namespace === null) return true;
  if (CORE_EVENT_NAMESPACES.includes(namespace)) return true;
  if (konEventNamespaces(konId).includes(namespace)) return true;
  const matches = (list: readonly string[] | undefined) =>
    (list ?? []).some((pattern) => matchesKonEventPattern(pattern, name));
  const owner = namespaceOwner(namespace);
  const shared = sharedBy(owner);
  if (!shared) return false;
  // Patterns the owner wrote for someone else's namespace never count.
  const own = (list: readonly string[] | undefined) =>
    (list ?? []).filter((pattern) => konEventNamespace(pattern) === namespace);
  if (matches(own(shared.public))) return true;
  const subscribers = shared.subscribers ?? {};
  return matches(own(subscribers[konId])) || matches(own(subscribers[shortId(konId)]));
}

// ─────────────────────────────────────────────────────────────────────────────
// The binding
// ─────────────────────────────────────────────────────────────────────────────

const reported = new Set<string>();

function reportOnce(key: string, message: string, report: (message: string) => void): void {
  if (reported.has(key)) return;
  reported.add(key);
  report(message);
}

const consoleReport = (message: string) => console.warn(`  ⚠️  ${message}`);

/**
 * `ctx.events` for one kon: emits only in its namespaces, and delivers
 * another kon's event only when that kon allows it.
 */
export function bindKonEvents(
  konId: string,
  base: KonEvents,
  report: (message: string) => void = consoleReport
): KonEvents {
  return {
    emit: (event: string, data: unknown) => {
      if (!mayEmitKonEvent(konId, event)) {
        reportOnce(
          `emit:${konId}:${String(event)}`,
          `${konId} emitted "${String(event)}" outside its namespaces ` +
            `(${konEventNamespaces(konId).join(", ") || "none"}); the event was dropped`,
          report
        );
        return;
      }
      base.emit(event, data);
    },
    on: (event: string, handler: (data: unknown) => void) => {
      if (typeof event !== "string" || typeof handler !== "function") return;
      const refusal = () =>
        `${konId} listens to "${event}", which its emitter does not share with it; ` +
        `the emitting kon must list it in events.public or events.subscribers["${konId}"]`;
      if (!mayListenToKonEvent(konId, event)) {
        reportOnce(`on:${konId}:${event}`, `${refusal()} (it will not be delivered)`, report);
      }
      base.on(event, (data: unknown) => {
        // At delivery: the emitter's declaration may have arrived after the subscription.
        if (!mayListenToKonEvent(konId, event)) {
          reportOnce(`on:${konId}:${event}`, `${refusal()} (not delivered)`, report);
          return;
        }
        handler(data);
      });
    },
  };
}

/** For tests: forget every declaration and every logged refusal. */
export function resetKonEventAccessForTests(): void {
  sharing.clear();
  claimedNamespaces.clear();
  reported.clear();
}
