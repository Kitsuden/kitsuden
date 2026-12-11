/**
 * Inputs Schemathesis found on 2026-12-11 (PR adding account deletion)
 * ============================================================================
 *
 *   · `GET /api/datasets/:id/search?status=<control characters>` answered 500 with the SQL text.
 *     A status is a slug now, and the handler's catch goes through `failureResponse`.
 *   · `GET /api/brain/memory/search?q=<2,000 four-byte characters>` and
 *     `GET /api/connections/oauth/callback?code=<4,000 of them>` outgrew the HTTP server's header
 *     limit: it answered 431, a status no contract lists, before the API ran. `q` is 500
 *     characters at most; the OAuth values are printable ASCII (RFC 6749 §4.1.2), `code` ≤ 3,000.
 */
import { describe, expect, it } from "vitest";
import type { ZodType } from "zod";

import { memoryOperations } from "../../apps/api/src/routes/brain-memory";
import { connectionsOperations } from "../../apps/api/src/routes/connections";
import { SearchQuery } from "../../packages/core/datasets/datasets.wire-schemas";

const queryOf = (ops: Array<{ id: string; input?: { query?: unknown } }>, id: string) =>
  ops.find((o) => o.id === id)!.input!.query as ZodType;

describe("dataset search status", () => {
  it("is a slug", () => {
    expect(SearchQuery.safeParse({ status: "published" }).success).toBe(true);
    expect(SearchQuery.safeParse({ status: "in-review_2" }).success).toBe(true);
    expect(SearchQuery.safeParse({ status: "Ç\u001d\u0004x" }).success).toBe(false);
    expect(SearchQuery.safeParse({ status: "a".repeat(51) }).success).toBe(false);
  });
});

describe("query values that fit in a URL", () => {
  it("memory search takes up to 500 characters", () => {
    const q = queryOf(memoryOperations, "search");
    expect(q.safeParse({ q: "x".repeat(500) }).success).toBe(true);
    expect(q.safeParse({ q: "x".repeat(501) }).success).toBe(false);
  });

  it("the OAuth callback takes printable ASCII, code up to 3,000", () => {
    const q = queryOf(connectionsOperations(), "finish-connection");
    expect(q.safeParse({ state: "s-1", code: "4/0Ab_x.y~z", error: "access_denied" }).success).toBe(
      true
    );
    expect(q.safeParse({ code: "x".repeat(3000) }).success).toBe(true);
    expect(q.safeParse({ code: "x".repeat(3001) }).success).toBe(false);
    expect(q.safeParse({ error: "\u001d!£" }).success).toBe(false);
    expect(q.safeParse({ state: "ñ" }).success).toBe(false);
  });
});
