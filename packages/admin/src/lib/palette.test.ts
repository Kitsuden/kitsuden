/** The palette's items ($lib/palette.ts): icons, and words in the panel's other language. */
import { describe, expect, it } from "vitest";

import { tIn } from "$lib/i18n";

import type { NavGroup } from "./nav";
import { createItems, pageItems, recentItems } from "./palette";

const en = (key: string, params?: Record<string, unknown>) => tIn("en", key, params);
const es = (key: string, params?: Record<string, unknown>) => tIn("es", key, params);

const groups: NavGroup[] = [
  {
    id: "data",
    labelKey: "shell.groupData",
    entries: [
      { id: "datasets", path: "/datasets", labelKey: "shell.datasets", icon: "Table2", jump: "d" },
    ],
  },
] as NavGroup[];

describe("palette items in two languages", () => {
  it("a page keeps its sidebar icon and is found by its name in the other language", () => {
    const [item] = pageItems(groups, en, [es]);
    expect(item).toMatchObject({ label: "Datasets", icon: "Table2", shortcut: "g d" });
    expect(item!.keywords).toContain(es("palette.groupPages"));
  });

  it('every "New …" carries the create icon and the word "create" in both languages', () => {
    const items = createItems(
      {
        datasets: [{ id: "1", name: "Heroes", slug: "heroes" }],
        models: [{ kon: "kon-blog", name: "post", plural: "posts", path: "/models/kon-blog/post" }],
        isAdmin: true,
        datasetsOn: true,
      },
      en,
      [es]
    );
    expect(items.length).toBe(4);
    for (const item of items) {
      expect(item.icon).toBe("create");
      expect(item.keywords).toContain("Create");
      expect(item.keywords).toContain(es("palette.groupCreate"));
    }
    expect(items[0]!.keywords).toContain(es("palette.newDataset"));
  });

  it("without the other languages nothing changes but the icon", () => {
    const [item] = createItems({ datasets: [], models: [], isAdmin: true, datasetsOn: false }, en);
    expect(item).toMatchObject({ id: "new:agent", icon: "create", keywords: ["Create"] });
    expect(recentItems([{ path: "/x", label: "X", at: 1 }], en)[0]!.icon).toBe("recent");
  });
});
