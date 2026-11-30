/**
 * A kon's settings form (`KonSettings.svelte`), over `/api/admin/kon-config/:kon`.
 *
 * The form shows what the kon will run with (the grimoire's value, the panel's over it, or
 * the kon's default) and sends back only what differs from the grimoire or the default: a
 * value left as the grimoire says is not "set here", so a later change to the grimoire still
 * reaches it.
 */

export type KonConfigType = "boolean" | "string" | "number" | "enum";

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

export interface KonConfigReport {
  kon: string;
  name: string;
  fields: KonConfigField[];
  grimoire: Record<string, unknown>;
  saved: Record<string, unknown>;
  effective: Record<string, unknown>;
  running: Record<string, unknown>;
  pendingRestart: boolean;
}

export type KonSettingValue = boolean | string | number | null;
export type SettingSource = "panel" | "grimoire" | "default";

const has = (o: Record<string, unknown>, k: string) => Object.prototype.hasOwnProperty.call(o, k);

/** What a field is worth when nobody set it here: the grimoire's value, else the kon's. */
function baseOf(report: KonConfigReport, field: KonConfigField): unknown {
  return has(report.grimoire, field.key) ? report.grimoire[field.key] : field.default;
}

/** A value as the form's control holds it. */
function asControl(field: KonConfigField, value: unknown): KonSettingValue {
  if (field.type === "boolean") return value === true;
  if (field.type === "number") return typeof value === "number" ? value : null;
  return value === null || value === undefined ? "" : String(value);
}

/** The form's starting values: what the kon will run with. */
export function initialValues(report: KonConfigReport): Record<string, KonSettingValue> {
  return Object.fromEntries(
    report.fields.map((f) => [
      f.key,
      asControl(f, has(report.effective, f.key) ? report.effective[f.key] : f.default),
    ])
  );
}

/** Where a field's current value comes from. */
export function sourceOf(report: KonConfigReport, key: string): SettingSource {
  if (has(report.saved, key)) return "panel";
  if (has(report.grimoire, key)) return "grimoire";
  return "default";
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * What to save: the fields whose value differs from the grimoire's (or the default). The
 * API replaces what was saved, so a field brought back to its base is simply left out.
 */
export function valuesToSave(
  report: KonConfigReport,
  values: Record<string, KonSettingValue>
): Record<string, KonSettingValue> {
  const out: Record<string, KonSettingValue> = {};
  for (const field of report.fields) {
    const value = values[field.key];
    const base = asControl(field, baseOf(report, field));
    if (value === undefined || same(value, base)) continue;
    if (field.type === "number" && value === null) continue;
    if (field.type !== "boolean" && field.type !== "number" && value === "") continue;
    out[field.key] = value;
  }
  return out;
}

/** Whether the form differs from what was loaded. */
export function isDirty(report: KonConfigReport, values: Record<string, KonSettingValue>): boolean {
  const start = initialValues(report);
  return report.fields.some((f) => !same(values[f.key], start[f.key]));
}
