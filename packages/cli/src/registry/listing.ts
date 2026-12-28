/**
 * What a catalog shows of a kon before anyone downloads it
 * ============================================================================
 *
 * The signed index carries a normalized manifest per version (what an install verifies and a
 * person consents to). A catalog needs more to be useful: a readable name, a category, how
 * mature it is, words to find it by, and what decides whether it can be installed HERE (its npm
 * packages, the names it claims at startup). `publish` writes that beside the manifest, as
 * `listing`, out of the kon's own kon.json and package.json.
 *
 * It is signed with the index like everything else, but it DECIDES nothing: the install plan
 * reads the verified package itself. A client that does not know the field ignores it, and a
 * version published before it existed simply has none.
 */

export interface KonListing {
  name: string;
  category: string | null;
  maturity: string | null;
  icon: string | null;
  keywords: string[];
  /** Third-party npm packages the kon needs, `{name: range}` (`@kitsuden/*` are the host's). */
  npm: Record<string, string>;
  /** kon.json sections settled across all kons at startup: the kon is mounted at a restart. */
  sharedNames: string[];
}

type Json = Record<string, unknown>;

/**
 * kon.json sections that share names with other kons (event namespaces, former queue names,
 * contracts, former ids). They are settled across every installed kon when the API starts, so a
 * kon with any of them is mounted at the next restart instead of at once.
 */
const SHARED_NAME_SECTIONS: { key: string; inner?: string[] }[] = [
  { key: "events", inner: ["namespaces"] },
  { key: "queues", inner: ["formerNames", "coreQueues"] },
  { key: "contracts" },
  { key: "formerIds" },
];

const isEmpty = (v: unknown): boolean =>
  v === undefined ||
  v === null ||
  (Array.isArray(v) ? v.length === 0 : typeof v === "object" && Object.keys(v).length === 0);

export function sharedNames(manifest: Json | null): string[] {
  const claimed: string[] = [];
  for (const { key, inner } of SHARED_NAME_SECTIONS) {
    const section = manifest?.[key];
    if (isEmpty(section)) continue;
    if (!inner) claimed.push(key);
    else for (const k of inner) if (!isEmpty((section as Json)[k])) claimed.push(`${key}.${k}`);
  }
  return claimed;
}

/** The third-party packages of a package.json, `{name: range}`. */
export function thirdPartyNpm(pkg: Json | null): Record<string, string> {
  const deps = {
    ...((pkg?.dependencies as Record<string, string> | undefined) ?? {}),
    ...((pkg?.optionalDependencies as Record<string, string> | undefined) ?? {}),
  };
  return Object.fromEntries(
    Object.entries(deps)
      .filter(([name]) => !name.startsWith("@kitsuden/"))
      .sort(([a], [b]) => a.localeCompare(b))
  );
}

const text = (v: unknown, max: number): string | null =>
  typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null;

export function listingOf(id: string, manifest: Json | null, pkg: Json | null): KonListing {
  const words = Array.isArray(manifest?.keywords) ? manifest.keywords : [];
  return {
    name: text(manifest?.name, 100) ?? id,
    category: text(manifest?.category, 50),
    maturity: text(manifest?.maturity, 30),
    icon: text(manifest?.icon, 50),
    keywords: words.flatMap((w) => text(w, 50) ?? []).slice(0, 30),
    npm: thirdPartyNpm(pkg),
    sharedNames: sharedNames(manifest),
  };
}
