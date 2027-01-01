/** The reviewed plan of a panel install: what the review screen shows and the install carries out. */
import type { NpmDependency } from "./checks";
import type { NormalizedManifest, PermissionsDiff } from "./registry-code";

/**
 * Why a kon cannot be installed from the panel, for a program: the `code` says which rule, and
 * `remedy` what gets it installed anyway.
 *
 *   cli     install it with `kitsuden kon add` (and restart)
 *   image   build an image that has what it needs, then review it again
 *   restart restart the API, then review it again
 *   none    nothing an installation can do: the package or the registry is at fault
 */
export type PlanIssueCode =
  | "npm_missing"
  | "migration_not_transactional"
  | "migration_not_owner"
  | "runtime_needs_bun"
  | "mount_taken"
  | "removed_until_restart"
  | "unsigned";

export interface PlanIssue {
  kon: string;
  code: PlanIssueCode;
  message: string;
  remedy: "cli" | "image" | "restart" | "none";
  /** What is missing or taken, when the rule names things (npm packages, a mount). */
  detail?: string[];
}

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
  /** The same problems with a code and a remedy each. */
  issues: PlanIssue[];
  /**
   * When it starts answering: `now` (mounted by the install) or `restart` (installed and switched
   * on, mounted when the API next starts). `restartReason` says why.
   */
  activation: "now" | "restart";
  restartReason: string | null;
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
  /** Does any kon of the plan wait for a restart to answer? */
  requiresRestart: boolean;
  /** Problems of the whole plan, plus every kon's, as `<id>: <reason>`. */
  problems: string[];
  /** Every kon's problems, with a code and a remedy each. */
  issues: PlanIssue[];
  warnings: string[];
  /** What the Install call must send back: `<id>@<version>` → SHA-256. */
  accept: Record<string, string>;
}
