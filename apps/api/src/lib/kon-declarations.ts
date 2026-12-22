/**
 * What the installed kons declare about names they share with others
 * ============================================================================
 *
 * Some names are not a kon's by its id: events it named before the rule "namespace = short id"
 * (`shop:` of kon-ecommerce), queues it used before that rule (`koe-*`), a contract it serves
 * (`games` of kon-games). Until 2026-12-21 the core held them in lists by kon id; now each kon
 * declares its own in kon.json, and the core only reads them:
 *
 *   "events":    { "namespaces": ["shop"] }                    lib/kon-event-access.ts
 *   "queues":    { "formerNames": ["koe-*"],
 *                  "coreQueues": ["kitsuden-embeddings"] }      lib/queue-kon-access.ts
 *   "contracts": { "games": 2 }                                routes/version.ts
 *
 * They are read from EVERY installed kon at once, enabled or not, before any kon loads: a name two
 * kons claim goes to neither, and a kon switched on later finds its names already settled.
 */
import { setKonContracts } from "../routes/version";

import type { InstalledKon } from "./installed-kons";
import { setKonEventNamespaceClaims } from "./kon-event-access";
import { setKonQueueClaims } from "./queue-kon-access";

type Manifest = Record<string, unknown>;

function section(manifest: Manifest | null | undefined, key: string): unknown {
  return manifest ? manifest[key] : undefined;
}

/** Takes the declarations of every installed kon and logs what it refused; returns the refusals. */
export function registerKonDeclarations(
  kons: ReadonlyArray<Pick<InstalledKon, "id"> & { manifest?: unknown }>
): string[] {
  const claims = (pick: (manifest: Manifest | null | undefined) => unknown) =>
    new Map(kons.map((k) => [k.id, pick(k.manifest as Manifest | null)] as const));
  const events = (m: Manifest | null | undefined) => {
    const declared = section(m, "events");
    return declared && typeof declared === "object"
      ? (declared as Record<string, unknown>).namespaces
      : undefined;
  };
  const problems = [
    ...setKonEventNamespaceClaims(
      claims(events),
      kons.map((k) => k.id)
    ),
    ...setKonQueueClaims(claims((m) => section(m, "queues"))),
    ...setKonContracts(claims((m) => section(m, "contracts"))),
  ];
  for (const problem of problems) console.warn(`  ⚠️  ${problem}`);
  return problems;
}
