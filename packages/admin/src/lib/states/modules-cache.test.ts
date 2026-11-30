/** The menu's last known kons ($lib/states/modules.svelte.ts `hydrate`). */
import { afterEach, describe, expect, it, vi } from "vitest";

import { moduleStore } from "./modules.svelte";

describe("module list cache", () => {
  afterEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
    moduleStore.modules = [];
    moduleStore.loaded = false;
  });

  it("draws the last known kons at once, and stays not-loaded until the real list", async () => {
    localStorage.setItem(
      "kitsuden-modules-cache",
      JSON.stringify([
        { key: "kon-blog", name: "Blog", category: "content", enabled: true },
        { key: 42, name: "broken" },
      ])
    );
    moduleStore.hydrate();
    expect(moduleStore.modules.map((m) => m.key)).toEqual(["kon-blog"]);
    expect(moduleStore.activeKon("kon-blog")).toBe(true);
    expect(moduleStore.loaded).toBe(false);
  });

  it("remembers the list that arrives, keeping only what the menu needs", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        docs: [
          {
            key: "kon-wiki",
            name: "Wiki",
            description: "Pages",
            category: "content",
            enabled: true,
            tables: ["wiki_pages"],
            source: "C:/secret/path",
          },
        ],
      }),
    } as Response);
    await moduleStore.whenLoaded();
    const saved = JSON.parse(localStorage.getItem("kitsuden-modules-cache") ?? "[]");
    expect(saved).toEqual([
      { key: "kon-wiki", name: "Wiki", description: "Pages", category: "content", enabled: true },
    ]);
  });

  it("does nothing once a list is there", async () => {
    localStorage.setItem(
      "kitsuden-modules-cache",
      JSON.stringify([{ key: "kon-blog", name: "Blog", enabled: true }])
    );
    moduleStore.modules = [
      { key: "kon-x", name: "X", description: "", category: "", enabled: true },
    ];
    moduleStore.hydrate();
    expect(moduleStore.modules.map((m) => m.key)).toEqual(["kon-x"]);
  });
});
