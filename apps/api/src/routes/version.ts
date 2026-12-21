/**
 * GET /api/version — which Kitsuden is running and which contracts it speaks
 * ============================================================================
 *
 * Public and sessionless, on purpose: it is queried by clients that have not yet
 * authenticated (the Inti adapter requests it lazily before its
 * first write) and it reveals nothing that cannot be deduced from the API itself.
 * No deployment details (commit, environment, host): only product, semver
 * version and the MAJOR version of each public contract.
 *
 *   { "product": "kitsuden", "version": "0.9.5-beta",
 *     "contracts": { "page-builder": 1, "games": 2, "games-editorial": 2, ... }, "sdk": { ... } }
 *
 * Up to 0.8 the first and third keys were `producto` and `contratos`; readers (the CLI, the Inti
 * adapter) accept both for one version.
 *
 * Only the contracts whose kon is mounted are announced (see CONTRACT_KON).
 * The core's numbers come from `CONTRACTS` (packages/shared/src/contracts.ts), which is
 * where it is documented when they are bumped. A kon announces its own in kon.json
 * (`"contracts": { "games": 2 }`, kon-games), and only while it is mounted. Full policy
 * and compatibility matrix: docs/install/versions.md.
 *
 * Mounting (index.ts, next to /api/health, before any route with auth):
 *
 *   import { versionRoutes } from "./routes/version";
 *   app.route("/api/version", versionRoutes);
 */

import {
  CONTRACTS,
  SDKS,
  KITSUDEN_VERSION,
  type ContractName,
  type VersionResponse,
} from "@kitsuden/shared";
import { Hono } from "hono";

/**
 * The kon that SERVES each contract. Those not listed here belong to the core
 * (always mounted).
 *
 * Before, all were always announced: with kon-games off, `/api/version`
 * said `games: 1` and `/api/games` answered 404, so a client
 * (the Inti adapter) thought it could write and failed later, further along and
 * with an error that did not mention the kon. A contract without its kon is not announced.
 */
export const CONTRACT_KON: Partial<Record<ContractName, string>> = {
  "page-builder": "kon-blocks",
  "page-builder-publish": "kon-blocks",
  "page-builder-patch": "kon-blocks",
};

const CONTRACT_NAME = /^[a-z][a-z0-9-]{0,47}$/;

/** What each installed kon announces in kon.json `contracts`, as accepted by `setKonContracts`. */
const konContracts = new Map<string, Record<string, number>>();

/**
 * Takes the `contracts` of every installed kon at once and says what it refused: a name the core
 * announces, a name two kons announce (neither is announced: a client cannot tell which one
 * answers), a malformed name or a number that is not a positive integer.
 */
export function setKonContracts(claims: ReadonlyMap<string, unknown>): string[] {
  konContracts.clear();
  const problems: string[] = [];
  const byName = new Map<string, Array<{ konId: string; version: number }>>();
  for (const [konId, raw] of claims) {
    if (raw === undefined) continue;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      problems.push(`${konId}: contracts must map names to numbers; ignored`);
      continue;
    }
    for (const [name, version] of Object.entries(raw as Record<string, unknown>)) {
      if (!CONTRACT_NAME.test(name) || !Number.isInteger(version) || (version as number) < 1) {
        problems.push(`${konId}: contract "${name}" needs a name and a positive integer; ignored`);
      } else if (name in CONTRACTS) {
        problems.push(`${konId}: contract "${name}" is the core's; ignored`);
      } else {
        byName.set(name, [...(byName.get(name) ?? []), { konId, version: version as number }]);
      }
    }
  }
  for (const [name, list] of byName) {
    if (list.length > 1) {
      problems.push(
        `contract "${name}" is announced by ${list.map((c) => c.konId).join(", ")}: none of them is`
      );
      continue;
    }
    const { konId, version } = list[0]!;
    konContracts.set(konId, { ...(konContracts.get(konId) ?? {}), [name]: version });
  }
  return problems;
}

type Availability = (konId: string) => boolean | Promise<boolean>;

/**
 * Who says whether a kon is mounted. Set by `index.ts` after loading the kons
 * (`availableKon` from lib/deferred-kons). If unset —a version router
 * mounted on its own, as in the contract tests— all of them are announced.
 */
let availability: Availability = () => true;

export function setKonAvailability(fn: Availability): void {
  availability = fn;
}

/** Whether a kon answers now, as `index.ts` set it (routes/team-kons.ts asks too). */
export function konAvailable(konId: string): boolean | Promise<boolean> {
  return availability(konId);
}

/** The body, separated so it can be tested without mounting the app */
export async function versionResponse(
  isAvailable: Availability = availability
): Promise<VersionResponse> {
  const contracts: Record<string, number> = {};
  for (const [name, version] of Object.entries(CONTRACTS) as [ContractName, number][]) {
    const kon = CONTRACT_KON[name];
    if (kon && !(await isAvailable(kon))) continue;
    contracts[name] = version;
  }
  for (const [konId, declared] of konContracts) {
    if (!(await isAvailable(konId))) continue;
    Object.assign(contracts, declared);
  }
  return {
    product: "kitsuden",
    version: KITSUDEN_VERSION,
    contracts,
    sdk: { ...SDKS },
  };
}

export const versionRoutes = new Hono();

versionRoutes.get("/", async (c) => {
  // Changes on deployment or when a kon is activated/deactivated: short cache time
  c.header("Cache-Control", "public, max-age=60");
  return c.json(await versionResponse());
});
