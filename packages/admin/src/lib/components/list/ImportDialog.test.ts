/**
 * The import of an empty list: a CSV read in the browser, its columns matched to the
 * form's fields, one record created per row through the list's source, and the rows the
 * API refused reported with their line.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/svelte";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { setLocale } from "$lib/i18n";
import type { RecordSource, Row } from "$lib/list/source";

import ImportDialog from "./ImportDialog.svelte";

vi.setConfig({ testTimeout: 60_000 });

const field = (key: string, label: string, type = "text", isRequired = false) =>
  ({ id: key, key, label, type, order: 0, isRequired, isUnique: false, hidden: false }) as never;

function source(create: (values: Row) => Promise<Row>): RecordSource {
  return {
    id: "test",
    label: "Games",
    singular: "Game",
    fields: [],
    formFields: [field("title", "Title", "text", true), field("score", "Score", "number")],
    titleField: "title",
    searchable: false,
    dateFilters: false,
    rowId: (r) => String(r.id),
    title: (r) => String(r.title ?? ""),
    value: (r, k) => r[k],
    list: async () => ({ rows: [], total: 0 }),
    get: async () => null,
    create,
    update: async (_id, v) => v,
    remove: async () => {},
    formValues: (r) => r,
    apiPath: () => "/api/explorer/games",
    about: () => ({}),
  };
}

async function choose(csv: string) {
  const input = document.querySelector('input[type="file"]') as HTMLInputElement;
  const file = new File([csv], "games.csv", { type: "text/csv" });
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  await fireEvent.change(input);
}

beforeEach(() => setLocale("en", { reload: false }));

describe("ImportDialog", () => {
  it("matches the columns, creates one record per row and says how many", async () => {
    const create = vi.fn(async (v: Row) => ({ id: "x", ...v }));
    const onImported = vi.fn();
    render(ImportDialog, { props: { open: true, source: source(create), onImported } });
    await choose("Title;Score;Notes\nDawnwalker;8,5;x\nAniimo;;y\n");
    expect(await screen.findByText(/2 rows · 2 of 3 columns go to a field/)).toBeTruthy();
    await fireEvent.click(screen.getByRole("button", { name: "Import 2 rows" }));
    await waitFor(() => expect(onImported).toHaveBeenCalledWith(2));
    expect(create.mock.calls.map((c) => c[0])).toEqual([
      { title: "Dawnwalker", score: 8.5 },
      { title: "Aniimo" },
    ]);
    expect(await screen.findByText("2 imported")).toBeTruthy();
  });

  it("lists the rows the API refused, by line", async () => {
    const create = vi.fn(async (v: Row) => {
      if (v.title === "Bad") throw new Error("slug already exists");
      return v;
    });
    render(ImportDialog, { props: { open: true, source: source(create) } });
    await choose("Title\nGood\nBad\n");
    await fireEvent.click(await screen.findByRole("button", { name: "Import 2 rows" }));
    expect(await screen.findByText("1 imported")).toBeTruthy();
    expect(screen.getByText("Line 3: slug already exists")).toBeTruthy();
  });

  it("will not import while a required field has no column", async () => {
    const create = vi.fn();
    render(ImportDialog, { props: { open: true, source: source(create) } });
    await choose("Score\n1\n");
    expect(await screen.findByText(/Required fields with no column: Title/)).toBeTruthy();
    expect((screen.getByRole("button", { name: /^Import/ }) as HTMLButtonElement).disabled).toBe(
      true
    );
    expect(create).not.toHaveBeenCalled();
  });
});
