/**
 * The kon catalog: what each card says before anything is downloaded, the filters, the review's
 * summary, and what stays on screen after an install.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setLocale } from "$lib/i18n";

import KonCatalog from "./KonCatalog.svelte";

vi.setConfig({ testTimeout: 60_000 });

const get = vi.fn();
const post = vi.fn();
vi.mock("$lib/api", () => ({
  api: {
    get: (...a: unknown[]) => get(...a),
    post: (...a: unknown[]) => post(...a),
    delete: vi.fn(),
  },
}));

const kon = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  name: id.replace("kon-", "Kon "),
  category: "content",
  maturity: "stable",
  icon: null,
  keywords: [],
  brings: [],
  panel: { status: "now", reason: null, missing: [] },
  installedFrom: null,
  description: `About ${id}`,
  latest: "1.0.0",
  versions: 1,
  publisher: "Acme",
  license: "MIT",
  installed: null,
  advisories: 0,
  ...over,
});

const KONS = [
  kon("kon-pages"),
  kon("kon-sheets", {
    category: "business",
    keywords: ["excel"],
    panel: { status: "needs_image", reason: "x", missing: ["exceljs@^4.4.0"] },
  }),
  kon("kon-inbox", {
    maturity: "beta",
    brings: ["kon-base"],
    panel: { status: "restart", reason: "names", missing: [] },
  }),
  kon("kon-notes", { installed: "1.0.0", installedFrom: "file" }),
];

const PLAN = {
  id: "p1",
  root: "kon-inbox@1.0.0",
  kons: [
    {
      id: "kon-inbox",
      version: "1.0.0",
      direct: true,
      description: null,
      publisher: "Acme",
      keyId: "k",
      license: "MIT",
      repository: null,
      sha256: "0".repeat(64),
      provenance: null,
      mount: "/api/inbox",
      migrations: [],
      tables: ["inbox_items"],
      npm: [],
      diffText: ["+ scopes inbox:read"],
      permissions: {
        scopes: ["inbox:read"],
        hosts: ["api.example.com"],
        sensitive: ["wipe-inbox"],
      },
      warnings: [],
      problems: [],
      activation: "restart",
      restartReason: "names",
    },
  ],
  installable: true,
  requiresRestart: true,
  problems: [],
  issues: [],
  warnings: [],
  accept: { "kon-inbox": "0".repeat(64) },
  expiresAt: "2099-01-01T00:00:00.000Z",
};

beforeEach(() => {
  setLocale("en", { reload: false });
  get.mockImplementation(async (path: string) => {
    if (path === "/kon-registry") return { configured: true, url: "https://r.example/index.json" };
    if (path === "/kon-registry/installed") return { kons: [], revoked: [] };
    if (path.startsWith("/kon-registry/kons")) return { kons: KONS };
    return {};
  });
});
afterEach(() => {
  get.mockReset();
  post.mockReset();
});

const cards = () => screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent?.trim());

describe("KonCatalog", () => {
  it("says on the card what installs from here and what does not", async () => {
    render(KonCatalog);
    await screen.findByText("Kon pages");
    expect(screen.getByText(/exceljs@\^4\.4\.0/)).toBeTruthy();
    expect(screen.getByText("Starts answering after the next restart")).toBeTruthy();
    expect(screen.getByText("Also installs kon-base")).toBeTruthy();
    // Installed by the CLI: no button to install it again.
    expect(screen.queryByRole("button", { name: "Review Kon notes" })).toBeNull();
  });

  it("filters by words, category and what can be installed, without asking the server", async () => {
    render(KonCatalog);
    await screen.findByText("Kon pages");
    const calls = get.mock.calls.length;
    await fireEvent.input(screen.getByRole("searchbox"), { target: { value: "excel" } });
    expect(cards()).toEqual(["Kon sheets"]);
    await fireEvent.input(screen.getByRole("searchbox"), { target: { value: "" } });
    await fireEvent.change(screen.getByLabelText("Availability"), { target: { value: "ready" } });
    expect(cards()).toEqual(["Kon pages", "Kon inbox"]);
    await fireEvent.change(screen.getByLabelText("Category"), { target: { value: "business" } });
    await fireEvent.click(await screen.findByRole("button", { name: "Clear filters" }));
    expect(cards()).toHaveLength(4);
    expect(get.mock.calls.length).toBe(calls);
  });

  it("reviews in plain words, installs the reviewed hashes and keeps the next steps", async () => {
    post.mockImplementation(async (path: string) =>
      path === "/kon-registry/plans"
        ? PLAN
        : {
            kons: [
              {
                id: "kon-inbox",
                version: "1.0.0",
                mounted: false,
                enabled: true,
                waitsForRestart: true,
                next: {
                  guide: "/llms.txt?kon=inbox",
                  scopes: ["inbox:read"],
                  settings: ["signature"],
                  repository: null,
                },
              },
            ],
            requiresRestart: true,
          }
    );
    render(KonCatalog);
    await fireEvent.click(await screen.findByRole("button", { name: "Review Kon inbox" }));
    await screen.findByText("Answers at /api/inbox");
    expect(screen.getByText("Says it connects to api.example.com")).toBeTruthy();
    expect(screen.getByText("wipe-inbox")).toBeTruthy();
    await fireEvent.click(screen.getByRole("button", { name: "Install" }));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith("/kon-registry/plans/p1/install", { accept: PLAN.accept })
    );
    await screen.findByText("kon-inbox@1.0.0 is installed and starts at the next restart");
    expect(screen.getByText("Fill in its settings in Kons: signature")).toBeTruthy();
    expect(screen.getByText("/llms.txt?kon=inbox")).toBeTruthy();
  });
});
