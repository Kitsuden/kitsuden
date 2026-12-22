/**
 * kon-blocks' public feed, `kon:blocks:pages`: a site listens to it, anonymous, and refetches a
 * page the moment it changes.
 *
 *   - only addresses travel, never content;
 *   - a public page that changed is `page:changed` (with `previousSlug` when renamed);
 *   - a page that left the public site is `page:gone`, but a draft nobody ever saw is silent;
 *   - the channel is open to anyone, and only `pages` is;
 *   - events reach the feed once, even when the kon is built again.
 */
import { describe, expect, it, vi } from "vitest";

import {
  blockOperations,
  PUBLIC_PAGES_CHANNEL,
  publicPageMessage,
  visibilityOf,
} from "../../packages/core/blocks/blocks.routes";

const id = "11111111-2222-3333-4444-555555555555";

describe("visibilityOf", () => {
  it("public is published and open to anyone; everPublished follows publishedAt", () => {
    const at = new Date();
    expect(visibilityOf({ status: "published", requireAuth: false, publishedAt: at })).toEqual({
      public: true,
      everPublished: true,
    });
    expect(visibilityOf({ status: "published", requireAuth: true, publishedAt: at })).toEqual({
      public: false,
      everPublished: true,
    });
    expect(visibilityOf({ status: "draft", requireAuth: false, publishedAt: null })).toEqual({
      public: false,
      everPublished: false,
    });
  });
});

describe("publicPageMessage", () => {
  it("a public page that changed is page:changed, with the old slug when renamed", () => {
    const m = publicPageMessage("page:updated", {
      id,
      slug: "new",
      previousSlug: "old",
      public: true,
      everPublished: true,
    });
    expect(m).toMatchObject({ type: "page:changed", id, slug: "new", previousSlug: "old" });
    expect(Object.keys(m!).sort()).toEqual(["at", "id", "previousSlug", "slug", "type"]);
  });

  it("a page that left the public site is page:gone, under the address it had", () => {
    expect(
      publicPageMessage("page:updated", { id, slug: "p", public: false, everPublished: true })
    ).toMatchObject({ type: "page:gone", slug: "p" });
    expect(
      publicPageMessage("page:updated", {
        id,
        slug: "new",
        previousSlug: "old",
        public: false,
        everPublished: true,
      })
    ).toMatchObject({ type: "page:gone", slug: "old" });
    expect(
      publicPageMessage("page:deleted", { id, slug: "p", public: true, everPublished: true })
    ).toMatchObject({ type: "page:gone", slug: "p" });
  });

  it("a draft nobody ever saw is not announced, its address included", () => {
    expect(
      publicPageMessage("page:updated", { id, slug: "secret", public: false, everPublished: false })
    ).toBeNull();
    expect(
      publicPageMessage("page:deleted", { id, slug: "secret", public: false, everPublished: false })
    ).toBeNull();
    // An event from an older emitter, without the visibility fields: silent.
    expect(publicPageMessage("page:updated", { id, slug: "x" })).toBeNull();
    expect(publicPageMessage("page:updated", null)).toBeNull();
  });
});

describe("the feed is wired to the kon's context", () => {
  function fakeContext() {
    const handlers = new Map<string, Array<(data: unknown) => void>>();
    let authorize:
      ((rest: string, user: { id: string | null; role: string | null }) => boolean) | null = null;
    const broadcast = vi.fn();
    const ctx = {
      db: { instance: {} },
      cache: { get: async () => null, set: async () => undefined },
      auth: { requireAuth: async () => undefined },
      events: {
        emit: (event: string, data: unknown) => handlers.get(event)?.forEach((h) => h(data)),
        on: (event: string, h: (data: unknown) => void) =>
          handlers.set(event, [...(handlers.get(event) ?? []), h]),
      },
      realtime: {
        broadcast,
        sendToUser: () => undefined,
        channels: (fn: typeof authorize) => {
          authorize = fn;
        },
      },
      logger: { info: () => {}, warn: () => {}, error: () => {} },
    };
    return { ctx, broadcast, authorize: () => authorize };
  }

  it("opens only `pages`, to anyone, and relays each event once", () => {
    const first = fakeContext();
    blockOperations(first.ctx as never);
    const allow = first.authorize();
    expect(allow?.("pages", { id: null, role: null })).toBe(true);
    expect(allow?.("lock:x", { id: "a", role: "admin" })).toBe(false);

    // Built again (a reload): the listener is not added twice and the new context broadcasts.
    const second = fakeContext();
    blockOperations(second.ctx as never);
    first.ctx.events.emit("page:updated", { id, slug: "p", public: true, everPublished: true });

    const sent = [...first.broadcast.mock.calls, ...second.broadcast.mock.calls];
    expect(sent).toHaveLength(1);
    expect(second.broadcast).toHaveBeenCalledWith(
      PUBLIC_PAGES_CHANNEL,
      expect.objectContaining({ type: "page:changed", slug: "p" })
    );
  });
});
