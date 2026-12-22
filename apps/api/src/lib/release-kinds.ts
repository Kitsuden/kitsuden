/**
 * The kinds of change a content release can carry
 * ============================================================================
 *
 * A kon registers its kinds through `ctx.releases.kind(...)` (lib/kon-setup.ts binds the call
 * to the kon's id); the core registers its own (the page builder's pages) the same way. A kind
 * is named `<kon short id>:<kind>` (`kon-blog` + `post` → `blog:post`), so a kon cannot take
 * over another kon's name: the prefix comes from the binding, never from the definition.
 *
 * Pure on purpose: no database, no logger. lib/releases.ts (the engine) and lib/kon-setup.ts
 * both read it and must not import each other.
 */
import type { KonReleaseKind } from "@kitsuden/shared";

/** A kind's full name: the kon's short id, `:`, the kind. */
export const RELEASE_KIND = /^([a-z0-9][a-z0-9-]{0,39}):([a-z0-9][a-z0-9-]{0,39})$/;

export interface RegisteredReleaseKind extends KonReleaseKind {
  /** `blog:post` */
  name: string;
  konId: string;
}

const kinds = new Map<string, RegisteredReleaseKind>();

/** `kon-blog` and `blog` are both `blog`. */
export function releaseKindName(konId: string, kind: string): string {
  return `${konId.replace(/^kon-/, "")}:${kind}`;
}

/** Registers (or replaces) a kind of the kon `konId`. Throws on a malformed definition. */
export function registerReleaseKind(konId: string, definition: KonReleaseKind): void {
  const name = releaseKindName(konId, definition?.kind);
  if (!RELEASE_KIND.test(name)) {
    throw new Error(`${konId}: release kind "${String(definition?.kind)}" is not a valid name`);
  }
  const actions = Array.isArray(definition.actions)
    ? definition.actions.filter((a) => typeof a === "string" && /^[a-z0-9][a-z0-9-]{0,39}$/.test(a))
    : [];
  if (actions.length === 0) throw new Error(`${konId}: release kind "${name}" declares no actions`);
  for (const fn of ["describe", "apply", "revert"] as const) {
    if (typeof definition[fn] !== "function") {
      throw new Error(`${konId}: release kind "${name}" has no ${fn}()`);
    }
  }
  kinds.set(name, { ...definition, actions, name, konId });
}

/** Forgets a kon's kinds (the kon was disabled; tests). */
export function unregisterReleaseKinds(konId: string): void {
  for (const [name, kind] of kinds) if (kind.konId === konId) kinds.delete(name);
}

export function releaseKind(name: string): RegisteredReleaseKind | null {
  return kinds.get(name) ?? null;
}

export function releaseKinds(): RegisteredReleaseKind[] {
  return [...kinds.values()].sort((a, b) => a.name.localeCompare(b.name));
}
