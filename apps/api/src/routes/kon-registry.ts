/**
 * /api/kon-registry — installing kons from a signed registry, from the panel
 * ============================================================================
 *
 * docs/kons/one-click-install.md. Administrators only. The catalog and the plan only read and
 * verify; installing and removing are `sensitive`, and an AGENT always gets a proposal for them
 * (`202 KITSUDEN_E_APPROVAL_REQUIRED`) whatever the approvals settings say: the handler checks it
 * itself, because the approval gate lets everything through when approvals are switched off. The
 * approved replay installs exactly the plan and the hashes the proposal pinned.
 *
 * It is an operation of the CORE SDK (`kon-registry`), not of a kon.
 */
import { createHash } from "node:crypto";

import { defineOperation, operationsRouter, type AnyOperation } from "@kitsuden/engine";
import type { Context } from "hono";
import { z } from "zod";

import {
  createProposal,
  internalExecutionOf,
  proposalProblem,
  ProposalNotAdmitted,
} from "../lib/approvals";
import { registerCoreOperations } from "../lib/core-operations";
import { isHotMounted, takenRoutes, waitsForRestart } from "../lib/hot-kons";
import { checkRevocations, catalog, konDetail } from "../lib/kon-registry/catalog";
import { REGISTRY_SETUP_HINT, serverRegistry } from "../lib/kon-registry/config";
import {
  checkedPlan,
  installPlan,
  planForApproval,
  removeRegistryKon,
  type Who,
} from "../lib/kon-registry/install";
import { brokenRegistryKon } from "../lib/kon-registry/materialize";
import { makePlan, PlanError } from "../lib/kon-registry/plan";
import { readPlan, registryKonRows, revocations } from "../lib/kon-registry/store";
import { mountedKons } from "../lib/kon-routes";
import { optionalAuth, requireAuth } from "../middleware/auth";
import type { AgentAuthContext } from "../services/agent-auth";

export const KON_REGISTRY_ROUTE = "/api/kon-registry";
export const KON_REGISTRY_KON = "kon-registry";

const ADMIN = { roles: ["admin"] };

const userOf = (c: Context) =>
  (c.get("user") as { id?: string; role?: string } | undefined) ?? null;
const agentOf = (c: Context) => (c.get("agent") as AgentAuthContext | undefined) ?? null;

/** A PlanError as its answer (problem-shaped); anything else is thrown on. */
function problem(c: Context, err: unknown) {
  if (err instanceof PlanError) {
    return c.json(
      {
        error: err.message,
        code: err.code,
        ...(err.reason ? { reason: err.reason } : {}),
        ...(err.hint ? { hint: err.hint } : {}),
      },
      err.status
    );
  }
  throw err;
}

/**
 * An agent asking to install or remove: stored as a proposal for a human, never run. Returns the
 * 202 to answer, or `null` when this request may run (a person, or the approved replay).
 */
async function heldForApproval(
  c: Context,
  operationId: string,
  body: unknown,
  summary: unknown
): Promise<Response | null> {
  const agent = agentOf(c);
  if (!agent?.agentId) return null;
  if (internalExecutionOf(c)?.approval) return null;
  const fingerprint = createHash("sha256")
    .update(`${operationId}:${c.req.path}:${JSON.stringify(body)}`)
    .digest("hex");
  try {
    const { proposal } = await createProposal({
      agent,
      channel: "rest",
      method: c.req.method,
      path: c.req.path,
      body,
      type: "application/json",
      fingerprint,
      idempotencyKey: c.req.header("idempotency-key") ?? null,
      reason: "sensitive",
      konId: KON_REGISTRY_KON,
      operationId,
      key: `kon:registry:${operationId}`,
      diff: summary,
    });
    return c.json(
      proposalProblem(
        proposal,
        c.req.path,
        (c.get("requestId" as never) as string | undefined) ?? null
      ),
      202
    );
  } catch (err) {
    if (err instanceof ProposalNotAdmitted) return c.json({ error: err.message }, 422);
    throw err;
  }
}

/** Who carries it out: the person, or the human who approved the agent's proposal. */
function whoOf(c: Context): Who {
  const replay = internalExecutionOf(c);
  if (replay?.approval)
    return { userId: replay.approval.approvedBy, agentId: replay.agent.agentId };
  const user = userOf(c);
  return {
    userId: user?.role === "agent" ? null : (user?.id ?? null),
    agentId: agentOf(c)?.agentId ?? null,
  };
}

const Loose = z.record(z.string(), z.unknown());
const ParamId = z.object({ id: z.string().min(1).max(200).describe("The plan's id, or a kon id") });

export const konRegistryOperations: AnyOperation[] = [
  defineOperation({
    id: "get-kon-registry",
    method: "GET",
    route: "/",
    summary: "Whether kons can be installed from the panel, and from which registry",
    description:
      "The configured registry (name, URL, key id, whether kons mount without a restart) or `configured: false` with how to set one up. Read only.",
    tags: ["kon-registry"],
    output: { schema: Loose },
    access: "session",
    permission: ADMIN,
    handle: async () => {
      try {
        const reg = serverRegistry();
        if (!reg) {
          return {
            configured: false,
            hint: `${REGISTRY_SETUP_HINT}.`,
          };
        }
        return {
          configured: true,
          registry: { name: reg.name, url: reg.url, keyId: reg.keyId, hotMount: reg.hotMount },
          trustedPublishers: reg.trustedPublishers ?? null,
          revoked: await revocations(reg.name).catch(() => []),
        };
      } catch (err) {
        return { configured: false, error: (err as Error).message };
      }
    },
  }),

  defineOperation({
    id: "list-registry-kons",
    unpaginated:
      "One signed index, at most 8 MiB, verified and read whole on every call; `q` narrows it.",
    method: "GET",
    route: "/kons",
    summary: "Search the kons of the signed registry",
    description:
      "Loads and verifies the registry's signed index and lists its kons: name, category, maturity, latest version, publisher, whether each is installed here, and `panel`: whether it can be installed from here (`now`, `restart`, `needs_image`, `unknown`). `q`: every word must match the id, name, description, category or keywords. Read only.",
    tags: ["kon-registry"],
    input: { query: z.object({ q: z.string().max(200).optional() }) },
    output: { schema: Loose },
    errors: ["KITSUDEN_E_UNAVAILABLE", "KITSUDEN_E_BAD_GATEWAY"],
    access: "session",
    permission: ADMIN,
    handle: async ({ query }, { c }) => {
      try {
        return await catalog((query as { q?: string }).q);
      } catch (err) {
        return problem(c, err);
      }
    },
  }),

  defineOperation({
    id: "get-registry-kon",
    method: "GET",
    route: "/kons/:id",
    summary: "A kon of the registry: versions, signer, advisories, declared permissions",
    description:
      "Every version with its yanked and revoked marks, the advisories, and what the latest declares. Read only.",
    tags: ["kon-registry"],
    input: { params: ParamId },
    output: { schema: Loose },
    errors: ["KITSUDEN_E_NOT_FOUND", "KITSUDEN_E_UNAVAILABLE"],
    access: "session",
    permission: ADMIN,
    handle: async ({ params }, { c }) => {
      try {
        return await konDetail((params as { id: string }).id);
      } catch (err) {
        return problem(c, err);
      }
    },
  }),

  defineOperation({
    id: "plan-kon-install",
    method: "POST",
    route: "/plans",
    summary: "Review a kon before installing it",
    description:
      'Resolves the kon and the kons it needs, downloads and verifies every package (index signature and serial, size, SHA-256, publisher signature, content hash, manifest), and checks what a panel install needs (npm packages the image has, migrations that can run in one transaction, a free mount). Installs nothing and runs no kon code. The plan is valid for 15 minutes; `installable: false` comes with the reasons, and `issues` gives each a `code` and a `remedy` (`image`, `cli`, `restart` or `none`). `activation: "restart"` marks a kon that installs now and answers after the next restart.',
    tags: ["kon-registry"],
    input: {
      body: z
        .object({
          kon: z.string().min(1).max(200).describe("The kon's id (`kon-acme` or `acme`)"),
          range: z
            .string()
            .max(100)
            .optional()
            .describe("A semver range; the highest that fits by default"),
        })
        .strict(),
    },
    output: { schema: Loose, status: 201 },
    errors: ["KITSUDEN_E_UNAVAILABLE", "KITSUDEN_E_BAD_GATEWAY", "KITSUDEN_E_CONFLICT"],
    access: "session",
    permission: ADMIN,
    handle: async ({ body }, { c }) => {
      try {
        const plan = await makePlan(body as { kon: string; range?: string }, whoOf(c).userId, {
          taken: takenRoutes,
        });
        return c.json(plan, 201);
      } catch (err) {
        return problem(c, err);
      }
    },
  }),

  defineOperation({
    id: "get-kon-install-plan",
    method: "GET",
    route: "/plans/:id",
    summary: "A plan made earlier",
    description: "The plan as it was reviewed, with whether it was used or has expired. Read only.",
    tags: ["kon-registry"],
    input: { params: ParamId },
    output: { schema: Loose },
    errors: ["KITSUDEN_E_NOT_FOUND"],
    access: "session",
    permission: ADMIN,
    handle: async ({ params }, { c }) => {
      const stored = await readPlan((params as { id: string }).id);
      if (!stored) return c.json({ error: "No such plan", code: "KITSUDEN_E_NOT_FOUND" }, 404);
      return {
        ...stored.plan,
        used: Boolean(stored.usedAt),
        expired: Date.parse(stored.plan.expiresAt) <= Date.now(),
      };
    },
  }),

  defineOperation({
    id: "install-kon-plan",
    method: "POST",
    route: "/plans/:id/install",
    summary: "Install a reviewed kon",
    description:
      "Installs exactly the plan: `accept` must repeat its `<id>@<version>` → SHA-256 map. Verifies every package again, runs every migration in one transaction (a failure leaves the database as it was), then mounts the kon without a restart and switches it on (`waitsForRestart` when it can only be mounted at the next one). `next` of each kon says where its guide is and which scopes it uses. An agent gets 202 KITSUDEN_E_APPROVAL_REQUIRED: a person approves it, always, even after the plan's 15 minutes (it is then verified again, for the same hashes).",
    tags: ["kon-registry"],
    input: {
      params: ParamId,
      body: z
        .object({
          accept: z
            .record(z.string(), z.string())
            .describe("The plan's `accept` map, as reviewed: `<id>@<version>` → SHA-256"),
        })
        .strict(),
    },
    output: { schema: Loose },
    errors: ["KITSUDEN_E_NOT_FOUND", "KITSUDEN_E_CONFLICT"],
    access: "session",
    permission: ADMIN,
    sensitive: true,
    handle: async ({ params, body }, { c }) => {
      const id = (params as { id: string }).id;
      const accept = (body as { accept: Record<string, string> }).accept;
      const approved = Boolean(internalExecutionOf(c)?.approval);
      if (agentOf(c)?.agentId && !approved) {
        try {
          await checkedPlan(id, accept);
        } catch (err) {
          return problem(c, err);
        }
      }
      const stored = await readPlan(id);
      const held = await heldForApproval(
        c,
        "install-kon-plan",
        { accept },
        {
          kind: "kon-install",
          plan: id,
          kons:
            stored?.plan.kons.map((k) => ({
              id: k.id,
              version: k.version,
              sha256: k.sha256,
              publisher: k.publisher,
              keyId: k.keyId,
              diff: k.diffText,
              problems: k.problems,
              activation: k.activation,
              restartReason: k.restartReason,
            })) ?? null,
        }
      );
      if (held) return held;
      try {
        const planId = approved
          ? await planForApproval(id, accept, whoOf(c), { taken: takenRoutes })
          : id;
        return await installPlan(planId, accept, whoOf(c));
      } catch (err) {
        return problem(c, err);
      }
    },
  }),

  defineOperation({
    id: "list-installed-registry-kons",
    unpaginated: "The kons installed from the panel on this installation: a handful.",
    method: "GET",
    route: "/installed",
    summary: "The kons installed from the panel",
    description:
      "Each with its version, hashes, signer, whether it is mounted on this server, and why not; unfinished installs too. Read only.",
    tags: ["kon-registry"],
    output: { schema: Loose },
    access: "session",
    permission: ADMIN,
    handle: async () => {
      const rows = await registryKonRows().catch(() => []);
      // Mounted here: hot-mounted since this process started, or loaded at startup by the normal
      // loader (after a restart a registry kon is no longer a hot one, and it still answers).
      const loaded = new Set(mountedKons().map((k) => k.konId));
      return {
        kons: rows.map((r) => ({
          id: r.konId,
          version: r.version,
          registry: r.registry,
          sha256: r.sha256,
          keyId: r.keyId,
          finished: r.enabled,
          mountedHere: isHotMounted(r.konId) || loaded.has(r.konId),
          unavailableHere: brokenRegistryKon(r.konId),
          waitsForRestart: waitsForRestart(r.konId),
          installedAt: r.installedAt.toISOString(),
        })),
      };
    },
  }),

  defineOperation({
    id: "check-kon-revocations",
    method: "POST",
    route: "/revocations/check",
    summary: "Check the installed kons against the registry's revocations now",
    description:
      "Reloads the signed index and lists installed versions that are now revoked or signed by a revoked key. It alerts; it does not switch anything off.",
    tags: ["kon-registry"],
    output: { schema: Loose },
    errors: ["KITSUDEN_E_UNAVAILABLE", "KITSUDEN_E_BAD_GATEWAY"],
    access: "session",
    permission: ADMIN,
    handle: async (_input, { c }) => {
      try {
        return { revoked: await checkRevocations() };
      } catch (err) {
        return problem(c, err);
      }
    },
  }),

  defineOperation({
    id: "remove-registry-kon",
    method: "DELETE",
    route: "/installed/:id",
    summary: "Remove a kon installed from the panel",
    description:
      "Switches it off, deletes its install record and files, and takes its routes out at once; its code stays in memory until a restart. Its TABLES stay (Kons → uninstalled offers the purge). An agent gets 202 KITSUDEN_E_APPROVAL_REQUIRED.",
    tags: ["kon-registry"],
    input: { params: ParamId },
    output: { schema: Loose },
    errors: ["KITSUDEN_E_NOT_FOUND", "KITSUDEN_E_CONFLICT"],
    access: "session",
    permission: ADMIN,
    sensitive: true,
    handle: async ({ params }, { c }) => {
      const id = (params as { id: string }).id;
      const held = await heldForApproval(
        c,
        "remove-registry-kon",
        {},
        { kind: "kon-remove", kon: id }
      );
      if (held) return held;
      try {
        return await removeRegistryKon(id, whoOf(c));
      } catch (err) {
        return problem(c, err);
      }
    },
  }),
];

registerCoreOperations({
  konId: KON_REGISTRY_KON,
  mountPath: KON_REGISTRY_ROUTE,
  description:
    "Kons installed from the panel: search a signed registry, review a kon's permissions, install it without a restart, remove it.",
  operations: konRegistryOperations,
});

const context = { auth: { requireAuth, optionalAuth } } as never;
export const konRegistryRoutes = operationsRouter(KON_REGISTRY_KON, konRegistryOperations, context);
