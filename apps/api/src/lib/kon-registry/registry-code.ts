/**
 * The CLI's registry code, the one place the API imports it from
 * ============================================================================
 *
 * The signed-registry client (index and package signatures, the hostile-archive reader, the
 * manifest rules, the resolver, the permission diff) lives in `packages/cli/src/registry/`. The
 * API verifies with the very same code rather than a copy that could drift from it: a check
 * fixed in the CLI is fixed here.
 *
 * That folder imports only `node:` built-ins and its own files (guarded by
 * `tests/unit/kon-registry-code-imports.test.ts`), so this pulls none of the CLI's dependency
 * tree into the API. The runtime image copies exactly that folder (docker/Dockerfile.prod).
 */
export {
  prepareInstall,
  cleanStaging,
  type ChosenRegistry,
  type Preparation,
  type PreparedKon,
} from "../../../../../packages/cli/src/registry/client.js";
export {
  RecordError,
  loadIndex,
  versionsOf,
  isRevoked,
  warningsOf,
  verifyPackage,
  editorKey,
  type Index,
  type VerifiedIndex,
} from "../../../../../packages/cli/src/registry/index.js";
export type { Blocking, LockInput } from "../../../../../packages/cli/src/registry/resolver.js";
export type { NormalizedManifest } from "../../../../../packages/cli/src/registry/manifest.js";
export {
  wide,
  diffText,
  type PermissionsDiff,
} from "../../../../../packages/cli/src/registry/permissions.js";
export {
  isOfficialRegistryName,
  officialRegistry,
  OFFICIAL_REGISTRY_URL,
} from "../../../../../packages/cli/src/registry/official.js";
export {
  sharedNames,
  thirdPartyNpm,
  type KonListing,
} from "../../../../../packages/cli/src/registry/listing.js";
export { keyIdOf, readPublicKey } from "../../../../../packages/cli/src/registry/signature.js";
export {
  extract,
  filesFingerprint,
  readPackage,
  sha256,
  type PackageFile,
} from "../../../../../packages/cli/src/registry/tar.js";
export { satisfies, validRange, valid } from "../../../../../packages/cli/src/registry/semver.js";
