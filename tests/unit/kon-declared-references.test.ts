/**
 * References without a foreign key (`dependencies.references` in kon.json).
 *
 * The disable check used to carry a hand-written list naming kons (blog_posts.cover_image_id
 * points at kon-media); the agnostic core dropped it and only read real foreign keys, so turning
 * kon-media off no longer warned about the blog's covers. A kon now declares those columns itself.
 */

import { describe, expect, it } from "vitest";

import {
  declaredReferences,
  declaredReferencesTo,
  type KonDef,
} from "../../apps/api/src/services/module-registry";

describe("declaredReferences", () => {
  it("reads the columns of the kon's own tables and the kon they point at", () => {
    const manifest = {
      dependencies: {
        references: [
          { column: "blog_posts.cover_image_id", kon: "kon-media" },
          { column: "blog_posts.dataset_id", kon: "datasets" },
        ],
      },
    };
    expect(declaredReferences(manifest, ["blog_posts"])).toEqual([
      { kon: "kon-media", table: "blog_posts", column: "cover_image_id" },
      { kon: "kon-datasets", table: "blog_posts", column: "dataset_id" },
    ]);
  });

  it("drops another kon's table, odd names and malformed entries", () => {
    const manifest = {
      dependencies: {
        references: [
          { column: "users.id", kon: "kon-media" },
          { column: 'blog_posts."x"', kon: "kon-media" },
          { column: "blog_posts.a.b", kon: "kon-media" },
          { column: "blog_posts.cover_image_id", kon: "../kon-media" },
          { column: "blog_posts.cover_image_id" },
          "blog_posts.cover_image_id",
          null,
        ],
      },
    };
    expect(declaredReferences(manifest, ["blog_posts"])).toEqual([]);
    expect(declaredReferences({ dependencies: { references: "x" } }, [])).toEqual([]);
    expect(declaredReferences(null, [])).toEqual([]);
  });
});

describe("declaredReferencesTo", () => {
  const kon = (key: string, pointsAt: KonDef["pointsAt"]): KonDef => ({
    key,
    name: key,
    description: "",
    icon: "",
    color: "",
    category: "optional",
    tables: [],
    dependsOn: [],
    referencedBy: [],
    pointsAt,
  });
  const registry = [
    kon("kon-blog", [{ kon: "kon-media", table: "blog_posts", column: "cover_image_id" }]),
    kon("kon-crm", [{ kon: "kon-datasets", table: "crm_deals", column: "dataset_id" }]),
    kon("kon-off", [{ kon: "kon-media", table: "off_rows", column: "media_id" }]),
  ];

  it("lists what the other enabled kons declare that points at the kon", () => {
    const enabled = new Set(["kon-blog", "kon-crm", "kon-media"]);
    expect(declaredReferencesTo("kon-media", enabled, registry)).toEqual([
      {
        kon: "kon-blog",
        table: "blog_posts",
        column: "cover_image_id",
        label: "kon-blog: blog_posts.cover_image_id points to kon-media",
      },
    ]);
    expect(declaredReferencesTo("kon-datasets", enabled, registry)).toHaveLength(1);
    expect(declaredReferencesTo("kon-blog", enabled, registry)).toEqual([]);
  });
});
