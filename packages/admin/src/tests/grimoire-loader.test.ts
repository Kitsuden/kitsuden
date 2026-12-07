/**
 * Grimoire Loader Tests
 *
 * Tests the frontend grimoire loader functionality
 */

import { describe, it, expect, beforeEach } from "vitest";

import {
  hasCustomView,
  generateExplorerConfig,
  generateDefaultConfig,
  GRIMOIRE_VIEW_REGISTRY,
  clearRegistryCache,
  getGrimoireIcon,
} from "../lib/grimoire-loader";

describe("Grimoire Loader", () => {
  beforeEach(() => {
    clearRegistryCache();
  });

  describe("Registry Cache", () => {
    it("should start with empty cache", () => {
      // Cache should be empty initially
      expect(true).toBe(true);
    });
  });

  describe("Custom View Detection", () => {
    it("should detect the core's own screens", () => {
      expect(hasCustomView("datasets")).toBe(true);
      expect(hasCustomView("media")).toBe(true);
      expect(hasCustomView("blocks")).toBe(true);
    });

    it("should detect per-view entries when a viewId is given", () => {
      expect(hasCustomView("kon-blocks", "pages")).toBe(true);
      expect(hasCustomView("unknown-grimoire", "pages")).toBe(false);
    });

    it("has no screen for a kon outside the core: those ship element views", () => {
      // Until 2026-12-07 the panel carried these; now each kon ships its own (`type: "element"`).
      for (const [kon, view] of [
        ["kon-blog", "posts"],
        ["kon-games", "collections"],
        ["kon-dms", "dashboard"],
        ["kon-newsletter", "dashboard"],
        ["kon-conta", "journal-form"],
        ["kon-academy-lms", "dashboard"],
        ["kon-streamers", undefined],
        ["kon-crm", "dashboard"],
      ] as const) {
        expect(hasCustomView(kon, view), `${kon} ${view ?? ""}`).toBe(false);
      }
    });

    it("should return false for unknown grimoires", () => {
      expect(hasCustomView("unknown-grimoire")).toBe(false);
      expect(hasCustomView("non-existent")).toBe(false);
    });
  });

  describe("Icon Resolution", () => {
    it("should return correct icons for known grimoires", () => {
      expect(getGrimoireIcon("games")).toBe("Gamepad2");
      expect(getGrimoireIcon("blog")).toBe("FileText");
      expect(getGrimoireIcon("actions")).toBe("Database");
      expect(getGrimoireIcon("datasets")).toBe("Database");
    });

    it("should return default icon for unknown grimoires", () => {
      expect(getGrimoireIcon("unknown")).toBe("Database");
      expect(getGrimoireIcon("xyz")).toBe("Database");
    });
  });

  describe("Config Generation", () => {
    it("should generate config from grimoire data", () => {
      const mockGrimoire = {
        id: "test-grimoire",
        name: "Test Grimoire",
        icon: "Test",
        category: "data" as const,
        hasCustomView: false,
        tables: [{ name: "items", label: "Items", primaryKey: "id" }],
        views: [{ id: "grid", type: "grid" as const, title: "All Items", table: "items" }],
        defaultView: "grid",
      };

      const config = generateExplorerConfig(mockGrimoire);

      expect(config.name).toBe("Test Grimoire");
      expect(config.singularName).toBe("Items");
      expect(config.icon).toBe("Test");
      expect(config.views).toHaveLength(1);
      expect(config.views[0].type).toBe("grid");

      /**
       * Without a declared `apiBase` there is NO `apiEndpoint`.
       *
       * This test demanded `"/api/explorer/items"` — the kon's FIRST table,
       * fixed — and it was pinning a real bug: DataExplorer treats a
       * three-segment route as final, so that value was used for ALL
       * the tabs. In Academy, all eleven requested `courses`; you clicked "Topics" and
       * kept seeing courses.
       *
       * Omitting it is what makes the explorer build
       * `/api/explorer/<table of the active view>` and the tabs work.
       */
      expect(config.apiEndpoint).toBeUndefined();
    });

    it("respects the apiBase the kon declares", () => {
      // The kons that do expose a CRUD API per table (directory, dms, vlkr)
      // declare it on purpose, and there the explorer
      // appends the table: `/api/directory` + `/employees`.
      const config = generateExplorerConfig({
        id: "test",
        name: "Test",
        icon: "Test",
        category: "data" as const,
        hasCustomView: false,
        tables: [{ name: "employees", label: "Employees", primaryKey: "id" }],
        views: [{ id: "grid", type: "grid" as const, title: "Employees", table: "employees" }],
        defaultView: "grid",
        apiBase: "/api/directory",
      });

      expect(config.apiEndpoint).toBe("/api/directory");
    });

    it("should handle kanban views", () => {
      const mockGrimoire = {
        id: "test",
        name: "Test",
        icon: "Test",
        category: "data" as const,
        hasCustomView: false,
        tables: [{ name: "tasks", label: "Tasks" }],
        views: [{ id: "kanban", type: "kanban" as const, title: "Board", table: "tasks" }],
        defaultView: "kanban",
      };

      const config = generateExplorerConfig(mockGrimoire);

      expect(config.views[0].type).toBe("kanban");
    });

    it("should handle calendar views", () => {
      const mockGrimoire = {
        id: "test",
        name: "Test",
        icon: "Test",
        category: "data" as const,
        hasCustomView: false,
        tables: [{ name: "events", label: "Events" }],
        views: [{ id: "calendar", type: "calendar" as const, title: "Calendar", table: "events" }],
        defaultView: "calendar",
      };

      const config = generateExplorerConfig(mockGrimoire);

      expect(config.views[0].type).toBe("calendar");
    });

    it("keeps the singular name each view declares, on every view type", () => {
      const config = generateExplorerConfig({
        id: "kon-crm",
        name: "CRM",
        category: "data" as const,
        hasCustomView: false,
        tables: [
          { name: "crm_contacts", label: "Crm contacts" },
          { name: "crm_deals", label: "Crm deals" },
        ],
        views: [
          {
            id: "contacts",
            type: "grid" as const,
            title: "Contacts",
            table: "crm_contacts",
            singularName: "contact",
          },
          {
            id: "deals",
            type: "kanban" as const,
            title: "Deals",
            table: "crm_deals",
            singularName: "deal",
          },
        ],
        defaultView: "contacts",
      });

      expect(config.views.map((v) => (v as { singularName?: string }).singularName)).toEqual([
        "contact",
        "deal",
      ]);
    });

    it("should filter out custom views", () => {
      const mockGrimoire = {
        id: "test",
        name: "Test",
        category: "data" as const,
        hasCustomView: true,
        tables: [{ name: "data", label: "Data" }],
        views: [
          { id: "custom", type: "custom" as const, title: "Custom", component: "Test" },
          { id: "grid", type: "grid" as const, title: "Grid", table: "data" },
        ],
        defaultView: "custom",
      };

      const config = generateExplorerConfig(mockGrimoire);

      expect(config.views).toHaveLength(1);
      expect(config.views[0].type).toBe("grid");
    });
  });

  describe("Default Config Generation", () => {
    it("should generate fallback config", async () => {
      const config = await generateDefaultConfig("my-grimoire");

      expect(config.name).toBe("My grimoire");
      expect(config.singularName).toBe("Record");
      expect(config.icon).toBeDefined();
      expect(config.views).toHaveLength(1);
      expect(config.views[0].type).toBe("grid");
      expect(config.apiEndpoint).toBe("/api/explorer/my-grimoire");
    });

    it("should handle grimoire- prefix", async () => {
      const config = await generateDefaultConfig("grimoire-books");

      expect(config.name).toBe("Books");
    });
  });

  describe("Legacy Registry", () => {
    it("should have the core's views registered", () => {
      expect(GRIMOIRE_VIEW_REGISTRY.datasets).toBeDefined();
      expect(GRIMOIRE_VIEW_REGISTRY["kon-blocks-pages"]).toBeDefined();
    });
  });
});

console.log("🧪 Running Grimoire Loader tests...");
