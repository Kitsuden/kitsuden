/** CSV text (RFC 4180) from a header and rows; objects are written as JSON. */
export function toCsv(header: string[], rows: unknown[][]): string {
  const cell = (value: unknown): string => {
    if (value === null || value === undefined) return "";
    const text = typeof value === "object" ? JSON.stringify(value) : String(value);
    // A leading =, +, - or @ would run as a formula when the file is opened in a spreadsheet.
    const safe = /^[=+\-@]/.test(text) ? `'${text}` : text;
    return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  return [header, ...rows].map((row) => row.map(cell).join(",")).join("\r\n");
}

// ── Reading: the import of a list's empty state (ImportDialog) ─────────────────────────

/**
 * CSV text into rows of cells (RFC 4180: quoted cells, doubled quotes, line breaks inside
 * quotes, CRLF or LF). The delimiter is the one the first line uses most: `,` or `;` (a
 * spreadsheet in a Spanish locale saves with `;`). A leading BOM is dropped, and so are
 * blank lines.
 */
export function parseCsv(text: string): string[][] {
  const source = text.replace(/^\uFEFF/, "");
  const firstLine = source.split(/\r?\n/, 1)[0] ?? "";
  const count = (ch: string) => firstLine.split(ch).length - 1;
  const delimiter = count(";") > count(",") ? ";" : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i]!;
    if (quoted) {
      if (ch === '"' && source[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell === "") quoted = true;
    else if (ch === delimiter) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && source[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (cell !== "" || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

/** A field the import can fill: its key, the label the form shows, its type. */
export interface ImportField {
  key: string;
  label: string;
  type: string;
  required?: boolean;
}

const plain = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");

/** Which field each column fills: by key or label, ignoring case, accents and spacing. */
export function csvMapping(header: string[], fields: ImportField[]): (string | null)[] {
  const used = new Set<string>();
  return header.map((h) => {
    const name = plain(h);
    const field = fields.find(
      (f) => !used.has(f.key) && (plain(f.key) === name || plain(f.label) === name)
    );
    if (!field) return null;
    used.add(field.key);
    return field.key;
  });
}

const YES = new Set(["true", "yes", "si", "sí", "1", "x", "y"]);
const NO = new Set(["false", "no", "0", ""]);

/** A cell as the field's type wants it; an error when it cannot be. */
function convert(raw: string, field: ImportField): { value?: unknown; error?: string } {
  // `toCsv` guards formulas with a leading quote: take it back off.
  const text = /^'[=+\-@]/.test(raw) ? raw.slice(1) : raw;
  const trimmed = text.trim();
  if (trimmed === "") return { value: undefined };
  switch (field.type) {
    case "number":
    case "kpi": {
      const n = Number(trimmed.replace(/\s/g, "").replace(/,(?=\d{1,2}$)/, "."));
      return Number.isFinite(n) ? { value: n } : { error: "not a number" };
    }
    case "boolean": {
      const v = plain(trimmed) || trimmed.toLowerCase();
      if (YES.has(v)) return { value: true };
      if (NO.has(v)) return { value: false };
      return { error: "not yes or no" };
    }
    case "multiselect":
      return { value: trimmed.split(/\s*[;|]\s*/).filter(Boolean) };
    case "json":
    case "repeater":
      try {
        return { value: JSON.parse(trimmed) };
      } catch {
        return { error: "not valid JSON" };
      }
    default:
      return { value: text };
  }
}

export interface CsvRecords {
  /** One record per data row, with the row number in the file (header = 1). */
  records: { line: number; values: Record<string, unknown> }[];
  /** Rows that could not be read, and why. */
  errors: { line: number; message: string }[];
}

/** The data rows (after the header) as records for `source.create`. */
export function csvRecords(
  rows: string[][],
  mapping: (string | null)[],
  fields: ImportField[]
): CsvRecords {
  const byKey = new Map(fields.map((f) => [f.key, f]));
  const out: CsvRecords = { records: [], errors: [] };
  rows.slice(1).forEach((row, i) => {
    const line = i + 2;
    const values: Record<string, unknown> = {};
    const problems: string[] = [];
    mapping.forEach((key, col) => {
      if (!key) return;
      const field = byKey.get(key)!;
      const r = convert(row[col] ?? "", field);
      if (r.error) problems.push(`${field.label}: ${r.error}`);
      else if (r.value !== undefined) values[key] = r.value;
    });
    for (const f of fields) {
      if (f.required && values[f.key] === undefined) problems.push(`${f.label}: required`);
    }
    if (problems.length > 0) out.errors.push({ line, message: problems.join("; ") });
    else out.records.push({ line, values });
  });
  return out;
}
