/**
 * The kon catalog: what kons already exist, before anyone builds a new one
 * ============================================================================
 *
 * A kons repository can publish `catalog.json` (every kon: description, category, maturity,
 * keywords, features, tables, the kons it needs) and `catalog/<id>.json` (that kon's
 * operations, one line each). The official repository generates both (`pnpm catalog` there).
 *
 * Two readers here:
 *
 *   · `kitsuden kon search <words>` with no registry configured: the kons whose catalog
 *     entry or operations mention the words, best match first.
 *   · `kitsuden make kon <name>`: a warning when a kon with that name, or one that looks
 *     close, already exists, so an agent proposes installing or extending it instead of
 *     writing a second one. It never blocks the scaffold.
 *
 * ── WHERE THE CATALOG COMES FROM ───────────────────────────────────────────
 *
 *   1. `--catalog <path|url>` (search only);
 *   2. `KITSUDEN_KON_CATALOG` (a path or URL; `off` turns the lookup off);
 *   3. a kons repository on disk: the current folder or one above it holding `catalog.json`
 *      next to `kons/`, or a `kitsuden-kons` folder beside one of them (the same sibling
 *      `kitsuden kon add` installs from);
 *   4. the official repository's `catalog.json` on GitHub.
 *
 * The catalog is data, never code: nothing here runs or installs what it lists.
 */

import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";

export const DEFAULT_CATALOG_URL =
  "https://raw.githubusercontent.com/Kitsuden/kitsuden-kons/main/catalog.json";

export interface CatalogKon {
  id: string;
  name?: string;
  description?: string;
  category?: string | null;
  maturity?: string | null;
  version?: string | null;
  mount?: string | null;
  keywords?: string[];
  features?: string[];
  tables?: string[];
  requires?: string[];
  formerIds?: string[];
  operations?: number;
  details?: string;
  source?: string;
}

export interface CatalogOperation {
  id: string;
  method?: string;
  path?: string;
  summary?: string;
}

export interface Catalog {
  /** Where it was read from: a file path or a URL. */
  from: string;
  kons: CatalogKon[];
}

const isUrl = (s: string) => /^https?:\/\//i.test(s);

/** The catalog to read, by the order in the header; `null` when the lookup is off. */
export function catalogSource(request?: string, start = process.cwd()): string | null {
  if (request) return request;
  const env = process.env.KITSUDEN_KON_CATALOG?.trim();
  if (env) return env.toLowerCase() === "off" ? null : env;
  for (let dir = resolve(start); ; dir = dirname(dir)) {
    if (existsSync(join(dir, "catalog.json")) && existsSync(join(dir, "kons"))) {
      return join(dir, "catalog.json");
    }
    const sibling = resolve(dir, "..", "kitsuden-kons");
    if (existsSync(join(sibling, "catalog.json")) && existsSync(join(sibling, "kons"))) {
      return join(sibling, "catalog.json");
    }
    if (dirname(dir) === dir) break;
  }
  return DEFAULT_CATALOG_URL;
}

async function readText(source: string, timeoutMs: number): Promise<string> {
  if (!isUrl(source)) return readFileSync(source, "utf8");
  const res = await fetch(source, { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`${source}: HTTP ${res.status}`);
  return res.text();
}

/** A folder means its `catalog.json`. */
function normalize(source: string): string {
  if (isUrl(source)) return source;
  const path = isAbsolute(source) ? source : resolve(source);
  return existsSync(join(path, "catalog.json")) ? join(path, "catalog.json") : path;
}

export async function loadCatalog(source: string, timeoutMs = 10_000): Promise<Catalog> {
  const from = normalize(source);
  const data = JSON.parse(await readText(from, timeoutMs)) as { kons?: unknown };
  if (!Array.isArray(data.kons)) throw new Error(`${from} is not a kon catalog (no "kons" list)`);
  const kons = data.kons.filter(
    (k): k is CatalogKon => !!k && typeof (k as CatalogKon).id === "string"
  );
  return { from, kons };
}

/** A kon's operations (`catalog/<id>.json`), or `[]` when the catalog has none for it. */
export async function loadOperations(
  catalog: Catalog,
  kon: CatalogKon,
  timeoutMs = 10_000
): Promise<CatalogOperation[]> {
  if (!kon.details || /^[a-z]+:/i.test(kon.details) || kon.details.includes("..")) return [];
  const where = isUrl(catalog.from)
    ? new URL(kon.details, catalog.from).href
    : join(dirname(catalog.from), kon.details);
  try {
    const data = JSON.parse(await readText(where, timeoutMs)) as { operations?: unknown };
    return Array.isArray(data.operations) ? (data.operations as CatalogOperation[]) : [];
  } catch {
    return [];
  }
}

// ── Matching ─────────────────────────────────────────────────────────────────

/** Words too common to tell kons apart, in the two languages people ask in here. */
const STOP = new Set(
  (
    "the and for with that this from into kon kons app " +
    "que con para los las una unos del por como sin sus"
  ).split(" ")
);

/** The words of a request: lower case, letters and digits, three characters or more. */
export function wordsOf(text: string): string[] {
  const words = text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 3 && !STOP.has(w));
  return [...new Set(words)];
}

export interface CatalogMatch {
  kon: CatalogKon;
  /** How many of the request's words it mentions. */
  words: number;
  score: number;
  /** The operations whose summary mentions a word (only when operations were searched). */
  operations: CatalogOperation[];
}

const fold = (s: string | null | undefined) =>
  String(s ?? "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");

/**
 * Ranks the kons against the words: one that names a word in its id or name beats one that has
 * it in its keywords, features or tables, which beats one that only has it in its description
 * or an operation's summary. A kon mentioning more of the words always comes first.
 */
export function matchCatalog(
  kons: CatalogKon[],
  words: string[],
  operations: Map<string, CatalogOperation[]> = new Map()
): CatalogMatch[] {
  if (words.length === 0) {
    return kons.map((kon) => ({ kon, words: 0, score: 0, operations: [] }));
  }
  const out: CatalogMatch[] = [];
  for (const kon of kons) {
    const name = fold(`${kon.id} ${kon.name ?? ""} ${(kon.formerIds ?? []).join(" ")}`);
    const tags = fold(
      [...(kon.keywords ?? []), ...(kon.features ?? []), ...(kon.tables ?? [])].join(" ")
    );
    const description = fold(kon.description);
    const ops = operations.get(kon.id) ?? [];
    const opText = ops.map((o) => fold(`${o.id} ${o.summary ?? ""}`));
    let matched = 0;
    let score = 0;
    const hitOps = new Set<number>();
    for (const w of words) {
      const points = name.includes(w)
        ? 4
        : tags.includes(w)
          ? 3
          : description.includes(w)
            ? 2
            : opText.some((t) => t.includes(w))
              ? 1
              : 0;
      if (points === 0) continue;
      matched++;
      score += points;
      opText.forEach((t, i) => {
        if (t.includes(w)) hitOps.add(i);
      });
    }
    if (matched === 0) continue;
    out.push({ kon, words: matched, score, operations: [...hitOps].map((i) => ops[i]!) });
  }
  return out.sort(
    (a, b) => b.words - a.words || b.score - a.score || a.kon.id.localeCompare(b.kon.id)
  );
}

/** Reads every kon's operations, a few at a time. A kon whose file is missing has none. */
export async function loadAllOperations(
  catalog: Catalog,
  timeoutMs = 10_000
): Promise<Map<string, CatalogOperation[]>> {
  const result = new Map<string, CatalogOperation[]>();
  const queue = [...catalog.kons];
  const worker = async () => {
    for (let kon = queue.shift(); kon; kon = queue.shift()) {
      result.set(kon.id, await loadOperations(catalog, kon, timeoutMs));
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  return result;
}

const bare = (id: string) => id.replace(/^kon-/, "");

/**
 * For `make kon <slug>`: the kon with that id (or a former id), and the others whose id,
 * name, keywords or features mention a word of the name. Never the description: "booking"
 * in a CRM's description does not make the CRM a booking kon.
 */
export function similarKons(
  kons: CatalogKon[],
  slug: string
): { same: CatalogKon | null; close: CatalogKon[] } {
  const target = bare(slug);
  const same =
    kons.find(
      (k) => bare(k.id) === target || (k.formerIds ?? []).some((f) => bare(f) === target)
    ) ?? null;
  const words = wordsOf(target.replace(/-/g, " "));
  const close = kons.filter((k) => {
    if (k === same) return false;
    const text = fold(
      `${bare(k.id)} ${k.name ?? ""} ${[...(k.keywords ?? []), ...(k.features ?? [])].join(" ")}`
    );
    return words.some((w) => text.includes(w));
  });
  return { same, close: close.slice(0, 5) };
}
