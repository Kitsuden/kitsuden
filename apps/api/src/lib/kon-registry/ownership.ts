/**
 * Does a kon's migration touch something the install's database account does not own?
 * ============================================================================
 *
 * A panel install migrates with the limited DDL role (lib/ddl-connection.ts), which owns only what
 * it creates. PostgreSQL lets nobody else replace a function or alter a table or a type, so a migration that
 * does it to a core object fails half way through the install («must be owner of …»). This finds it
 * at the plan step, from the text of the pending migrations and the catalog of the database.
 *
 * It reads statements, not behavior: a `DO` block is skipped (it usually asks before it acts), and
 * an object that does not exist yet is fine. What it misses still rolls back at the install.
 */
import { withoutComments } from "./checks";

export interface TouchedObject {
  kind: "function" | "table" | "type" | "trigger";
  /** As written: possibly quoted, possibly with its schema. */
  name: string;
  /** Functions only: how many arguments. Another count is another function (an overload). */
  args?: number;
}

const NAME = String.raw`((?:"[^"]+"|[\w$]+)(?:\.(?:"[^"]+"|[\w$]+))?)`;
const re = (source: string) => new RegExp(source.replaceAll("NAME", NAME), "i");

const FUNCTION = re(
  String.raw`^\s*(?:CREATE\s+OR\s+REPLACE|ALTER|DROP)\s+(?:FUNCTION|PROCEDURE)\s+(?:IF\s+EXISTS\s+)?NAME\s*\(`
);
/** Statements only a table's owner may run. */
const TABLE = [
  re(String.raw`^\s*ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?NAME`),
  re(String.raw`^\s*DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?NAME`),
  re(
    String.raw`^\s*CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:NAME\s+)?ON\s+(?:ONLY\s+)?NAME`
  ),
  re(String.raw`^\s*(?:CREATE|ALTER|DROP)\s+POLICY\s+(?:IF\s+EXISTS\s+)?NAME\s+ON\s+NAME`),
  re(String.raw`^\s*DROP\s+TRIGGER\s+(?:IF\s+EXISTS\s+)?NAME\s+ON\s+NAME`),
];
const TYPE = re(String.raw`^\s*(?:ALTER|DROP)\s+TYPE\s+(?:IF\s+EXISTS\s+)?NAME`);
/** Creating a trigger needs the TRIGGER privilege, not ownership. */
const TRIGGER = re(
  String.raw`^\s*CREATE\s+(?:OR\s+REPLACE\s+)?(?:CONSTRAINT\s+)?TRIGGER\s+NAME\s[^;]*?\sON\s+NAME`
);

/** How many arguments follow the `(` at `open`: commas at the top level of the list. */
function argumentCount(text: string, open: number): number {
  let depth = 0;
  let commas = 0;
  let quoted = false;
  let i = open;
  for (; i < text.length; i++) {
    const c = text[i];
    if (c === "'") quoted = !quoted;
    if (quoted) continue;
    if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") {
      if (--depth === 0) break;
    } else if (c === "," && depth === 1) commas++;
  }
  return text.slice(open + 1, i).trim() ? commas + 1 : 0;
}

/** The existing object this statement would need to own, if it is one of those statements. */
export function touchedObject(statement: string): TouchedObject | null {
  const text = withoutComments(statement);
  const fn = FUNCTION.exec(text);
  if (fn) {
    return { kind: "function", name: fn[1]!, args: argumentCount(text, fn[0].length - 1) };
  }
  for (const pattern of TABLE) {
    const m = pattern.exec(text);
    if (m) return { kind: "table", name: m.at(-1)! };
  }
  const type = TYPE.exec(text);
  if (type) return { kind: "type", name: type[1]! };
  const trigger = TRIGGER.exec(text);
  return trigger ? { kind: "trigger", name: trigger.at(-1)! } : null;
}
