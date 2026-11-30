/**
 * `<kitsuden-list>`: the core's list inside a kon's own view (a Web Component with its own
 * Shadow DOM). It draws in a shadow root of its own, with the panel's styles copied in, and
 * links each row to the record page of the kon's grid view.
 */
import { waitFor } from "@testing-library/svelte";
import { afterEach, describe, expect, it, vi } from "vitest";

import { setLocale } from "$lib/i18n";

import { defineKonElements } from "./kon-elements";

vi.setConfig({ testTimeout: 60_000 });

vi.mock("$lib/grimoire-loader", () => ({
  getGrimoireConfig: async () => ({
    id: "kon-broadcast",
    name: "Broadcast",
    tables: [{ name: "broadcast_games", label: "Games" }],
    views: [{ id: "games", type: "grid", title: "Games", table: "broadcast_games" }],
    defaultView: "games",
  }),
}));
vi.mock("$lib/list/source", async (importOriginal) => {
  const real = await importOriginal<typeof import("$lib/list/source")>();
  return {
    ...real,
    explorerSource: async () =>
      real.memorySource({
        id: "kon-broadcast:games",
        label: "Games",
        singular: "Game",
        titleField: "name",
        fields: [{ key: "name", label: "Name", kind: "text" }] as never,
        rows: async () => [
          { id: "g1", name: "Final, game 1" },
          { id: "g2", name: "Final, game 2" },
        ],
      }),
  };
});

afterEach(() => {
  document.body.innerHTML = "";
  setLocale("en", { reload: false });
});

describe("<kitsuden-list>", () => {
  it("is defined once and draws the kon's table inside a kon's own Shadow DOM", async () => {
    const style = document.createElement("style");
    style.textContent = ".ta-datatable { display: block }";
    document.head.append(style);

    defineKonElements();
    defineKonElements();
    expect(customElements.get("kitsuden-list")).toBeTruthy();

    // A kon's view, as CustomViewHost mounts it: a host with a shadow root.
    const host = document.createElement("div");
    document.body.append(host);
    const view = host.attachShadow({ mode: "open" });
    const list = document.createElement("kitsuden-list");
    list.setAttribute("kon", "kon-broadcast");
    list.setAttribute("table", "broadcast_games");
    view.append(list);

    const root = list.shadowRoot!;
    expect(root).toBeTruthy();
    expect(
      [...root.querySelectorAll("style")].some((s) => s.textContent?.includes("ta-datatable"))
    ).toBe(true);
    await waitFor(() => expect(root.querySelectorAll("a.ta-datatable-link").length).toBe(2));
    const first = root.querySelector("a.ta-datatable-link")!;
    expect(first.textContent).toContain("Final, game 1");
    expect(first.getAttribute("href")).toBe("/g/kon-broadcast/games/g1");
  });
});
