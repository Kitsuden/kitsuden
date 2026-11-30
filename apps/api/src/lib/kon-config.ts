/**
 * A kon's settings, as a form an administrator can fill in
 * ============================================================================
 *
 * A kon reads its settings with `konSetting(ctx, konId, key)` from `ctx.konConfig`, which
 * held only what the active grimoire declared (`grimoire.json` → `konConfig`): a file inside
 * the image. Changing a setting meant editing that file and rebuilding, and the panel could
 * only say "set konConfig["kon-broadcast"].enableGames = true".
 *
 * Now:
 *
 *   kon.json `konConfigSchema`   what can be set. Each key is either a sentence (the old form:
 *                                a yes/no when the key reads like one, `enableX`, `isX`…;
 *                                text otherwise) or `{ type, label, description, default,
 *                                enum, min, max }`.
 *   modules.settings.config      what an administrator saved from the panel
 *                                (`PUT /api/admin/kon-config/:kon`).
 *   ctx.konConfig[kon]           grimoire, then the saved values over it, at startup.
 *
 * A kon reads its settings when it is built, so a saved change takes effect on the next
 * start; the API says so (`pendingRestart`) instead of letting the panel pretend.
 */

export type KonConfigType = "boolean" | "string" | "number" | "enum";

/** One entry of `konConfigSchema`, in its long form. */
export interface KonConfigSpec {
  type?: KonConfigType;
  label?: string;
  description?: string;
  default?: unknown;
  /** The allowed values (`type: "enum"`, or a string with a closed list). */
  enum?: string[];
  min?: number;
  max?: number;
}

export type KonConfigSchema = Record<string, string | KonConfigSpec>;

/** A field of the form, as the panel draws it. */
export interface KonConfigField {
  key: string;
  type: KonConfigType;
  label: string;
  description: string | null;
  default: unknown;
  options: string[] | null;
  min: number | null;
  max: number | null;
}

/** "enableGames" → "Enable games"; "game_profile" → "Game profile". */
export function labelOf(key: string): string {
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim()
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** A key that reads as a yes/no: `enableGames`, `isPublic`, `hasDraft`, `showX`, `useX`. */
const YES_NO = /^(enable|disable|is|has|show|hide|use|allow)[A-Z_]/;

/** The schema's entries as form fields, in the order the kon wrote them. */
export function konConfigFields(schema: unknown): KonConfigField[] {
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) return [];
  return Object.entries(schema as Record<string, unknown>).flatMap(([key, raw]) => {
    if (typeof raw === "string") {
      const yesNo = YES_NO.test(key);
      return [
        {
          key,
          type: yesNo ? "boolean" : "string",
          label: labelOf(key),
          description: raw || null,
          default: yesNo ? false : null,
          options: null,
          min: null,
          max: null,
        } satisfies KonConfigField,
      ];
    }
    if (!raw || typeof raw !== "object") return [];
    const spec = raw as KonConfigSpec;
    const options = Array.isArray(spec.enum) ? spec.enum.map(String) : null;
    const type: KonConfigType =
      spec.type ??
      (options
        ? "enum"
        : typeof spec.default === "boolean"
          ? "boolean"
          : typeof spec.default === "number"
            ? "number"
            : YES_NO.test(key)
              ? "boolean"
              : "string");
    return [
      {
        key,
        type,
        label: spec.label ?? labelOf(key),
        description: spec.description ?? null,
        default: spec.default ?? (type === "boolean" ? false : null),
        options: type === "enum" ? (options ?? []) : options,
        min: typeof spec.min === "number" ? spec.min : null,
        max: typeof spec.max === "number" ? spec.max : null,
      },
    ];
  });
}

/**
 * Checks what the panel sends against the fields. A value equal to `null` clears the saved
 * value (the grimoire's or the kon's default applies again). Unknown keys are refused: a
 * typo saved silently is a setting that never takes effect.
 */
export function validateKonConfig(
  fields: KonConfigField[],
  values: Record<string, unknown>
): { values: Record<string, unknown>; errors: Record<string, string> } {
  const byKey = new Map(fields.map((f) => [f.key, f]));
  const out: Record<string, unknown> = {};
  const errors: Record<string, string> = {};
  for (const [key, value] of Object.entries(values)) {
    const field = byKey.get(key);
    if (!field) {
      errors[key] = "This kon has no such setting.";
      continue;
    }
    if (value === null) continue;
    switch (field.type) {
      case "boolean":
        if (typeof value !== "boolean") errors[key] = "Expected yes or no.";
        else out[key] = value;
        break;
      case "number":
        if (typeof value !== "number" || !Number.isFinite(value))
          errors[key] = "Expected a number.";
        else if (field.min !== null && value < field.min) errors[key] = `At least ${field.min}.`;
        else if (field.max !== null && value > field.max) errors[key] = `At most ${field.max}.`;
        else out[key] = value;
        break;
      case "enum":
        if (typeof value !== "string" || !(field.options ?? []).includes(value))
          errors[key] = `One of: ${(field.options ?? []).join(", ")}.`;
        else out[key] = value;
        break;
      default:
        if (typeof value !== "string") errors[key] = "Expected text.";
        else if (value.length > 2000) errors[key] = "At most 2000 characters.";
        else if (field.options && value !== "" && !field.options.includes(value))
          errors[key] = `One of: ${field.options.join(", ")}.`;
        else if (value !== "") out[key] = value;
    }
  }
  return { values: out, errors };
}

/** What the panel saved for a kon (`modules.settings.config`), or nothing. */
export function savedKonConfig(settings: unknown): Record<string, unknown> {
  const config = (settings as { config?: unknown } | null | undefined)?.config;
  return config && typeof config === "object" && !Array.isArray(config)
    ? (config as Record<string, unknown>)
    : {};
}

/** The grimoire's settings with the panel's over them, per kon. */
export function layerKonConfig(
  grimoire: Record<string, Record<string, unknown>>,
  saved: Record<string, Record<string, unknown>>
): Record<string, Record<string, unknown>> {
  const out: Record<string, Record<string, unknown>> = {};
  for (const kon of new Set([...Object.keys(grimoire), ...Object.keys(saved)])) {
    out[kon] = { ...(grimoire[kon] ?? {}), ...(saved[kon] ?? {}) };
  }
  return out;
}

/** Whether two settings objects say the same (order of keys does not matter). */
export function sameConfig(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys)
    if (JSON.stringify(a[k] ?? null) !== JSON.stringify(b[k] ?? null)) return false;
  return true;
}
