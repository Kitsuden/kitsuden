/** Reading a CSV for the import of a list ($lib/list/csv.ts). */
import { describe, expect, it } from "vitest";

import { csvMapping, csvRecords, parseCsv, toCsv, type ImportField } from "./csv";

const fields: ImportField[] = [
  { key: "name", label: "Nombre", type: "text", required: true },
  { key: "rarity", label: "Rareza", type: "select" },
  { key: "power", label: "Power", type: "number" },
  { key: "featured", label: "Featured", type: "boolean" },
  { key: "tags", label: "Tags", type: "multiselect" },
];

describe("parseCsv", () => {
  it("reads quotes, doubled quotes, line breaks inside quotes and CRLF", () => {
    const text =
      '\uFEFFname,notes\r\n"Yelmo, redentor","dice ""hola""\notra línea"\r\nCorona,\r\n\r\n';
    expect(parseCsv(text)).toEqual([
      ["name", "notes"],
      ["Yelmo, redentor", 'dice "hola"\notra línea'],
      ["Corona", ""],
    ]);
  });

  it("takes `;` when the header uses it (a spreadsheet in a Spanish locale)", () => {
    expect(parseCsv("Nombre;Power\nYelmo;1,5")).toEqual([
      ["Nombre", "Power"],
      ["Yelmo", "1,5"],
    ]);
  });

  it("reads back what the export writes", () => {
    const text = toCsv(["name", "formula"], [["a, b", "=SUM(1)"]]);
    expect(parseCsv(text)).toEqual([
      ["name", "formula"],
      ["a, b", "'=SUM(1)"],
    ]);
  });
});

describe("csvMapping", () => {
  it("matches columns by key or label, ignoring case, accents and spacing; once each", () => {
    expect(csvMapping(["NOMBRE", "rareza", "Power ", "Unknown", "name"], fields)).toEqual([
      "name",
      "rarity",
      "power",
      null,
      null,
    ]);
  });
});

describe("csvRecords", () => {
  it("converts each cell by its field's type and keeps the row number", () => {
    const rows = parseCsv(
      "Nombre;Power;Featured;Tags;Rareza\nYelmo;1,5;sí;a| b|c;Épico\nCorona;;no;;\n"
    );
    const r = csvRecords(rows, csvMapping(rows[0]!, fields), fields);
    expect(r.errors).toEqual([]);
    expect(r.records).toEqual([
      {
        line: 2,
        values: {
          name: "Yelmo",
          power: 1.5,
          featured: true,
          tags: ["a", "b", "c"],
          rarity: "Épico",
        },
      },
      { line: 3, values: { name: "Corona", featured: false } },
    ]);
  });

  it("reports the rows it cannot read, with what is wrong", () => {
    const rows = parseCsv("name,power,featured\n,abc,maybe\nOk,2,yes");
    const r = csvRecords(rows, csvMapping(rows[0]!, fields), fields);
    expect(r.records).toEqual([{ line: 3, values: { name: "Ok", power: 2, featured: true } }]);
    expect(r.errors).toEqual([
      {
        line: 2,
        message: "Power: not a number; Featured: not yes or no; Nombre: required",
      },
    ]);
  });

  it("takes the formula guard back off", () => {
    const rows = parseCsv("name\n'=SUM(1)");
    expect(csvRecords(rows, ["name"], fields).records[0]!.values).toEqual({ name: "=SUM(1)" });
  });
});
