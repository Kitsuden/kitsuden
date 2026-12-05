/**
 * A kon's element view is told the panel's language. The panel never passes `locale`, and the
 * default used to be "es": every view heard "es" in an English panel.
 */
import { render, waitFor } from "@testing-library/svelte";
import { afterEach, describe, expect, it, vi } from "vitest";

import { setLocale } from "$lib/i18n";

vi.mock("$lib/custom-view-loader", () => ({
  customViewLoader: () => ({ load: async () => ({ tag: "test-view" }) }),
}));

import CustomViewHost from "./CustomViewHost.svelte";

vi.setConfig({ testTimeout: 60_000 });

const descriptor = { konId: "kon-test", element: "test-view", src: "admin/test-view.js" };

function mountedContext(container: HTMLElement) {
  const el = container.querySelector("test-view") as
    (HTMLElement & { context?: { locale?: string } }) | null;
  return el?.context;
}

describe("CustomViewHost", () => {
  afterEach(() => setLocale("en", { reload: false }));

  for (const language of ["en", "es"] as const) {
    it(`tells the view the panel's language (${language})`, async () => {
      setLocale(language, { reload: false });
      const { container } = render(CustomViewHost, {
        descriptor: descriptor as never,
        viewId: "test",
      });
      await waitFor(() => expect(mountedContext(container)).toBeTruthy());
      expect(mountedContext(container)!.locale).toBe(language);
    });
  }

  it("still takes a language it is given", async () => {
    setLocale("en", { reload: false });
    const { container } = render(CustomViewHost, {
      descriptor: descriptor as never,
      viewId: "test",
      locale: "es",
    });
    await waitFor(() => expect(mountedContext(container)).toBeTruthy());
    expect(mountedContext(container)!.locale).toBe("es");
  });
});
