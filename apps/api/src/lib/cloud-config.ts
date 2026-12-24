/**
 * Several replicas behind a load balancer: what the configuration must give them
 * ============================================================================
 *
 * One API process keeps some state in its own memory when nothing shared is configured. That is
 * right for one replica and wrong for several:
 *
 *   · without Valkey (`VALKEY_URL` / `REDIS_URL`), the rate limit counts per process (a client
 *     gets N times its quota), the cache and the DPoP replay store are per process (a proof used
 *     on one replica is accepted on another);
 *   · with `DEFAULT_STORAGE_PROVIDER=local`, a file uploaded through one replica is on that
 *     replica's disk only.
 *
 * `KITSUDEN_CLOUD=true` says "this runs as several replicas": startup refuses those two states.
 * Without it, production only warns, because one replica on one machine is a valid install.
 *
 * Pure: reads the environment it is given, so it is tested without booting anything. Called by
 * `lib/config.ts` at startup.
 */

type Env = Record<string, string | undefined>;

/** The storage providers the core knows. Anything else used to fall back to local disk silently. */
export const STORAGE_PROVIDERS = ["local", "s3", "minio"] as const;
export type StorageProvider = (typeof STORAGE_PROVIDERS)[number];

/** `DEFAULT_STORAGE_PROVIDER` as every module reads it: trimmed, lower-case, `local` when unset. */
export function storageProviderName(env: Env = process.env): string {
  return (env.DEFAULT_STORAGE_PROVIDER || "local").trim().toLowerCase() || "local";
}

/** The provider in effect: an unknown name means local disk (and a warning or a refusal below). */
export function storageProvider(env: Env = process.env): StorageProvider {
  const name = storageProviderName(env);
  return (STORAGE_PROVIDERS as readonly string[]).includes(name)
    ? (name as StorageProvider)
    : "local";
}

/** Files go to an S3-compatible bucket (S3, MinIO, R2 through `s3`). */
export function usesS3Storage(env: Env = process.env): boolean {
  const provider = storageProvider(env);
  return provider === "s3" || provider === "minio";
}

/** `KITSUDEN_CLOUD=true`: the API runs as several replicas. */
export function cloudMode(env: Env = process.env): boolean {
  return env.KITSUDEN_CLOUD === "true";
}

function valkeySet(env: Env): boolean {
  return Boolean(env.VALKEY_URL?.trim() || env.REDIS_URL?.trim());
}

export interface CloudConfigCheck {
  /** Startup refuses: only in cloud mode. */
  errors: string[];
  /** Printed at startup. */
  warnings: string[];
}

export function cloudConfigProblems(env: Env = process.env): CloudConfigCheck {
  const errors: string[] = [];
  const warnings: string[] = [];
  const cloud = cloudMode(env);
  const production = env.NODE_ENV === "production";
  const name = storageProviderName(env);

  if (!(STORAGE_PROVIDERS as readonly string[]).includes(name)) {
    const message =
      `DEFAULT_STORAGE_PROVIDER="${name}" is not a provider (${STORAGE_PROVIDERS.join(", ")}): ` +
      "files go to local disk. For Cloudflare R2 use s3 with S3_ENDPOINT and S3_PUBLIC_URL_STYLE=domain.";
    (cloud ? errors : warnings).push(message);
  }

  if (!valkeySet(env)) {
    if (cloud) {
      errors.push(
        "KITSUDEN_CLOUD=true without VALKEY_URL: the rate limit, the cache and the DPoP replay store would count per replica."
      );
    } else if (production) {
      warnings.push(
        "No VALKEY_URL: the rate limit, the cache and the DPoP replay store live in this process. Right for one replica; with several, set VALKEY_URL and KITSUDEN_CLOUD=true."
      );
    }
  }

  if (storageProvider(env) === "local") {
    if (cloud) {
      errors.push(
        "KITSUDEN_CLOUD=true with local storage: a file uploaded through one replica would only be on its disk. Set DEFAULT_STORAGE_PROVIDER=s3 (or minio)."
      );
    } else if (production) {
      warnings.push(
        "Files are stored on this machine's disk (DEFAULT_STORAGE_PROVIDER=local). Right for one replica; with several, use s3 or minio."
      );
    }
  }

  return { errors, warnings };
}
