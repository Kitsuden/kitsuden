<!--
  The detail of an agent's permissions, for what a level does not say:
    · one row per operation of each kon and per table × action, with Allow / Deny (deny
      writes `!scope`, which wins over everything, admin included);
    · the list as text;
    · what the SAVED list opens, computed by the API.
  It edits the same list as the areas. The rule: docs/agents/permissions.md.
-->
<script lang="ts">
  import { whyGranted } from "@kitsuden/shared";
  import {
    Badge,
    Card,
    Select,
    Tabs,
    Textarea,
    Table,
    TableHeader,
    TableBody,
    TableRow,
    TableHead,
    TableCell,
  } from "tallao";
  import Ban from "lucide-svelte/icons/ban";
  import Check from "lucide-svelte/icons/check";

  import { broadDescription } from "$lib/agents/access-texts";
  import { t } from "$lib/i18n";
  import type { AccessCatalog, AccessOperation, AccessState, AgentAccess } from "$lib/types/agents";

  interface Props {
    catalog: AccessCatalog;
    /** What is saved, as the API sees it. */
    access: AgentAccess;
    scopes: string[];
    onchange: (scopes: string[]) => void;
  }
  const { catalog, access, scopes, onchange }: Props = $props();

  let view = $state("operations");

  // ── As text ──
  // The text is the person's while it says the same as the list; if the list moves from
  // elsewhere (a profile, a level, «Discard»), the list is shown.
  let typed = $state("");
  const parse = (text: string) =>
    text
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
  const asText = $derived(
    parse(typed).join("\n") === scopes.join("\n") ? typed : scopes.join("\n")
  );
  function type(text: string) {
    typed = text;
    onchange(parse(text));
  }

  // ── One by one ──
  type Choice = "none" | "allow" | "deny";
  const CHOICES = $derived([
    { value: "none", label: t("agentAccess.choiceNone") },
    { value: "allow", label: t("agentAccess.choiceAllow") },
    { value: "deny", label: t("agentAccess.choiceDeny") },
  ]);
  function choiceOf(scope: string): Choice {
    if (scopes.includes(`!${scope}`)) return "deny";
    if (scopes.includes(scope)) return "allow";
    return "none";
  }
  function choose(scope: string, choice: Choice) {
    const rest = scopes.filter((s) => s !== scope && s !== `!${scope}`);
    if (choice === "allow") rest.push(scope);
    if (choice === "deny") rest.push(`!${scope}`);
    onchange(rest);
  }
  /** The broader scope that already opens the operation. */
  const openedBy = (o: AccessOperation) =>
    whyGranted(scopes, o.konId, { id: o.id, permission: { scopes: o.scopes ?? [] } });

  const ACTIONS = ["read", "write", "delete"] as const;
  const ACTION_NAME: Record<(typeof ACTIONS)[number], () => string> = {
    read: () => t("agentAccess.actionRead"),
    write: () => t("agentAccess.actionWrite"),
    delete: () => t("agentAccess.actionDelete"),
  };

  // ── Merged view ──
  type Tone = "success" | "error" | "info" | "warning" | "default";
  const STATUS: Record<AccessState, { text: () => string; kind: Tone }> = {
    granted: {
      text: () => t("agentAccess.stateGranted"),
      kind: "success",
    },
    denied: {
      text: () => t("agentAccess.stateDenied"),
      kind: "error",
    },
    open: {
      text: () => t("agentAccess.stateOpen"),
      kind: "info",
    },
    policy: {
      text: () => t("agentAccess.statePolicy"),
      kind: "warning",
    },
    none: {
      text: () => t("agentAccess.stateNone"),
      kind: "default",
    },
  };

  const summary = $derived.by(() => {
    const ops = access?.operations ?? [];
    return {
      granted: ops.filter((o) => o.state === "granted").length,
      deniedMany: ops.filter((o) => o.state === "denied").length,
      policy: ops.filter((o) => o.state === "policy").length,
      total: ops.length,
    };
  });

  const opsWithPermission = $derived(
    (access?.operations ?? []).filter((o) => o.state === "granted" || o.state === "denied")
  );

  /** What is granted/denied, grouped by kon (a flat list of 80 rows is unreadable). */
  const byKon = $derived.by(() => {
    const groups = new Map<string, typeof opsWithPermission>();
    for (const o of opsWithPermission) groups.set(o.kon, [...(groups.get(o.kon) ?? []), o]);
    return [...groups.entries()].map(([kon, ops]) => ({
      kon,
      ops,
      granted: ops.filter((o) => o.state === "granted").length,
      deniedMany: ops.filter((o) => o.state === "denied").length,
    }));
  });

  // Which kons are expanded: without remembering it, each change to the list refolded them
  // and the chosen row disappeared.
  let deployed = $state<Record<string, boolean>>({});
</script>

<div class="space-y-4">
  <p class="text-sm text-kitsuden-subtle">{t("agentAccess.detailRule")}</p>
  <Tabs
    items={[
      { id: "operations", label: t("agentAccess.detailOps") },
      { id: "text", label: t("agentAccess.detailText") },
      { id: "saved", label: t("agentAccess.detailSaved") },
    ]}
    bind:value={view}
    variant="pills"
    panels={false}
    ariaLabel={t("agentAccess.detailTabs")}
  />

  {#if view === "operations"}
    <section class="space-y-3">
      <h3 class="text-sm font-semibold text-kitsuden-text">{t("agentAccess.operationsByKon")}</h3>
      <p class="text-xs text-kitsuden-subtle">{t("agentAccess.denyExplained")}</p>
      {#each catalog.kons as k (k.konId)}
        <details
          class="border border-kitsuden-border rounded-lg"
          bind:open={
            () => deployed[k.konId] ?? catalog.kons.length <= 2, (v) => (deployed[k.konId] = v)
          }
        >
          <summary
            class="px-3 py-2 cursor-pointer text-sm text-kitsuden-text flex items-center gap-2"
          >
            <span class="font-medium">{k.kon}</span>
            <code class="text-xs text-kitsuden-subtle">kon:{k.kon}:*</code>
            <span class="ml-auto text-xs text-kitsuden-subtle">
              {t("agentAccess.selectedCount", {
                n: k.operations.filter((o) => choiceOf(o.scope) !== "none").length,
                total: k.operations.length,
              })}
            </span>
          </summary>
          <div class="divide-y divide-kitsuden-border/70">
            {#each k.operations as o (o.scope)}
              <div
                class="flex flex-wrap items-center gap-2 px-3 py-2 min-w-0"
                data-testid="op-{o.scope}"
              >
                <Badge variant={o.write ? "warning" : "info"} class="font-mono shrink-0">
                  {o.method}
                </Badge>
                <div class="min-w-0 flex-1">
                  <div class="text-sm text-kitsuden-text truncate">{o.summary}</div>
                  <code class="text-xs text-kitsuden-subtle break-all">{o.scope}</code>
                </div>
                {#if o.sensitive}
                  <Badge variant="error">{t("agentAccess.sensitive")}</Badge>
                {/if}
                {#if o.cost !== 1}
                  <span class="text-xs text-kitsuden-subtle">
                    {t("agentAccess.cost", { n: o.cost })}
                  </span>
                {/if}
                {#if choiceOf(o.scope) === "none" && openedBy(o)}
                  <code class="text-xs text-kitsuden-green">
                    {t("agentAccess.by", { scope: openedBy(o) })}
                  </code>
                {/if}
                <Select
                  size="sm"
                  width="auto"
                  options={CHOICES}
                  aria-label={t("agentAccess.permissionFor", { scope: o.scope })}
                  value={choiceOf(o.scope)}
                  onchange={(e: Event) =>
                    choose(o.scope, (e.currentTarget as HTMLSelectElement).value as Choice)}
                />
              </div>
            {/each}
          </div>
        </details>
      {/each}
      {#if catalog.legacyKons.length}
        <p class="text-xs text-kitsuden-subtle">
          {t("agentAccess.legacyKons", { list: catalog.legacyKons.map((k) => k.kon).join(", ") })}
        </p>
      {/if}
    </section>

    <section class="space-y-2">
      <h3 class="text-sm font-semibold text-kitsuden-text">{t("agentAccess.datasets")}</h3>
      <p class="text-xs text-kitsuden-subtle">{t("agentAccess.datasetsExplained")}</p>
      {#if catalog.datasets.length === 0}
        <p class="text-sm text-kitsuden-subtle">{t("agentAccess.noDatasets")}</p>
      {:else}
        <div class="min-w-0">
          <Table class="w-full text-sm">
            <TableHeader class="text-xs text-kitsuden-subtle">
              <TableRow>
                <TableHead class="text-left px-3 py-2">{t("agentAccess.dataset")}</TableHead>
                {#each ACTIONS as a (a)}<TableHead class="text-left px-3 py-2">
                    {ACTION_NAME[a]()}
                  </TableHead>{/each}
              </TableRow>
            </TableHeader>
            <TableBody class="divide-y divide-kitsuden-border/70">
              {#each catalog.datasets as d (d.slug)}
                <TableRow data-testid="ds-{d.slug}">
                  <TableCell class="px-3 py-2 min-w-0">
                    <div class="text-kitsuden-text">{d.name}</div>
                    <code class="text-xs text-kitsuden-subtle">{d.slug}</code>
                  </TableCell>
                  {#each ACTIONS as a (a)}
                    <TableCell class="px-3 py-2">
                      <Select
                        size="sm"
                        width="auto"
                        options={CHOICES}
                        aria-label={t("agentAccess.permissionFor", {
                          scope: `datasets:${d.slug}:${a}`,
                        })}
                        value={choiceOf(`datasets:${d.slug}:${a}`)}
                        onchange={(e: Event) =>
                          choose(
                            `datasets:${d.slug}:${a}`,
                            (e.currentTarget as HTMLSelectElement).value as Choice
                          )}
                      />
                    </TableCell>
                  {/each}
                </TableRow>
              {/each}
            </TableBody>
          </Table>
        </div>
      {/if}
    </section>
  {:else if view === "text"}
    <section class="space-y-2">
      <label for="raw-scopes" class="block text-sm font-semibold text-kitsuden-text">
        {t("agentAccess.rawScopes")}
      </label>
      <p class="text-xs text-kitsuden-subtle">{t("agentAccess.rawHelp")}</p>
      <Textarea id="raw-scopes" bind:value={() => asText, type} rows={10} mono />
    </section>
  {:else}
    <section class="space-y-3" data-testid="effective-access">
      <p class="text-xs text-kitsuden-subtle">{t("agentAccess.effectiveHelp")}</p>
      <div class="grid grid-cols-2 md:grid-cols-4 gap-3">
        <Card class="p-3">
          <div class="text-xs text-kitsuden-subtle">{t("agentAccess.statGranted")}</div>
          <div class="text-xl text-kitsuden-green">{summary.granted}</div>
        </Card>
        <Card class="p-3">
          <div class="text-xs text-kitsuden-subtle">{t("agentAccess.statDenied")}</div>
          <div class="text-xl text-kitsuden-danger">{summary.deniedMany}</div>
        </Card>
        <Card class="p-3">
          <div class="text-xs text-kitsuden-subtle">{t("agentAccess.statPolicy")}</div>
          <div class="text-xl text-kitsuden-amber">{summary.policy}</div>
        </Card>
        <Card class="p-3">
          <div class="text-xs text-kitsuden-subtle">{t("agentAccess.statTotal")}</div>
          <div class="text-xl text-kitsuden-text">{summary.total}</div>
        </Card>
      </div>

      {#if access.broad.length}
        <div class="space-y-1">
          <h4 class="text-xs font-semibold text-kitsuden-text-dim">{t("agentAccess.broadHeld")}</h4>
          {#each access.broad as b (b.scope)}
            <div class="flex flex-wrap items-baseline gap-2 text-sm">
              <Check size={14} class="text-kitsuden-green shrink-0" />
              <code class="text-xs text-kitsuden-accent">{b.scope}</code>
              <span class="text-kitsuden-text-dim">
                {b.known ? broadDescription(b.scope) : t("agentAccess.unknownScope")}
              </span>
            </div>
          {/each}
        </div>
      {/if}
      {#if access.denies.length}
        <div class="space-y-1">
          <h4 class="text-xs font-semibold text-kitsuden-text-dim">
            {t("agentAccess.deniesHeld")}
          </h4>
          {#each access.denies as d (d)}
            <div class="flex items-center gap-2 text-sm">
              <Ban size={14} class="text-kitsuden-danger shrink-0" /><code
                class="text-xs text-kitsuden-danger"
              >
                {d}
              </code>
            </div>
          {/each}
        </div>
      {/if}

      {#if opsWithPermission.length}
        <div class="space-y-2">
          {#each byKon as g (g.kon)}
            <details
              class="border border-kitsuden-border rounded-lg"
              data-testid="effective-{g.kon}"
            >
              <summary
                class="px-3 py-2 cursor-pointer text-sm text-kitsuden-text flex flex-wrap items-center gap-2"
              >
                <span class="font-medium">{g.kon}</span>
                <Badge variant={STATUS.granted.kind}>
                  {t("agentAccess.groupGranted", { n: g.granted })}
                </Badge>
                {#if g.deniedMany}
                  <Badge variant={STATUS.denied.kind}>
                    {t("agentAccess.groupDenied", { n: g.deniedMany })}
                  </Badge>
                {/if}
              </summary>
              <div class="divide-y divide-kitsuden-border/70 border-t border-kitsuden-border">
                {#each g.ops as o (o.scope)}
                  <div class="flex flex-wrap items-center gap-2 px-3 py-2 text-sm min-w-0">
                    <Badge variant={STATUS[o.state].kind}>{STATUS[o.state].text()}</Badge>
                    <span class="font-mono text-xs text-kitsuden-subtle">{o.method}</span>
                    <span class="text-kitsuden-text truncate min-w-0">{o.path}</span>
                    {#if o.by}<code class="ml-auto text-xs text-kitsuden-subtle">
                        {t("agentAccess.by", { scope: o.by })}
                      </code>{/if}
                  </div>
                {/each}
              </div>
            </details>
          {/each}
        </div>
      {:else}
        <p class="text-sm text-kitsuden-subtle">{t("agentAccess.noOperationGrants")}</p>
      {/if}

      {#if access.datasets.length}
        <div class="min-w-0">
          <Table class="w-full text-sm">
            <TableHeader class="text-xs text-kitsuden-subtle">
              <TableRow>
                <TableHead class="text-left px-3 py-2">{t("agentAccess.dataset")}</TableHead>
                {#each ACTIONS as a (a)}<TableHead class="text-left px-3 py-2">
                    {ACTION_NAME[a]()}
                  </TableHead>{/each}
              </TableRow>
            </TableHeader>
            <TableBody class="divide-y divide-kitsuden-border/70">
              {#each access.datasets as d (d.slug)}
                <TableRow>
                  <TableCell class="px-3 py-2">
                    <code class="text-xs text-kitsuden-text">{d.slug}</code>
                  </TableCell>
                  {#each ACTIONS as a (a)}
                    <TableCell class="px-3 py-2">
                      <Badge variant={STATUS[d[a].state].kind} title={d[a].by ?? ""}>
                        {STATUS[d[a].state].text()}
                      </Badge>
                    </TableCell>
                  {/each}
                </TableRow>
              {/each}
            </TableBody>
          </Table>
        </div>
      {/if}
    </section>
  {/if}
</div>
