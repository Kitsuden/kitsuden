/** What an edit sends ($lib/list/record-load.ts). */
import { describe, expect, it } from "vitest";

import { changedValues, fieldErrorsOf } from "./record-load";

describe("changedValues", () => {
  const initial = { name: "Alpha", power: 1, ownerId: "u1" };

  it("a record stored whole keeps the keys the form does not show (the entry's owner)", () => {
    // The form only has name and power; the dataset's owner rule reads data.ownerId.
    expect(changedValues({ name: "Alpha", power: 10 }, initial, true)).toEqual({
      name: "Alpha",
      power: 10,
      ownerId: "u1",
    });
  });

  it("otherwise only what changed", () => {
    expect(changedValues({ name: "Alpha", power: 10 }, initial)).toEqual({ power: 10 });
    expect(changedValues({ name: "Alpha" }, initial)).toEqual({});
  });
});

describe("fieldErrorsOf", () => {
  it("reads the API's field errors, as an object or a list of issues", () => {
    expect(fieldErrorsOf({ body: { errors: { name: ["required"] } } })).toEqual({
      name: "required",
    });
    expect(
      fieldErrorsOf({ body: { issues: [{ path: ["data", "power"], message: "bad" }] } })
    ).toEqual({
      "data.power": "bad",
    });
    expect(fieldErrorsOf(new Error("x"))).toEqual({});
  });
});
