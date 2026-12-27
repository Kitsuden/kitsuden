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
 * file). It is empty until the registry's owner creates the key pair and pastes the public half
 * here; while it is empty, `official` takes the key the installation gives
 * (`KITSUDEN_KON_REGISTRY_KEY`, `--registry-key`) and says so when there is none. A key written
 * here is the root of trust of every installation that asks for `official`: changing it is a
 * reviewed release, never a runtime setting.
 */

export const OFFICIAL_REGISTRY_NAME = "official";

export const OFFICIAL_REGISTRY_URL =
  "https://raw.githubusercontent.com/Kitsuden/kitsuden-kons/registry/index.json";

/** The official registry's public key; empty until its owner publishes one (see the header). */
export const OFFICIAL_REGISTRY_KEY: string = "";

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
