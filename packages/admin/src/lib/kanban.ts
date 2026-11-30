/**
 * The kanban of a kon table (`KanbanBoard`): which columns it has and what each card says.
 *
 * Columns: every value the field can take (a Postgres enum, from the table's JSON Schema), in
 * the enum's order, even with no card in it; then values the rows have that the schema does
 * not list; then "no value" when a row has none. A board built only from the rows showed one
 * column when every game was published.
 *
 * Cards: the title, then up to three facts. A kon may name them (`cardFields`); otherwise
 * they are the fields the loaded rows actually fill, preferring dates, then figures, then
 * short text: never ids, slugs, timestamps the API sets, long text, JSON or links.
 */

/** A property of the table's JSON Schema (`/api/explorer/schema/json/<table>`). */
export interface SchemaProperty {
  type?: string | string[];
  format?: string;
  enum?: string[];
  readOnly?: boolean;
  maxLength?: number;
  "x-relation"?: unknown;
}

export interface KanbanColumn {
  /** The stored value; `null` for the "no value" column. */
  value: string | null;
  label: string;
}

export type CardFact =
  | { key: string; label: string; kind: "date" }
  | { key: string; label: string; kind: "number" }
  | { key: string; label: string; kind: "boolean" }
  | { key: string; label: string; kind: "text" };

type Row = Record<string, unknown>;

/** "release_date" → "Release date"; "isFeatured" → "Is featured". */
export function humanize(key: string): string {
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim()
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const empty = (v: unknown) => v === null || v === undefined || v === "";

/** Every column of the board, in order (see the module comment). */
export function kanbanColumns(
  rows: Row[],
  groupBy: string,
  {
    values = [],
    label = humanize,
    noValue,
  }: { values?: string[]; label?: (value: string) => string; noValue: string }
): KanbanColumn[] {
  const seen = new Set(values);
  const extra: string[] = [];
  let missing = false;
  for (const row of rows) {
    const v = row[groupBy];
    if (empty(v)) missing = true;
    else if (!seen.has(String(v))) {
      seen.add(String(v));
      extra.push(String(v));
    }
  }
  return [
    ...[...values, ...extra].map((value) => ({ value, label: label(value) })),
    ...(missing ? [{ value: null, label: noValue }] : []),
  ];
}

/** The column a row belongs in. */
export function columnOf(row: Row, groupBy: string): string | null {
  const v = row[groupBy];
  return empty(v) ? null : String(v);
}

/** Names of long text, by convention: they do not fit a card. */
const LONG_TEXT =
  /(^|_)(description|excerpt|body|content|notes?|summary|subtitle|bio|text|html|markdown)$/i;
/** What the API keeps for itself. */
const INTERNAL = /(^|_)(id|uuid|slug|search_vector|password|hash|token|secret)$|^(id|slug)$/i;
const SET_BY_API = /^(created|updated|deleted)(_at|At)$/;

function kindOf(prop: SchemaProperty): CardFact["kind"] | null {
  const type = Array.isArray(prop.type) ? prop.type.find((t) => t !== "null") : prop.type;
  if (prop.format === "date-time" || prop.format === "date") return "date";
  if (type === "integer" || type === "number") return "number";
  if (type === "boolean") return "boolean";
  if (type === "string" && !prop.format && !prop.enum) return "text";
  if (type === "string" && prop.enum) return "text";
  return null;
}

const ORDER: Record<CardFact["kind"], number> = { date: 0, number: 1, text: 2, boolean: 3 };

/**
 * Up to `max` facts for each card. `explicit` (the kon's `cardFields`) wins, minus the title;
 * otherwise the fields the rows fill most, dates first, then figures, short text, yes/no.
 */
export function cardFacts(
  properties: Record<string, SchemaProperty>,
  rows: Row[],
  {
    title,
    groupBy,
    explicit,
    label = humanize,
    max = 3,
  }: {
    title: string | null;
    groupBy: string;
    explicit?: string[];
    label?: (key: string) => string;
    max?: number;
  }
): CardFact[] {
  const fact = (key: string): CardFact | null => {
    const prop = properties[key];
    const kind = prop ? kindOf(prop) : "text";
    return kind ? ({ key, label: label(key), kind } as CardFact) : null;
  };
  if (explicit && explicit.length > 0) {
    return explicit
      .filter((k) => k !== title && k !== groupBy)
      .map(fact)
      .filter((f): f is CardFact => f !== null)
      .slice(0, max);
  }
  // A yes/no counts where it says yes: one that is almost always "no" tells a card nothing.
  const filled = (key: string) =>
    rows.length === 0
      ? 1
      : rows.filter((r) => (typeof r[key] === "boolean" ? r[key] === true : !empty(r[key])))
          .length / rows.length;
  return Object.entries(properties)
    .filter(
      ([key, prop]) =>
        key !== title &&
        key !== groupBy &&
        !INTERNAL.test(key) &&
        !SET_BY_API.test(key) &&
        !LONG_TEXT.test(key) &&
        !prop["x-relation"] &&
        !(prop.maxLength && prop.maxLength > 500)
    )
    .map(([key]) => ({ fact: fact(key), fill: filled(key) }))
    .filter((c): c is { fact: CardFact; fill: number } => c.fact !== null && c.fill > 0)
    .sort((a, b) => b.fill - a.fill || ORDER[a.fact.kind] - ORDER[b.fact.kind])
    .slice(0, max)
    .map((c) => c.fact)
    .sort((a, b) => ORDER[a.kind] - ORDER[b.kind]);
}

/** The field a card is titled by: the kon's first card field, else a usual name. */
export function titleFieldOf(
  properties: Record<string, SchemaProperty>,
  explicit?: string[]
): string | null {
  if (explicit?.[0]) return explicit[0];
  return ["title", "name", "label", "subject", "email"].find((k) => k in properties) ?? null;
}
