/**
 * The list's side panel: a record read and edited without leaving the list. Saving sends
 * only what changed; moving to another record with unsaved changes asks first.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setLocale } from "$lib/i18n";
import type { RecordSource, Row } from "$lib/list/source";

import RecordPanel from "./RecordPanel.svelte";

vi.setConfig({ testTimeout: 60_000 });

const ask = vi.fn(async () => true);
vi.mock("$lib/confirm.svelte", () => ({ confirmDialog: (...a: unknown[]) => ask(...(a as [])) }));
vi.mock("$lib/auth.svelte", () => ({ isStaff: () => false, isAdmin: () => false }));

const field = (key: string, label: string) =>
  ({
    id: key,
    key,
    label,
    type: "text",
    order: 0,
    isRequired: false,
    isUnique: false,
    hidden: false,
  }) as never;

function source(
  update = vi.fn(async (_id: string, values: Row) => ({ id: "a", ...values }))
): RecordSource {
  const rows: Row[] = [
    { id: "a", title: "Alpha", developer: "Studio A" },
    { id: "b", title: "Beta", developer: "Studio B" },
  ];
  return {
    id: "test",
    label: "Games",
    singular: "Game",
    fields: [],
    formFields: [field("title", "Title"), field("developer", "Developer")],
    titleField: "title",
    searchable: false,
    dateFilters: false,
    rowId: (r) => String(r.id),
    title: (r) => String(r.title ?? ""),
    value: (r, k) => r[k],
    list: async () => ({ rows, total: rows.length }),
    get: async (id) => rows.find((r) => r.id === id) ?? null,
    create: async (v) => v,
    update,
    remove: async () => {},
    formValues: (r) => ({ title: r.title, developer: r.developer }),
    apiPath: (id) => `/api/explorer/games/${id ?? ""}`,
    about: () => ({}),
  };
}

beforeEach(() => setLocale("en", { reload: false }));
afterEach(() => ask.mockReset().mockImplementation(async () => true));

describe("RecordPanel", () => {
  it("shows the record and its place in the list", async () => {
    render(RecordPanel, {
      props: { source: source(), id: "a", ids: ["a", "b"], onNavigate: () => {} },
    });
    expect(await screen.findByDisplayValue("Alpha")).toBeTruthy();
    expect(screen.getByText(/1 of 2 in the list/)).toBeTruthy();
    expect(
      (screen.getByRole("button", { name: "Previous record" }) as HTMLButtonElement).disabled
    ).toBe(true);
  });

  it("saves only the field that changed, then tells the list", async () => {
    const update = vi.fn(async (_id: string, values: Row) => ({
      id: "a",
      title: "Alpha",
      developer: "Studio A",
      ...values,
    }));
    const onSaved = vi.fn();
    render(RecordPanel, {
      props: { source: source(update), id: "a", ids: ["a", "b"], onNavigate: () => {}, onSaved },
    });
    const title = (await screen.findByDisplayValue("Alpha")) as HTMLInputElement;
    await fireEvent.input(title, { target: { value: "Alpha II" } });
    expect(await screen.findByText("Unsaved changes")).toBeTruthy();
    await fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(update).toHaveBeenCalledWith("a", { title: "Alpha II" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
  });

  it("asks before leaving unsaved changes for the next record, and stays when told no", async () => {
    const onNavigate = vi.fn();
    ask.mockImplementation(async () => false);
    render(RecordPanel, {
      props: { source: source(), id: "a", ids: ["a", "b"], onNavigate },
    });
    const title = (await screen.findByDisplayValue("Alpha")) as HTMLInputElement;
    await fireEvent.input(title, { target: { value: "Changed" } });
    await screen.findByText("Unsaved changes");
    await fireEvent.click(screen.getByRole("button", { name: "Next record" }));
    await waitFor(() => expect(ask).toHaveBeenCalledOnce());
    expect(onNavigate).not.toHaveBeenCalled();
    ask.mockImplementation(async () => true);
    await fireEvent.click(screen.getByRole("button", { name: "Next record" }));
    await waitFor(() => expect(onNavigate).toHaveBeenCalledWith("b"));
  });

  it("moves with the toolbar without asking when nothing changed", async () => {
    const onNavigate = vi.fn();
    render(RecordPanel, {
      props: { source: source(), id: "a", ids: ["a", "b"], onNavigate },
    });
    await screen.findByDisplayValue("Alpha");
    await fireEvent.click(screen.getByRole("button", { name: "Next record" }));
    await waitFor(() => expect(onNavigate).toHaveBeenCalledWith("b"));
    expect(ask).not.toHaveBeenCalled();
  });
});
