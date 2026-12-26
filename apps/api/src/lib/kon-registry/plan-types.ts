/** The reviewed plan of a panel install: what the review screen shows and the install carries out. */
import type { NpmDependency } from "./checks";
import type { NormalizedManifest, PermissionsDiff } from "./registry-code";

export interface PlannedKon {
  id: string;
  version: string;
  sha256: string;
  contentHash: string;
  /** The publisher key that signed it, and its name in the signed index. */
  keyId: string;
  publisher: string | null;
  /** Asked for by the administrator (`true`) or pulled in as a dependency. */
  direct: boolean;
  requested: string | null;
  name: string;
  description: string;
  license: string | null;
  author: NormalizedManifest["author"];
  repository: NormalizedManifest["repository"];
  permissions: NormalizedManifest["permissions"];
  tables: string[];
  migrations: string[];
  /** Kons it depends on (in this plan, or already installed). */
  konDependencies: string[];
  npm: NpmDependency[];
  /** Where it will answer. */
  mount: string;
  diff: PermissionsDiff;
  /** The diff in words, as the CLI prints it. */
  diffText: string[];
  /** Advisories, a pre-release… Shown; they do not block. */
  warnings: string[];
  /** Why it cannot be installed from the panel. Any problem disables Install. */
  problems: string[];
  /** The normalized manifest, the baseline of a later diff. */
  manifest: NormalizedManifest;
}

export interface InstallPlan {
  id: string;
  registry: string;
  registryUrl: string;
  serial: number;
  createdAt: string;
  expiresAt: string;
  request: { kon: string; range: string };
  /** In install order: dependencies first. */
  kons: PlannedKon[];
  installable: boolean;
  /** Problems of the whole plan, plus every kon's, as `<id>: <reason>`. */
  problems: string[];
  warnings: string[];
  /** What the Install call must send back: `<id>@<version>` → SHA-256. */
  accept: Record<string, string>;
}
