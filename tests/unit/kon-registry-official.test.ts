/**
 * The official kon registry, by name (packages/cli/src/registry/official.ts)
 * ============================================================================
 *
 * `KITSUDEN_KON_REGISTRY=official` gives the API the official registry's URL. It is a shortcut,
 * not a switch: with nothing set the catalog stays off, an explicit URL wins, and a registry is
 * never accepted without a key.
 *
 * kitsuden-test: needs-no-kons
 */
import { describe, expect, it } from "vitest";

import { RegistryConfigError, serverRegistry } from "../../apps/api/src/lib/kon-registry/config";
import {
  OFFICIAL_REGISTRY_KEY,
  OFFICIAL_REGISTRY_URL,
  officialRegistry,
} from "../../packages/cli/src/registry/official";
import { generateKeys, keyIdOf, readPublicKey } from "../../packages/cli/src/registry/signature";

const key = generateKeys().publicKey;

describe("the registry named official", () => {
  it("is off when nothing is set", () => {
    expect(serverRegistry({})).toBeNull();
  });

  it("gives the official URL and name", () => {
    const r = serverRegistry({ KITSUDEN_KON_REGISTRY: "official" });
    expect(r?.url).toBe(OFFICIAL_REGISTRY_URL);
    expect(r?.name).toBe("official");
  });

  it("needs no key of the installation: the official one is built in", () => {
    const r = serverRegistry({ KITSUDEN_KON_REGISTRY: "official" });
    expect(r?.url).toBe(OFFICIAL_REGISTRY_URL);
    expect(r?.keyId).toBe("EAB2AEC68F688986");
  });

  it("the built-in key is the registry's minisign public key, EAB2AEC68F688986", () => {
    expect(keyIdOf(readPublicKey(OFFICIAL_REGISTRY_KEY).keyId)).toBe("EAB2AEC68F688986");
  });

  it("the installation's key never replaces the built-in one", () => {
    const r = serverRegistry({ KITSUDEN_KON_REGISTRY: "official", KITSUDEN_KON_REGISTRY_KEY: key });
    expect(r?.keyId).toBe("EAB2AEC68F688986");
  });

  it("a URL of its own still needs a key, and says which one is missing", () => {
    expect(() =>
      serverRegistry({ KITSUDEN_KON_REGISTRY_URL: "https://kons.example.org/index.json" })
    ).toThrow(/KITSUDEN_KON_REGISTRY_KEY is not/);
  });

  it("an explicit URL wins over the name", () => {
    const r = serverRegistry({
      KITSUDEN_KON_REGISTRY: "official",
      KITSUDEN_KON_REGISTRY_URL: "https://kons.example.org/index.json",
      KITSUDEN_KON_REGISTRY_KEY: key,
    });
    expect(r?.url).toBe("https://kons.example.org/index.json");
    expect(r?.name).toBe("default");
  });

  it("knows no other registry by name", () => {
    expect(() => serverRegistry({ KITSUDEN_KON_REGISTRY: "acme" })).toThrow(RegistryConfigError);
  });

  it("a built-in key is never replaced by the installation's", () => {
    const given = officialRegistry("given-key");
    expect(given.key).toBe(OFFICIAL_REGISTRY_KEY);
  });

  it("the official URL is https, on the kons repository's registry branch", () => {
    expect(OFFICIAL_REGISTRY_URL).toMatch(
      /^https:\/\/raw\.githubusercontent\.com\/Kitsuden\/kitsuden-kons\/registry\/index\.json$/
    );
  });
});
