/**
 * Several replicas: KITSUDEN_CLOUD=true refuses the settings that only work for one
 * (lib/cloud-config.ts), production warns, and the storage provider is read the same way
 * everywhere.
 */
import { describe, expect, it } from "vitest";

import {
  cloudConfigProblems,
  storageProvider,
  storageProviderName,
  usesS3Storage,
} from "../../apps/api/src/lib/cloud-config";

const shared = { VALKEY_URL: "redis://valkey:6379", DEFAULT_STORAGE_PROVIDER: "s3" };

describe("the storage provider", () => {
  it("is read trimmed and lower-case, local when unset", () => {
    expect(storageProviderName({})).toBe("local");
    expect(storageProviderName({ DEFAULT_STORAGE_PROVIDER: " S3 " })).toBe("s3");
    expect(usesS3Storage({ DEFAULT_STORAGE_PROVIDER: "S3" })).toBe(true);
    expect(usesS3Storage({ DEFAULT_STORAGE_PROVIDER: "minio" })).toBe(true);
  });

  it("an unknown name is local disk, and says so", () => {
    expect(storageProvider({ DEFAULT_STORAGE_PROVIDER: "r2" })).toBe("local");
    const { errors, warnings } = cloudConfigProblems({ DEFAULT_STORAGE_PROVIDER: "r2" });
    expect(errors).toEqual([]);
    expect(warnings.join(" ")).toMatch(/"r2" is not a provider.*S3_PUBLIC_URL_STYLE=domain/);
  });
});

describe("KITSUDEN_CLOUD=true", () => {
  it("refuses no Valkey, local storage and an unknown provider", () => {
    expect(cloudConfigProblems({ KITSUDEN_CLOUD: "true" }).errors).toHaveLength(2);
    expect(
      cloudConfigProblems({
        KITSUDEN_CLOUD: "true",
        VALKEY_URL: "redis://v",
        DEFAULT_STORAGE_PROVIDER: "r2",
      }).errors
    ).toHaveLength(2);
  });

  it("accepts Valkey (or REDIS_URL) and a bucket", () => {
    expect(cloudConfigProblems({ KITSUDEN_CLOUD: "true", ...shared })).toEqual({
      errors: [],
      warnings: [],
    });
    expect(
      cloudConfigProblems({
        KITSUDEN_CLOUD: "true",
        REDIS_URL: "redis://r",
        DEFAULT_STORAGE_PROVIDER: "minio",
      }).errors
    ).toEqual([]);
  });
});

describe("without cloud mode", () => {
  it("production on one replica boots and warns", () => {
    const { errors, warnings } = cloudConfigProblems({ NODE_ENV: "production" });
    expect(errors).toEqual([]);
    expect(warnings).toHaveLength(2);
  });

  it("development says nothing", () => {
    expect(cloudConfigProblems({ NODE_ENV: "development" })).toEqual({ errors: [], warnings: [] });
  });
});
