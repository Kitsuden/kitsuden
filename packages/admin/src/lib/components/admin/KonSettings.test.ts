/**
 * A kon's settings form: fields from its schema, where each value comes from, saving only
 * what changed, the API's field errors and the "not running yet" notice.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setLocale } from "$lib/i18n";
import type { KonConfigReport } from "$lib/kon-settings";

import KonSettings from "./KonSettings.svelte";

vi.setConfig({ testTimeout: 60_000 });

const get = vi.fn();
const put = vi.fn();
vi.mock("$lib/api", () => ({
  api: { get: (...a: unknown[]) => get(...a), put: (...a: unknown[]) => put(...a) },
}));

const report = (over: Partial<KonConfigReport> = {}): KonConfigReport => ({
  kon: "kon-broadcast",
  name: "Broadcast",
  fields: [
    {
      key: "enableGames",
      type: "boolean",
      label: "Games within a match",
      description: "Store each game separately.",
      default: false,
      options: null,
      min: null,
      max: null,
    },
    {
      key: "gameProfile",
      type: "string",
      label: "Game profile",
      description: null,
      default: "1v1",
      options: null,
      min: null,
      max: null,
    },
  ],
  grimoire: { gameProfile: "lol" },
  saved: {},
  effective: { gameProfile: "lol" },
  running: { gameProfile: "lol" },
  pendingRestart: false,
  ...over,
});

beforeEach(() => setLocale("en", { reload: false }));
afterEach(() => {
  get.mockReset();
  put.mockReset();
});

describe("KonSettings", () => {
  it("draws a field per setting, with where its value comes from", async () => {
    get.mockResolvedValue(report());
    render(KonSettings, { props: { konId: "kon-broadcast" } });
    expect(await screen.findByText("Games within a match")).toBeTruthy();
    expect(screen.getByText("Store each game separately.")).toBeTruthy();
    expect((screen.getByLabelText("Game profile") as HTMLInputElement).value).toBe("lol");
    expect(screen.getByText("From the grimoire")).toBeTruthy();
    expect(screen.getByText("Default")).toBeTruthy();
    expect(get).toHaveBeenCalledWith("/api/admin/kon-config/kon-broadcast");
  });

  it("saves only what changed and says it applies after a restart", async () => {
    get.mockResolvedValue(report());
    put.mockResolvedValue(
      report({
        saved: { enableGames: true },
        effective: { gameProfile: "lol", enableGames: true },
        pendingRestart: true,
      })
    );
    render(KonSettings, { props: { konId: "kon-broadcast" } });
    await fireEvent.click(await screen.findByRole("switch", { name: "Games within a match" }));
    await fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(put).toHaveBeenCalledWith("/api/admin/kon-config/kon-broadcast", {
        values: { enableGames: true },
      })
    );
    expect(await screen.findByText("Saved, not running yet")).toBeTruthy();
    expect(screen.getByText("Set here")).toBeTruthy();
  });

  it("shows the API's error under the field", async () => {
    get.mockResolvedValue(report());
    put.mockRejectedValue(
      Object.assign(new Error("Some settings are not valid"), {
        body: { errors: { gameProfile: "At most 2000 characters." } },
      })
    );
    render(KonSettings, { props: { konId: "kon-broadcast" } });
    const input = (await screen.findByLabelText("Game profile")) as HTMLInputElement;
    await fireEvent.input(input, { target: { value: "x".repeat(10) } });
    await fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("At most 2000 characters.")).toBeTruthy();
  });

  it("a kon with no settings says so", async () => {
    get.mockResolvedValue(report({ fields: [] }));
    render(KonSettings, { props: { konId: "kon-broadcast" } });
    expect(await screen.findByText("No settings")).toBeTruthy();
  });
});
