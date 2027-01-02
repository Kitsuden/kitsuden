/**
 * What both loaders (startup, lib/module-loader.ts; switched on while running, lib/deferred-kons.ts)
 * use in place of a remote kon's `index.ts`: the definition built from its kon.json, with the real
 * transport and the secret from the environment. Nothing of the package is imported.
 */
import { webhookMayReachInternal } from "./actions/handlers/webhook-out-handler";
import { isRemoteKonManifest } from "./installed-kons";
import { remoteKonDefinition, remoteKonFetch, remoteKonSecretVariable } from "./remote-kon";
import { pinnedFetch } from "./safe-fetch";

const MIN_SECRET_LENGTH = 32;

/** The stand-in for the kon's module, or `null` when the kon is not a remote one. */
export function remoteKonModule(
  konId: string,
  manifest: unknown,
  env: Record<string, string | undefined> = process.env
): { kon: ReturnType<typeof remoteKonDefinition> } | null {
  if (!isRemoteKonManifest(manifest)) return null;
  const variable = remoteKonSecretVariable(konId);
  const secret = env[variable];
  if (!secret || secret.length < MIN_SECRET_LENGTH) {
    throw new Error(
      `${konId} is a remote kon: set ${variable} (${MIN_SECRET_LENGTH} characters or more)`
    );
  }
  return {
    kon: remoteKonDefinition(manifest as never, {
      secret,
      fetch: remoteKonFetch(pinnedFetch as never, webhookMayReachInternal),
    }),
  };
}
