/**
 * Block types KTG Web CMS saves, and the fallback link
 * ============================================================================
 *
 * KTG Web CMS (a writing frontend for gaming sites) saves block types a site
 * may not draw yet, each with `data.fallback = { label, url | null }`. Before, a
 * type the renderer did not know rendered as nothing: the reader lost the block
 * without a trace. These cases give the renderer data and look at the HTML.
 *
 * Its own file, apart from block-render.test.ts: that one reads kon-blog's
 * routes and is excluded wherever kon-blog is not installed (CI included).
 */

import { renderBlocks } from "@kitsuden/shared";
import { describe, expect, it } from "vitest";

describe("block types from KTG Web CMS", () => {
  const paint = (type: string, data: Record<string, unknown>) =>
    renderBlocks([{ id: "1", type, order: 0, data }]);

  it("an unknown type with a fallback renders the fallback link instead of nothing", () => {
    const { html, unknownAll } = paint("invented-in-the-future", {
      fallback: { label: "See it on the site", url: "https://example.test/x" },
    });
    expect(html).toBe(
      '<p class="ks-fallback"><a href="https://example.test/x">See it on the site</a></p>'
    );
    expect(unknownAll, "it is still reported as unknown").toEqual(["invented-in-the-future"]);
  });

  it("a fallback with no url is the label alone; relative urls are links", () => {
    expect(paint("x-type", { fallback: { label: "Only text", url: null } }).html).toBe(
      '<p class="ks-fallback">Only text</p>'
    );
    expect(paint("x-type", { fallback: { label: "Here", url: "/torneos/1" } }).html).toContain(
      'href="/torneos/1"'
    );
    expect(paint("x-type", { fallback: null }).html).toBe("");
  });

  it("a fallback cannot carry a script or a non-http link, and its label is escaped", () => {
    for (const url of ["javascript:alert(1)", "data:text/html,x", "mailto:a@example.test"]) {
      const { html } = paint("x-type", { fallback: { label: "<b>L</b>", url } });
      expect(html, url).not.toContain("<a");
      expect(html, url).toBe('<p class="ks-fallback">&lt;b&gt;L&lt;/b&gt;</p>');
    }
  });

  it("a type the renderer draws never shows its fallback", () => {
    const { html } = paint("callout", {
      content: "Body",
      fallback: { label: "FALLBACK", url: "https://example.test" },
    });
    expect(html).toContain("Body");
    expect(html).not.toContain("FALLBACK");
  });

  it("spoiler: a details element, escaped, one paragraph per line", () => {
    const { html, unknownAll } = paint("spoiler", {
      title: "Ending <i>",
      content: "First line\n\nSecond <script>x</script>\r\nThird",
    });
    expect(html).toBe(
      '<details class="ks-spoiler"><summary>Ending &lt;i&gt;</summary>' +
        "<p>First line</p><p>Second &lt;script&gt;x&lt;/script&gt;</p><p>Third</p></details>"
    );
    expect(unknownAll).toEqual([]);
    expect(paint("spoiler", { content: "x" }).html).toContain("<summary>Spoiler</summary>");
  });

  it("bracket and build render as their link until real components exist", () => {
    expect(paint("bracket", { title: "Finals", url: "https://example.test/b" }).html).toBe(
      '<p class="ks-fallback"><a href="https://example.test/b">Finals</a></p>'
    );
    expect(
      paint("build", {
        title: "Ignored",
        url: "https://example.test/ignored",
        fallback: { label: "My build", url: "https://example.test/build/1" },
      }).html,
      "the block's own fallback wins"
    ).toBe('<p class="ks-fallback"><a href="https://example.test/build/1">My build</a></p>');
    expect(paint("build", { url: "javascript:alert(1)" }).html).toBe(
      '<p class="ks-fallback">Build</p>'
    );
    expect(paint("bracket", {}).unknownAll).toEqual([]);
  });

  it("paywall is only a cut marker: nothing drawn, nothing unknown", () => {
    const { html, unknownAll } = paint("paywall", {});
    expect(html).toBe("");
    expect(unknownAll).toEqual([]);
  });
});
