/**
 * Buttons that do nothing, and labels that say made-up words
 * ============================================================================
 *
 * Four failures reported at once on the games screen. None gave an
 * error: three did nothing and the fourth wrote a broken word. It is the worst
 * family of failures in this panel, because they leave no trace in any log.
 *
 *   1. "Add All Gam"       — a singularization by regular expression.
 *   2. "New Game"          — linked to the kon's screen and that was it.
 *   3. Create collection   — sent `name`; the column is called `title`.
 *   4. "Export"            — a mute `return` when the table is empty.
 *
 * All four look the same from the outside —"it doesn't work"— and have four
 * different causes in four different layers.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..", "..");
/**
 * Since the panel was rebuilt on tallao (5c89d2e) the old `DataExplorer.svelte` is gone:
 * a kon's page is `GrimoirePage.svelte` and its table is `ListView.svelte`. The four
 * failures below are checked where that code lives now.
 */
const KON_PAGE = join(
  ROOT,
  "packages",
  "admin",
  "src",
  "lib",
  "components",
  "admin",
  "GrimoirePage.svelte"
);
const LIST_VIEW = join(
  ROOT,
  "packages",
  "admin",
  "src",
  "lib",
  "components",
  "list",
  "ListView.svelte"
);

describe("the add button's label", () => {
  const konPage = readFileSync(KON_PAGE, "utf-8");
  const singularLine = () => {
    const i = konPage.indexOf("singular:");
    return konPage.slice(i, konPage.indexOf("apiEndpoint:", i));
  };

  it("the singular is not invented by trimming letters", () => {
    /**
     * The rule was `title.replace(/e?s$/i, "")`. With "Posts" → "Post" it
     * got it right, and that is why it survived. With the first view in English:
     *
     *     "All Games".replace(/e?s$/i, "")  →  "All Gam"
     *
     * A rule that is right sometimes is worse than one that always fails: nobody
     * reviews it until a broken word shows up on screen. The rebuilt panel brought it
     * back as `tableLabel.replace(/s$/, "")`.
     */
    expect(singularLine().length, "the list source's `singular` was not found").toBeGreaterThan(0);

    expect(
      /\.replace\(\/[^/]*s\$/.test(singularLine()),
      "the button's name cannot come from trimming letters off a label. Use what the " +
        "kon declares, or `singularOf`, which leaves alone what it cannot singularize safely."
    ).toBe(false);
  });

  it("the name comes from what the kon declares", () => {
    expect(singularLine()).toContain("singularName");
  });
});

describe("«Export» says something", () => {
  const list = readFileSync(LIST_VIEW, "utf-8");

  it("it does not return silently", () => {
    /**
     * It was `if (data.length === 0) return;`. It was pressed, nothing happened, no
     * message appeared and no file was downloaded — indistinguishable
     * from a broken button. Export now acts on the selected rows and always reports.
     */
    const body = list.slice(
      list.indexOf("function exportRows"),
      list.indexOf("async function runBulk")
    );

    expect(body.length, "`exportRows` was not found").toBeGreaterThan(0);
    expect(
      /^\s*return;/m.test(body),
      "a bare `return` leaves the user not knowing whether the button failed or there " +
        "was nothing. They have to be told."
    ).toBe(false);
    expect(body).toContain("toast");
  });
});

// «New Game» lives in kon-games' own element view since 2026-12-07 (its link to
// `/g/kon-games?create=1` is pinned in kitsuden-kons). What stays here is the panel's half:
// the kon page opens the create form from that parameter.
describe("«?create=1» opens the form", () => {
  const konPage = readFileSync(KON_PAGE, "utf-8");

  it("the kon's page handles that parameter and does not repeat it", () => {
    expect(konPage).toContain('searchParams.get("create")');

    /**
     * And the URL is replaced: otherwise reloading or going back reopens the
     * form over and over.
     */
    const handler = konPage.slice(konPage.indexOf('searchParams.get("create")'));
    expect(
      /goto\(`\$\{viewBase\}\/new`, \{ replace: true \}\)/.test(handler.slice(0, 200)),
      "the parameter has to go to the create form replacing the URL."
    ).toBe(true);
  });
});
