/**
 * The kanban of a kon table: every column of the field's enum, facts on each card, and
 * moving a card from its menu (saved at once, undone when the API refuses).
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/svelte";
import { afterEach, describe, expect, it, vi } from "vitest";

// jsdom has no popover: an open menu counts as hidden, so the menu items are found with
// `hidden: true`.

import { setLocale } from "$lib/i18n";
import type { KanbanView } from "$lib/types/admin";

import KanbanBoard from "./KanbanBoard.svelte";

vi.setConfig({ testTimeout: 60_000 });

const API = import.meta.env.VITE_API_URL ?? "";
const view: KanbanView = {
  id: "kanban",
  type: "kanban",
  title: "By Status",
  table: "games",
  groupBy: "status",
};

const schema = {
  properties: {
    id: { type: "string", format: "uuid", readOnly: true },
    title: { type: "string" },
    slug: { type: "string" },
    status: { type: "string", enum: ["draft", "published", "archived"] },
    release_date: { type: "string", format: "date-time" },
    developer: { type: "string", maxLength: 255 },
    publisher: { type: "string", maxLength: 255 },
    created_at: { type: "string", format: "date-time", readOnly: true },
  },
};
const games = [
  {
    id: "g1",
    title: "Dawnwalker",
    slug: "dawnwalker",
    status: "published",
    release_date: "2026-09-03",
    developer: "Rebel Wolves",
    publisher: "Bandai",
  },
  {
    id: "g2",
    title: "Aniimo",
    slug: "aniimo",
    status: "published",
    release_date: "2026-11-01",
    developer: "Pawprint",
    publisher: "Pawprint",
  },
];

function api({ patchOk = true } = {}) {
  const calls: Array<{ url: string; method: string; body?: unknown }> = [];
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      });
    if (url.startsWith(`${API}/api/explorer/schema/json/games`)) return json(schema);
    if (method === "PATCH") return patchOk ? json({ ok: true }) : json({ error: "no" }, 403);
    if (url.startsWith(`${API}/api/explorer/games`)) return json({ data: games });
    return json({}, 404);
  }) as typeof fetch;
  return calls;
}

const column = (name: string) =>
  screen.getByRole("heading", { level: 3, name: new RegExp(`^${name}`) }).closest("section")!;

afterEach(() => {
  setLocale("en");
  vi.restoreAllMocks();
});

describe("KanbanBoard", () => {
  it("shows every value of the enum as a column, even empty, with whole labels", async () => {
    api();
    render(KanbanBoard, { props: { view } });
    await screen.findByText("Dawnwalker");
    const heads = screen
      .getAllByRole("heading", { level: 3 })
      .map((h) => h.textContent?.replace(/\s+/g, " ").trim());
    expect(heads).toEqual(["Draft 0 cards", "Published 2 cards", "Archived 0 cards"]);
    expect(within(column("Draft")).getByText("Nothing here")).toBeTruthy();
  });

  it("puts a date and two short facts on each card, the day as written", async () => {
    api();
    render(KanbanBoard, { props: { view } });
    await screen.findByText("Dawnwalker");
    const card = screen.getByText("Dawnwalker").closest("li")!;
    const facts = [...card.querySelectorAll("dt")].map((dt) => dt.textContent);
    expect(facts).toEqual(["Release date", "Developer", "Publisher"]);
    expect(within(card).getByText("Sep 3, 2026")).toBeTruthy();
    expect(within(card).getByText("Rebel Wolves")).toBeTruthy();
  });

  it("moves a card from its menu and saves the new status", async () => {
    const calls = api();
    render(KanbanBoard, { props: { view } });
    await screen.findByText("Dawnwalker");
    await fireEvent.click(screen.getByRole("button", { name: "Actions: Dawnwalker" }));
    await fireEvent.click(
      await screen.findByRole("menuitem", { name: "Move to Archived", hidden: true })
    );
    await waitFor(() => expect(within(column("Archived")).getByText("Dawnwalker")).toBeTruthy());
    const patch = calls.find((c) => c.method === "PATCH");
    expect(patch).toMatchObject({
      url: `${API}/api/explorer/games/g1`,
      body: { status: "archived" },
    });
  });

  it("puts the card back when the API refuses the move", async () => {
    api({ patchOk: false });
    render(KanbanBoard, { props: { view } });
    await screen.findByText("Dawnwalker");
    await fireEvent.click(screen.getByRole("button", { name: "Actions: Dawnwalker" }));
    await fireEvent.click(
      await screen.findByRole("menuitem", { name: "Move to Draft", hidden: true })
    );
    await waitFor(() => expect(within(column("Published")).getByText("Dawnwalker")).toBeTruthy());
    expect(within(column("Draft")).queryByText("Dawnwalker")).toBeNull();
  });
});
