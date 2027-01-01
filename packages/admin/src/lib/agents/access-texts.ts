/**
 * The words of the permissions screen: profiles, areas, levels and broad scopes.
 * Shared by the agent's page and by the dialog that creates an agent.
 */
import { t } from "$lib/i18n";

import type { AccessArea, AreaState } from "./access-model";

const PROFILES: Record<string, { name: () => string; description: () => string }> = {
  "connect-only": {
    name: () => t("agentAccess.presetConnectOnly"),
    description: () => t("agentAccess.presetConnectOnlyDesc"),
  },
  "read-only": {
    name: () => t("agentAccess.presetReadOnly"),
    description: () => t("agentAccess.presetReadOnlyDesc"),
  },
  "content-editor": {
    name: () => t("agentAccess.presetContentEditor"),
    description: () => t("agentAccess.presetContentEditorDesc"),
  },
  "data-editor": {
    name: () => t("agentAccess.presetDataEditor"),
    description: () => t("agentAccess.presetDataEditorDesc"),
  },
  "full-admin": {
    name: () => t("agentAccess.presetFullAdmin"),
    description: () => t("agentAccess.presetFullAdminDesc"),
  },
};

export const profileName = (id: string) => PROFILES[id]?.name() ?? id;
export const profileDescription = (id: string) => PROFILES[id]?.description() ?? "";

const LEVELS: Record<string, () => string> = {
  none: () => t("agentAccess.levelNone"),
  "content/edit": () => t("agentAccess.levelEdit"),
  "data/read": () => t("agentAccess.levelRead"),
  "data/edit": () => t("agentAccess.levelReadEdit"),
  "data/delete": () => t("agentAccess.levelDelete"),
  "memory/read": () => t("agentAccess.levelRead"),
  "memory/write": () => t("agentAccess.levelReadWrite"),
  "reports/read": () => t("agentAccess.levelRead"),
  "reports/write": () => t("agentAccess.levelReportsWrite"),
  "system/manage": () => t("agentAccess.levelManage"),
  all: () => t("agentAccess.levelAll"),
};

export function levelName(area: AccessArea, level: string): string {
  return (LEVELS[level] ?? LEVELS[`${area.key}/${level}`])?.() ?? level;
}

export function stateName(area: AccessArea, state: AreaState): string {
  return state.level === null ? t("agentAccess.levelCustom") : levelName(area, state.level);
}

const ACTION: Record<string, () => string> = {
  read: () => t("agentAccess.actionRead"),
  write: () => t("agentAccess.actionWrite"),
  delete: () => t("agentAccess.actionDelete"),
};
const TABLES_NAMED = 5;

/** «Clients (read, write); Payroll (read) and 3 more». */
export function tableList(tables: AreaState["tables"]): string {
  const named = tables
    .slice(0, TABLES_NAMED)
    .map((d) => `${d.name} (${d.actions.map((a) => ACTION[a]!().toLowerCase()).join(", ")})`)
    .join("; ");
  const more = tables.length - TABLES_NAMED;
  return more > 0 ? `${named} ${t("agentAccess.changesMore", { n: more })}` : named;
}

/** The kons of the core have a name here; the others are called by their own. */
const MODULES: Record<string, () => string> = {
  blog: () => t("agentAccess.moduleBlog"),
  blocks: () => t("agentAccess.moduleBlocks"),
  media: () => t("agentAccess.moduleMedia"),
  analytics: () => t("agentAccess.moduleAnalytics"),
  connections: () => t("agentAccess.moduleConnections"),
  datasets: () => t("agentAccess.moduleDatasets"),
  promotion: () => t("agentAccess.modulePromotion"),
};

export const konName = (kon: string) => MODULES[kon]?.() ?? kon;

export function areaName(area: AccessArea): string {
  if (area.kon) return konName(area.kon);
  if (area.key === "content") return t("agentAccess.areaContent");
  if (area.key === "data") return t("agentAccess.areaData");
  if (area.key === "memory") return t("agentAccess.areaMemory");
  if (area.key === "reports") return t("agentAccess.areaReports");
  return t("agentAccess.areaSystem");
}

const BROAD: Record<string, () => string> = {
  admin: () => t("agentAccess.broadAdmin"),
  "mcp:connect": () => t("agentAccess.broadMcpConnect"),
  "mcp:read": () => t("agentAccess.broadMcpRead"),
  "mcp:write": () => t("agentAccess.broadMcpWrite"),
  "mcp:admin": () => t("agentAccess.broadMcpAdmin"),
  "content:edit": () => t("agentAccess.broadContentEdit"),
  "memory:read": () => t("agentAccess.broadMemoryRead"),
  "memory:write": () => t("agentAccess.broadMemoryWrite"),
  "brain:read": () => t("agentAccess.broadBrainRead"),
  "brain:write": () => t("agentAccess.broadBrainWrite"),
  "reports:read": () => t("agentAccess.broadReportsRead"),
  "reports:write": () => t("agentAccess.broadReportsWrite"),
  "promotion:propose": () => t("agentAccess.broadPromotionPropose"),
  "mail:send": () => t("agentAccess.broadMailSend"),
  "user:act": () => t("agentAccess.broadUserAct"),
  "user:on-behalf": () => t("agentAccess.broadOnBehalf"),
  "kon:*": () => t("agentAccess.broadAllKonOps"),
  "datasets:*:read": () => t("agentAccess.broadAllDatasetsRead"),
  "datasets:*:write": () => t("agentAccess.broadAllDatasetsWrite"),
  "datasets:*:delete": () => t("agentAccess.broadAllDatasetsDelete"),
};

const EXTRAS: Record<string, () => string> = {
  "mcp:connect": () => t("agentAccess.extraConnect"),
  "mcp:read": () => t("agentAccess.extraToolsRead"),
  "mcp:write": () => t("agentAccess.extraToolsWrite"),
  "promotion:propose": () => t("agentAccess.extraPropose"),
  "mail:send": () => t("agentAccess.extraMail"),
  "user:act": () => t("agentAccess.extraUserAct"),
  "user:on-behalf": () => t("agentAccess.extraOnBehalf"),
  "kon:*": () => t("agentAccess.extraAllKons"),
};

/** The short name of a permission that belongs to no area; an unknown one, as it is. */
export const extraName = (scope: string) => EXTRAS[scope]?.() ?? scope;

/** What a broad scope gives. Only `<kon>:*` is «everything in a kon»; the rest is unknown. */
export function broadDescription(scope: string): string {
  const text = BROAD[scope];
  if (text) return text();
  const kon = /^(?:kon:)?([^:*]+):\*$/.exec(scope)?.[1];
  return kon ? t("agentAccess.broadKonWide", { kon }) : t("agentAccess.unknownScope");
}
