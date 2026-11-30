/**
 * A kon's settings, for the panel (`/api/admin/kon-config/:kon`)
 * ============================================================================
 *
 * GET  the form (the fields of the kon's `konConfigSchema`), the grimoire's values, the ones
 *      saved from the panel, what this process runs with and whether a restart is pending.
 * PUT  saves the panel's values (`modules.settings.config`); `null` clears one. They take
 *      effect on the next start: a kon reads its settings when it is built.
 *
 * Administrators only, and outside MCP: a setting can open a polling loop against an
 * external service (kon-broadcast `enableLive`), which an agent should not switch on.
 * See lib/kon-config.ts for the layering.
 */

import { defineOperation } from "@kitsuden/shared";
import { eq } from "drizzle-orm";
import type { Context, MiddlewareHandler } from "hono";
import { z } from "zod";

import { operationsRouter, type AnyOperation } from "../../../../packages/engine/src/operations";
import { db } from "../db";
import { modules } from "../db/schema";
import { registerCoreOperations } from "../lib/core-operations";
import { installedKon, konIdOf } from "../lib/installed-kons";
import {
  konConfigFields,
  layerKonConfig,
  sameConfig,
  savedKonConfig,
  validateKonConfig,
  type KonConfigField,
} from "../lib/kon-config";
import { canonicalKey } from "../lib/kon-key";
import { logger } from "../lib/logger";
import {
  getActiveGrimoire,
  getGrimoireKonConfig,
  getLoadReport,
  getRunningKonConfig,
  resolveWorkspaceRoot,
} from "../lib/module-loader";
import { optionalAuth, requireAuth } from "../middleware/auth";
import { requireAdminRole } from "../middleware/auth-guard";

const Field = z.object({
  key: z.string(),
  type: z.enum(["boolean", "string", "number", "enum"]),
  label: z.string(),
  description: z.string().nullable(),
  default: z.unknown(),
  options: z.array(z.string()).nullable(),
  min: z.number().nullable(),
  max: z.number().nullable(),
});
const Values = z.record(z.string(), z.unknown());
const KonConfigReport = z.object({
  kon: z.string(),
  name: z.string(),
  fields: z.array(Field),
  /** What the active grimoire declares (`grimoire.json` → `konConfig`). */
  grimoire: Values,
  /** What an administrator saved from the panel. */
  saved: Values,
  /** What the kon will be built with on the next start: grimoire, then saved. */
  effective: Values,
  /** What this process is running with. */
  running: Values,
  /** The saved values differ from what is running: they apply after a restart. */
  pendingRestart: z.boolean(),
});

const ParamKon = z.object({ kon: z.string().min(1).max(100) });

const fromAdmin = {
  access: "session" as const,
  permission: { roles: ["admin"] },
  before: [requireAdminRole as unknown as MiddlewareHandler],
  mcp: {
    exclude:
      "A kon's settings switch parts of it on (some open connections to external services): a human administrator sets them.",
  },
  tags: ["kons"],
};

const notFound = (c: Context, kon: string) =>
  c.json({ error: `Kon '${kon}' is not installed`, code: "KITSUDEN_E_NOT_FOUND" }, 404);

async function moduleRow(kon: string) {
  const rows = await db.select().from(modules);
  return rows.find((r) => canonicalKey(r.key) === canonicalKey(kon)) ?? null;
}

async function report(kon: string) {
  const installed = installedKon(kon);
  if (!installed) return null;
  const manifest = installed.manifest as { name?: string; konConfigSchema?: unknown };
  const fields: KonConfigField[] = konConfigFields(manifest.konConfigSchema);
  const grimoireId = await getActiveGrimoire();
  const grimoire = grimoireId
    ? ((await getGrimoireKonConfig(grimoireId, await resolveWorkspaceRoot()))[kon] ?? {})
    : {};
  const saved = savedKonConfig((await moduleRow(kon))?.settings);
  const effective = layerKonConfig({ [kon]: grimoire }, { [kon]: saved })[kon] ?? {};
  const running = getRunningKonConfig()[kon] ?? {};
  return {
    kon,
    name: manifest.name ?? kon,
    fields,
    grimoire,
    saved,
    effective,
    running,
    pendingRestart: !sameConfig(effective, running),
  };
}

export const konConfigOperations: AnyOperation[] = [
  defineOperation({
    ...fromAdmin,
    id: "kon-config",
    method: "GET",
    route: "/:kon",
    summary: "A kon's settings (admin)",
    description:
      "The form of the kon's settings (its `konConfigSchema` as typed fields), the values the active grimoire declares, the ones saved from the panel, what the kon will be built with on the next start and what this process runs with. `pendingRestart` says the saved values are not running yet.",
    input: { params: ParamKon },
    output: { schema: KonConfigReport },
    errors: ["KITSUDEN_E_NOT_FOUND"],
    handle: async ({ params }, { c }) => {
      const kon = konIdOf((params as { kon: string }).kon);
      return (await report(kon)) ?? notFound(c, kon);
    },
  }),
  defineOperation({
    ...fromAdmin,
    id: "set-kon-config",
    method: "PUT",
    route: "/:kon",
    summary: "Save a kon's settings (admin)",
    description:
      "Saves the panel's values for the kon's settings, checked against its `konConfigSchema` (an unknown key or a wrong type is refused with the field's error). `null` clears a value, so the grimoire's or the kon's default applies again. The values replace what was saved before. They take effect on the next start of the API (`pendingRestart`).",
    input: { params: ParamKon, body: z.object({ values: Values }) },
    output: { schema: KonConfigReport },
    errors: ["KITSUDEN_E_NOT_FOUND", "KITSUDEN_E_VALIDATION"],
    handle: async ({ params, body }, { c }) => {
      const kon = konIdOf((params as { kon: string }).kon);
      const installed = installedKon(kon);
      if (!installed) return notFound(c, kon);
      const fields = konConfigFields(
        (installed.manifest as { konConfigSchema?: unknown }).konConfigSchema
      );
      const checked = validateKonConfig(
        fields,
        (body as { values: Record<string, unknown> }).values
      );
      if (Object.keys(checked.errors).length > 0) {
        return c.json(
          {
            error: "Some settings are not valid",
            code: "KITSUDEN_E_VALIDATION",
            errors: checked.errors,
          },
          422
        );
      }
      const row = await moduleRow(kon);
      const settings = {
        ...((row?.settings as Record<string, unknown> | null) ?? {}),
        config: checked.values,
      };
      if (row) {
        await db.update(modules).set({ settings }).where(eq(modules.key, row.key));
      } else {
        // No row yet: one is written with the state the kon runs in now, so saving its
        // settings never switches it on or off.
        const manifest = installed.manifest as {
          name?: string;
          description?: string;
          icon?: string;
        };
        await db.insert(modules).values({
          key: kon,
          name: manifest.name ?? kon,
          description: manifest.description,
          icon: manifest.icon,
          category: "optional",
          enabled: getLoadReport().loaded.some((id) => canonicalKey(id) === canonicalKey(kon)),
          settings,
        });
      }
      logger.info(
        {
          kon,
          keys: Object.keys(checked.values),
          by: (c.get("user" as never) as { id?: string } | null)?.id,
        },
        "[kon-config] settings saved from the panel"
      );
      return (await report(kon))!;
    },
  }),
];

registerCoreOperations({
  konId: "kon-config",
  mountPath: "/api/admin/kon-config",
  description:
    "Each kon's settings as a form: what the grimoire declares and what the panel saved.",
  operations: konConfigOperations,
});

const context = { auth: { requireAuth, optionalAuth } } as never;
export const konConfigRoutes = operationsRouter("kon-config", konConfigOperations, context);
