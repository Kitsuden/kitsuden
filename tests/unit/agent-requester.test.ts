/**
 * The handle to the person of a live request (lib/requester.ts): who gets one,
 * what it carries and when it is refused.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  endLiveRequest,
  issueRequester,
  markLiveRequest,
  REQUESTER_TTL_MS,
  resolveRequester,
  withoutLiveRequest,
} from "../../apps/api/src/lib/requester";
import { toErrorEnvelope } from "../../packages/engine/src/errors";
import { runInRequestScope, useRequest } from "../../packages/engine/src/request-scope";

const KON = "kon-chat";
const NONE = /^KITSUDEN: no live request from a person/;

/** A request the core authenticated as `u1`. */
function signedIn<T>(fn: () => T): T {
  return runInRequestScope({ user: { id: "u1", role: "admin" } }, () => {
    markLiveRequest("u1");
    return fn();
  });
}

afterEach(() => {
  vi.useRealTimers();
});

describe("who gets a handle", () => {
  it("nobody outside a request", () => {
    expect(() => issueRequester(KON)).toThrow(NONE);
  });

  it("the refusal is the core's 401, and says why", () => {
    let refusal: unknown;
    try {
      issueRequester(KON);
    } catch (err) {
      refusal = err;
    }
    const { status, envelope } = toErrorEnvelope(refusal, { isDev: false });
    expect(status).toBe(401);
    expect(envelope.error).toMatchObject({
      code: "UNAUTHENTICATED",
      message: expect.stringMatching(NONE),
    });
  });

  it("nobody in a scope with a user but no mark", () => {
    runInRequestScope({ user: { id: "u1", role: "admin" } }, () => {
      expect(() => issueRequester(KON)).toThrow(NONE);
    });
  });

  it("a marked request: a frozen handle that says nothing about the person", () => {
    const handle = signedIn(() => issueRequester(KON));
    expect(handle).toEqual({ kind: "requester" });
    expect(Object.isFrozen(handle)).toBe(true);
    expect(JSON.stringify(handle)).not.toContain("u1");
  });

  it("a copied scope does not carry the mark", () => {
    signedIn(() =>
      runInRequestScope({ ...useRequest() }, () => {
        expect(() => issueRequester(KON)).toThrow(NONE);
      })
    );
  });

  it("nobody after the request ended, even from work it started", async () => {
    let later: Promise<unknown> | undefined;
    signedIn(() => {
      later = new Promise((r) => setTimeout(r, 5)).then(() => issueRequester(KON));
      endLiveRequest();
    });
    await expect(later).rejects.toThrow(NONE);
  });

  it("nobody in code run without the request, and the scope stays the same", () => {
    signedIn(() => {
      const scope = useRequest();
      withoutLiveRequest(() => {
        expect(useRequest()).toBe(scope);
        expect(() => issueRequester(KON)).toThrow(NONE);
      });
      expect(() => issueRequester(KON)).not.toThrow();
    });
  });
});

describe("resolving a handle", () => {
  it("gives the person, later and outside the request", () => {
    const handle = signedIn(() => issueRequester(KON));
    runInRequestScope({}, () => {
      expect(resolveRequester(handle, KON)).toEqual({ userId: "u1" });
    });
  });

  it("refuses a handle it did not issue: built, serialised or not an object", () => {
    const handle = signedIn(() => issueRequester(KON));
    for (const forged of [
      { kind: "requester" },
      JSON.parse(JSON.stringify(handle)),
      structuredClone(handle),
      { ...handle },
      "requester",
      null,
      undefined,
    ]) {
      expect(() => resolveRequester(forged, KON)).toThrow(/^KITSUDEN: unknown requester handle/);
    }
  });

  it("refuses another kon's handle", () => {
    const handle = signedIn(() => issueRequester(KON));
    expect(() => resolveRequester(handle, "kon-other")).toThrow(/^KITSUDEN: .*another kon/);
  });

  it("expires after 15 minutes", () => {
    vi.useFakeTimers();
    const handle = signedIn(() => issueRequester(KON));
    expect(REQUESTER_TTL_MS).toBe(15 * 60_000);
    vi.advanceTimersByTime(REQUESTER_TTL_MS - 1);
    expect(resolveRequester(handle, KON)).toEqual({ userId: "u1" });
    vi.advanceTimersByTime(2);
    expect(() => resolveRequester(handle, KON)).toThrow(/^KITSUDEN: .*expired/);
  });

  it("no error names the person", () => {
    const handle = signedIn(() => issueRequester(KON));
    expect(() => resolveRequester(handle, "kon-other")).toThrow(/^(?!.*u1)/);
  });
});
