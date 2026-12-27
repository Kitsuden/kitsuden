/**
 * Which registry the panel installs kons from (docs/kons/one-click-install.md#configuration)
 * ============================================================================
 *
 * The root of trust is the deployment's ENVIRONMENT, never the database: a stolen admin session
 * can review and install what the configured registry signed, but it cannot point the server at
 * another registry or another key. With no URL the catalog is off and every route says how to
 * turn it on.
 *
 *   KITSUDEN_KON_REGISTRY              `official`: the official registry's URL, by name
 *                                      (official.ts in the CLI's registry code); an explicit URL wins
 *   KITSUDEN_KON_REGISTRY_URL          https://…/index.json, or a folder (development)
 *   KITSUDEN_KON_REGISTRY_KEY          the registry's public key: the path of its .pub file, the
 *                                      file's text, or its base64 line
 *   KITSUDEN_KON_REGISTRY_NAME         the name in the install records (default `default`)
 *   KITSUDEN_KON_TRUSTED_PUBLISHERS    optional publisher key ids; anything else is refused
 *   KITSUDEN_KON_HOT_MOUNT             `false`: mount at the next (rolling) restart instead
 *
 * There is no unsigned path on the server: no switch here turns signatures off.
 */
import { existsSync, readFileSync } from "node:fs";

import {
  isOfficialRegistryName,
  keyIdOf,
  officialRegistry,
  readPublicKey,
  type ChosenRegistry,
} from "./registry-code";

export interface ServerRegistry {
  name: string;
  url: string;
  /** The registry public key, as configured. */
  key: string;
  /** Its key id (16 hex), for the records. */
  keyId: string;
  trustedPublishers: string[] | undefined;
  hotMount: boolean;
}

export class RegistryConfigError extends Error {}

/** How to switch the catalog on, in the words every "not configured" answer uses. */
export const REGISTRY_SETUP_HINT =
  "Set KITSUDEN_KON_REGISTRY=official and KITSUDEN_KON_REGISTRY_KEY (or KITSUDEN_KON_REGISTRY_URL and its key, for another registry): docs/kons/one-click-install.md#configuration";

type Env = Record<string, string | undefined>;

const NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;
const KEY_ID = /^[0-9A-F]{16}$/;

/**
 * The key as text. A value that is not a key but names a file (the `.pub` that `kitsuden kon
 * keygen` writes, or a mounted secret) is read: that is what an operator usually has at hand.
 */
function publicKeyText(value: string): string {
  if (!value || value.includes("\n") || /^RW[A-Za-z0-9+/=]+$/.test(value)) return value;
  if (!existsSync(value)) return value;
  return readFileSync(value, "utf8").trim();
}

/** The configured registry, `null` when the catalog is off; throws when it is misconfigured. */
export function serverRegistry(env: Env = process.env): ServerRegistry | null {
  const explicitUrl = (env.KITSUDEN_KON_REGISTRY_URL ?? "").trim();
  const named = (env.KITSUDEN_KON_REGISTRY ?? "").trim();
  if (named && !isOfficialRegistryName(named)) {
    throw new RegistryConfigError(
      `KITSUDEN_KON_REGISTRY=${JSON.stringify(named)}: the only registry known by name is "official". For another one set KITSUDEN_KON_REGISTRY_URL and KITSUDEN_KON_REGISTRY_KEY.`
    );
  }
  // An explicit URL wins: `official` is a shortcut, never a second registry.
  const official = named && !explicitUrl ? officialRegistry(env.KITSUDEN_KON_REGISTRY_KEY) : null;
  const url = official?.url ?? explicitUrl;
  if (!url) return null;
  const key = publicKeyText(
    (official ? (official.key ?? "") : (env.KITSUDEN_KON_REGISTRY_KEY ?? "")).trim()
  );
  if (!key) {
    throw new RegistryConfigError(
      official
        ? "KITSUDEN_KON_REGISTRY=official, but this version carries no key for the official registry yet: set KITSUDEN_KON_REGISTRY_KEY to its public key (an unsigned registry is never accepted)."
        : "KITSUDEN_KON_REGISTRY_URL is set but KITSUDEN_KON_REGISTRY_KEY is not: the registry's public key is required (an unsigned registry is never accepted)."
    );
  }
  let keyId: string;
  try {
    keyId = keyIdOf(readPublicKey(key).keyId);
  } catch (err) {
    throw new RegistryConfigError(
      `KITSUDEN_KON_REGISTRY_KEY is not a minisign public key: ${(err as Error).message}`
    );
  }
  const name =
    (env.KITSUDEN_KON_REGISTRY_NAME ?? "").trim() || (official ? official.name : "default");
  if (!NAME.test(name)) {
    throw new RegistryConfigError(
      `KITSUDEN_KON_REGISTRY_NAME must be lowercase letters, digits and dashes: ${JSON.stringify(name)}`
    );
  }
  const trusted = (env.KITSUDEN_KON_TRUSTED_PUBLISHERS ?? "")
    .split(",")
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);
  for (const id of trusted) {
    if (!KEY_ID.test(id)) {
      throw new RegistryConfigError(
        `KITSUDEN_KON_TRUSTED_PUBLISHERS: ${JSON.stringify(id)} is not a publisher key id (16 hex digits)`
      );
    }
  }
  const hot = (env.KITSUDEN_KON_HOT_MOUNT ?? "true").trim().toLowerCase();
  return {
    name,
    url,
    key,
    keyId,
    trustedPublishers: trusted.length ? trusted : undefined,
    hotMount: hot !== "false" && hot !== "0" && hot !== "no",
  };
}

/** The shape the CLI's client takes. */
export function asChosen(r: ServerRegistry): ChosenRegistry {
  return { name: r.name, url: r.url, key: r.key, trustedEditors: r.trustedPublishers };
}
