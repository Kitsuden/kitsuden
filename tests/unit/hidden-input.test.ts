/**
 * `kitsuden createadmin` reads the password in raw mode (apps/api/scripts/lib/hidden-input.ts):
 * readline's line refresh used to print what had been typed after a Backspace or an arrow key.
 */
import { describe, expect, it } from "vitest";

import { typeKeys } from "../../apps/api/scripts/lib/hidden-input";

describe("typeKeys", () => {
  it("adds what is typed and ends on Enter", () => {
    expect(typeKeys("", "secret")).toEqual({ value: "secret", state: "typing" });
    expect(typeKeys("sec", "ret\r")).toEqual({ value: "secret", state: "done" });
    expect(typeKeys("secret", "\n")).toEqual({ value: "secret", state: "done" });
  });

  it("Backspace removes one character, Ctrl+U the whole line", () => {
    expect(typeKeys("secret", "\u007f\u007f")).toEqual({ value: "secr", state: "typing" });
    expect(typeKeys("ñandú🦊", "\b")).toEqual({ value: "ñandú", state: "typing" });
    expect(typeKeys("secret", "\u0015new")).toEqual({ value: "new", state: "typing" });
    expect(typeKeys("", "\u007f")).toEqual({ value: "", state: "typing" });
  });

  it("ignores arrow keys and other control characters", () => {
    expect(typeKeys("abc", "\u001b[D")).toEqual({ value: "abc", state: "typing" });
    expect(typeKeys("abc", "\t\u0001d")).toEqual({ value: "abcd", state: "typing" });
  });

  it("Ctrl+C cancels and forgets what was typed", () => {
    expect(typeKeys("secret", "\u0003")).toEqual({ value: "", state: "cancelled" });
  });

  it("a pasted line ends at its newline", () => {
    expect(typeKeys("", "pasted-password\r\nrest")).toEqual({
      value: "pasted-password",
      state: "done",
    });
  });
});
