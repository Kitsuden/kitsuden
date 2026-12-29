/**
 * The official kon registry, by name
 * ============================================================================
 *
 * `Kitsuden/kitsuden-kons` publishes its kons, signed, to the `registry` branch of that
 * repository (its `.github/workflows/registry.yml`). Asking for the registry `official` gives
 * this URL, so nobody copies it by hand:
 *
 *   · the API:  KITSUDEN_KON_REGISTRY=official          (docs/kons/one-click-install.md)
 *   · the CLI:  kitsuden kon add blog --registry official
 *
 * Nothing here switches a registry ON: an installation still chooses it, in its environment or
 * its `kitsuden.registries.json`.
 *
 * THE KEY. `OFFICIAL_REGISTRY_KEY` is the registry's public key (the base64 line of its `.pub`
 * file), key id EAB2AEC68F688986. It signs the registry's index; each package carries its
 * publisher's signature too (the official publisher is 20681DA55E2C5AEF). Because a key is built
 * in, `official` needs nothing else, and a key the installation gives (`KITSUDEN_KON_REGISTRY_KEY`,
 * `--registry-key`) never replaces it. This key is the root of trust of every installation that
 * asks for `official`: changing it is a reviewed release, never a runtime setting.
 */

export const OFFICIAL_REGISTRY_NAME = "official";

export const OFFICIAL_REGISTRY_URL =
  "https://raw.githubusercontent.com/Kitsuden/kitsuden-kons/registry/index.json";

/** The official registry's public key, key id EAB2AEC68F688986 (see the header). */
export const OFFICIAL_REGISTRY_KEY: string =
  "RWSGiWiPxq6y6qO0qdVt+9u4bZZ+ZiDGvZ7kDGx1ozYHKM8ctvhPzNt7";

export interface OfficialRegistry {
  name: string;
  url: string;
  /** The built-in key, or the one the installation gave; `null` when there is neither. */
  key: string | null;
}

/** The official registry, with the key to verify it: the built-in one wins over `given`. */
export function officialRegistry(given?: string | null): OfficialRegistry {
  const key = OFFICIAL_REGISTRY_KEY.trim() || (given ?? "").trim() || null;
  return { name: OFFICIAL_REGISTRY_NAME, url: OFFICIAL_REGISTRY_URL, key };
}

export const isOfficialRegistryName = (name: string | undefined | null): boolean =>
  (name ?? "").trim().toLowerCase() === OFFICIAL_REGISTRY_NAME;
