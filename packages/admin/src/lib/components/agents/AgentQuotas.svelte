<!--
  An agent's quotas: requests per minute, writes and budget
  in units per day (UTC), and what has been spent today. When exceeded, the API responds 429
  (KITSUDEN_E_RATE_LIMITED / KITSUDEN_E_QUOTA_EXCEEDED) with `retry_after`.

  And what its runs spend on model calls (lib/agent-model-spend.ts in the API): tokens and US
  dollars today and this month, with a cap on each. A cap stops the NEXT model call.
-->
<script lang="ts">
  import {
    Alert,
    Card,
    CardContent,
    CardHeader,
    CardTitle,
    Field,
    NumberInput,
    Progress,
    SaveBar,
    Skeleton,
  } from "tallao";
  import { t } from "$lib/i18n";
  import { onMount } from "svelte";
  import { toast } from "tallao";
  import { getAgentQuotas, setAgentQuotas } from "$lib/services/agents";
  import type { AgentQuotas } from "$lib/types/agents";

  interface Props {
    agentId: string;
  }
  const { agentId }: Props = $props();

  let quotas = $state<AgentQuotas | null>(null);
  let loading = $state(true);
  let saving = $state(false);
  let error = $state<string | null>(null);
  // type="number": Svelte gives a number, or null if the field is left empty.
  let rpm = $state<number | null>(null);
  let writes = $state<number | null>(null);
  let units = $state<number | null>(null);
  let tokensDay = $state<number | null>(null);
  let tokensMonth = $state<number | null>(null);
  let usdDay = $state<number | null>(null);
  let usdMonth = $state<number | null>(null);

  onMount(load);

  function fill(c: AgentQuotas) {
    quotas = c;
    rpm = c.limits.requestsPerMinute;
    writes = c.limits.writesPerDay;
    units = c.limits.budgetUnitsPerDay;
    tokensDay = c.limits.modelTokensPerDay ?? null;
    tokensMonth = c.limits.modelTokensPerMonth ?? null;
    usdDay = c.limits.modelSpendUsdPerDay ?? null;
    usdMonth = c.limits.modelSpendUsdPerMonth ?? null;
  }

  async function load() {
    try {
      loading = true;
      error = null;
      fill(await getAgentQuotas(agentId));
    } catch (e) {
      error = e instanceof Error ? e.message : t("agentQuotas.errorLoading");
    } finally {
      loading = false;
    }
  }

  /** The form differs from the saved limits. */
  const dirty = $derived(
    !!quotas &&
      ((rpm || null) !== (quotas.limits.requestsPerMinute || null) ||
        (writes || null) !== (quotas.limits.writesPerDay || null) ||
        (units || null) !== (quotas.limits.budgetUnitsPerDay || null) ||
        (tokensDay || null) !== (quotas.limits.modelTokensPerDay || null) ||
        (tokensMonth || null) !== (quotas.limits.modelTokensPerMonth || null) ||
        (usdDay || null) !== (quotas.limits.modelSpendUsdPerDay || null) ||
        (usdMonth || null) !== (quotas.limits.modelSpendUsdPerMonth || null))
  );

  function discard() {
    if (quotas) fill(quotas);
  }

  /** Empty (or 0) = no limit. */
  const number = (v: number | null | undefined): number | null => (v ? Number(v) : null);

  async function save() {
    try {
      saving = true;
      fill(
        await setAgentQuotas(agentId, {
          ...(rpm ? { requestsPerMinute: Number(rpm) } : {}),
          writesPerDay: number(writes),
          budgetUnitsPerDay: number(units),
          modelTokensPerDay: number(tokensDay),
          modelTokensPerMonth: number(tokensMonth),
          modelSpendUsdPerDay: number(usdDay),
          modelSpendUsdPerMonth: number(usdMonth),
        })
      );
      toast.success(t("agentQuotas.saved"));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t("agentQuotas.errorSaving"));
    } finally {
      saving = false;
    }
  }

  const integer = (n: number) => Math.round(n).toLocaleString();

  const percentage = (used: number, limit: number | null) =>
    limit ? Math.min(100, Math.round((used / limit) * 100)) : 0;

  /** US dollars: cents, or more decimals while the figure is under a cent. */
  const dollars = (n: number) =>
    `$${n.toLocaleString(undefined, {
      minimumFractionDigits: 2,
      maximumFractionDigits: n > 0 && n < 0.01 ? 6 : 2,
    })}`;

  /** The four spend tiles: what was spent, its cap, and both as text. */
  const spendTiles = $derived.by(() => {
    const s = quotas?.modelSpend;
    const l = quotas?.limits;
    if (!s || !l) return [];
    return [
      {
        id: "tokens-day",
        label: t("agentQuotas.spendTokensToday"),
        used: s.tokensToday,
        limit: l.modelTokensPerDay ?? null,
        text: integer,
        calls: s.callsToday,
      },
      {
        id: "usd-day",
        label: t("agentQuotas.spendUsdToday"),
        used: s.usdToday,
        limit: l.modelSpendUsdPerDay ?? null,
        text: dollars,
        calls: s.callsToday,
      },
      {
        id: "tokens-month",
        label: t("agentQuotas.spendTokensMonth"),
        used: s.tokensThisMonth,
        limit: l.modelTokensPerMonth ?? null,
        text: integer,
        calls: s.callsThisMonth,
      },
      {
        id: "usd-month",
        label: t("agentQuotas.spendUsdMonth"),
        used: s.usdThisMonth,
        limit: l.modelSpendUsdPerMonth ?? null,
        text: dollars,
        calls: s.callsThisMonth,
      },
    ];
  });

  const STORE: Record<string, () => string> = {
    valkey: () => t("agentQuotas.storeValkey"),
    postgres: () => t("agentQuotas.storePostgres"),
    memory: () => t("agentQuotas.storeMemory"),
  };
</script>

<div data-testid="agent-quotas">
  <Card>
    <CardHeader>
      <CardTitle level={2}>{t("agentQuotas.title")}</CardTitle>
      <p class="text-xs text-kitsuden-subtle">{t("agentQuotas.help")}</p>
    </CardHeader>
    <CardContent class="space-y-4">
      {#if loading}
        <Skeleton lines={3} />
      {:else if error}
        <Alert variant="error">{error}</Alert>
      {:else if quotas}
        <div class="grid grid-cols-1 md:grid-cols-3 gap-3">
          {#each [{ id: "rpm", label: t("agentQuotas.requestsPerMinute"), used: quotas.usage.requestsThisMinute, limit: quotas.limits.requestsPerMinute, help: t("agentQuotas.requestsPerMinuteHelp") }, { id: "writes", label: t("agentQuotas.writesPerDay"), used: quotas.usage.writesToday, limit: quotas.limits.writesPerDay, help: t("agentQuotas.writesPerDayHelp") }, { id: "units", label: t("agentQuotas.unitsPerDay"), used: quotas.usage.unitsToday, limit: quotas.limits.budgetUnitsPerDay, help: t("agentQuotas.unitsPerDayHelp") }] as q (q.id)}
            {@const usedText = q.limit
              ? t("agentQuotas.usedOf", { used: q.used, limit: q.limit })
              : t("agentQuotas.usedUnlimited", { used: q.used })}
            <Card class="p-4 space-y-2 min-w-0">
              <div class="text-xs text-kitsuden-subtle">{q.label}</div>
              <div class="text-lg text-kitsuden-text">{usedText}</div>
              <Progress
                class="kitsuden-progress-quiet"
                value={percentage(q.used, q.limit)}
                label={q.label}
                valueText={usedText}
                variant={percentage(q.used, q.limit) >= 90 ? "error" : "default"}
              />
              <p class="text-xs text-kitsuden-subtle">{q.help}</p>
            </Card>
          {/each}
        </div>
        <p class="text-xs text-kitsuden-subtle">
          {t("agentQuotas.usageNote", {
            day: quotas.usage.day,
            store: STORE[quotas.usage.store]?.() ?? quotas.usage.store,
          })}
        </p>

        <!-- What its runs spend on model calls, against the caps -->
        <div class="space-y-2" data-testid="agent-model-spend">
          <div>
            <h3 class="text-sm font-semibold text-kitsuden-text">
              {t("agentQuotas.spendTitle")}
            </h3>
            <p class="text-xs text-kitsuden-subtle">{t("agentQuotas.spendHelp")}</p>
          </div>
          {#if !quotas.modelSpend}
            <p class="text-xs text-kitsuden-subtle">{t("agentQuotas.spendUnavailable")}</p>
          {:else}
            <div class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
              {#each spendTiles as q (q.id)}
                {@const usedText = q.limit
                  ? t("agentQuotas.usedOf", { used: q.text(q.used), limit: q.text(q.limit) })
                  : t("agentQuotas.usedUnlimited", { used: q.text(q.used) })}
                <Card class="p-4 space-y-2 min-w-0">
                  <div class="text-xs text-kitsuden-subtle">{q.label}</div>
                  <div class="text-lg text-kitsuden-text">{usedText}</div>
                  <Progress
                    class="kitsuden-progress-quiet"
                    value={percentage(q.used, q.limit)}
                    label={q.label}
                    valueText={usedText}
                    variant={percentage(q.used, q.limit) >= 90 ? "error" : "default"}
                  />
                  <p class="text-xs text-kitsuden-subtle">
                    {t("agentQuotas.spendCalls", { count: integer(q.calls) })}
                  </p>
                </Card>
              {/each}
            </div>
            <p class="text-xs text-kitsuden-subtle">
              {t("agentQuotas.spendNote", {
                day: quotas.modelSpend.day,
                month: quotas.modelSpend.month,
              })}
            </p>
          {/if}
        </div>

        <!-- Savings of the auto format versus compact JSON (lib/format-savings.ts) -->
        <div class="space-y-2" data-testid="agent-format-savings">
          <div>
            <h3 class="text-sm font-semibold text-kitsuden-text">
              {t("agentQuotas.savingsTitle")}
            </h3>
            <p class="text-xs text-kitsuden-subtle">{t("agentQuotas.savingsHelp")}</p>
          </div>
          {#if quotas.formatSavings === null}
            <p class="text-xs text-kitsuden-subtle">{t("agentQuotas.savingsUnavailable")}</p>
          {:else if !quotas.formatSavings || quotas.formatSavings.period.responses === 0}
            <p class="text-xs text-kitsuden-subtle">{t("agentQuotas.savingsNone")}</p>
          {:else}
            <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
              {#each [{ id: "today", label: t("agentQuotas.savingsToday"), r: quotas.formatSavings.today }, { id: "period", label: t( "agentQuotas.savingsPeriod", { days: quotas.formatSavings.period.days } ), r: quotas.formatSavings.period }] as s (s.id)}
                <Card class="p-4 space-y-1 min-w-0">
                  <div class="text-xs text-kitsuden-subtle">{s.label}</div>
                  <div class="text-lg text-kitsuden-text">
                    {t("agentQuotas.savingsTokens", {
                      saved: integer(s.r.savedTokensEst),
                      percent: s.r.savedPercent,
                    })}
                  </div>
                  <p class="text-xs text-kitsuden-subtle">
                    {t("agentQuotas.savingsBytes", {
                      saved: integer(s.r.savedBytes),
                      total: integer(s.r.jsonBytes),
                    })}
                  </p>
                  <p class="text-xs text-kitsuden-subtle">
                    {t("agentQuotas.savingsResponses", {
                      count: integer(s.r.responses),
                      compacted: integer(s.r.compacted),
                    })}
                  </p>
                </Card>
              {/each}
            </div>
          {/if}
        </div>

        <form
          id="agent-quotas-form"
          onsubmit={(e) => {
            e.preventDefault();
            save();
          }}
        >
          <div class="grid grid-cols-1 md:grid-cols-3 gap-3 items-end">
            <Field label={t("agentQuotas.requestsPerMinute")}>
              <NumberInput id="q-rpm" min={1} bind:value={rpm} />
            </Field>
            <Field label={t("agentQuotas.writesPerDay")}>
              <NumberInput
                id="q-writes"
                min={1}
                bind:value={writes}
                placeholder={t("agentQuotas.unlimited")}
              />
            </Field>
            <Field label={t("agentQuotas.unitsPerDay")}>
              <NumberInput
                id="q-units"
                min={1}
                bind:value={units}
                placeholder={t("agentQuotas.unlimited")}
              />
            </Field>
          </div>
          <div class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3 items-end mt-3">
            <Field label={t("agentQuotas.tokensPerDay")}>
              <NumberInput
                id="q-tokens-day"
                min={1}
                bind:value={tokensDay}
                placeholder={t("agentQuotas.unlimited")}
              />
            </Field>
            <Field label={t("agentQuotas.usdPerDay")}>
              <NumberInput
                id="q-usd-day"
                min={0.01}
                step={0.01}
                bind:value={usdDay}
                placeholder={t("agentQuotas.unlimited")}
              />
            </Field>
            <Field label={t("agentQuotas.tokensPerMonth")}>
              <NumberInput
                id="q-tokens-month"
                min={1}
                bind:value={tokensMonth}
                placeholder={t("agentQuotas.unlimited")}
              />
            </Field>
            <Field label={t("agentQuotas.usdPerMonth")}>
              <NumberInput
                id="q-usd-month"
                min={0.01}
                step={0.01}
                bind:value={usdMonth}
                placeholder={t("agentQuotas.unlimited")}
              />
            </Field>
          </div>
          <SaveBar
            form="agent-quotas-form"
            sticky={false}
            {dirty}
            {saving}
            disableWhenClean
            saveLabel={t("agentQuotas.save")}
            cancelLabel={t("record.discard")}
            onCancel={dirty ? discard : undefined}
          />
        </form>
      {/if}
    </CardContent>
  </Card>
</div>
