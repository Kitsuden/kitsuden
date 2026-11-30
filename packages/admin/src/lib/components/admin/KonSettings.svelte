<!--
  A kon's settings, as a form generated from its `konConfigSchema` (`/api/admin/kon-config`).

    Each field   a switch, a list, a number or text, by its type; its description under it,
                 and where its value comes from (set here, the grimoire, the kon's default)
    Save         sends only what differs from the grimoire or the default (`$lib/kon-settings`)
    Restart      a kon reads its settings when it starts: saved values that are not running
                 yet are said plainly, not implied
-->
<script lang="ts">
  import { api } from "$lib/api";
  import { t } from "$lib/i18n";
  import {
    initialValues,
    isDirty,
    sourceOf,
    valuesToSave,
    type KonConfigReport,
    type KonSettingValue,
  } from "$lib/kon-settings";
  import {
    Alert,
    Badge,
    Button,
    Card,
    CardContent,
    EmptyState,
    Input,
    Select,
    Skeleton,
    Switch,
    toast,
  } from "$lib/tallao";

  interface Props {
    konId: string;
  }

  const { konId }: Props = $props();

  let report = $state<KonConfigReport | null>(null);
  let values = $state<Record<string, KonSettingValue>>({});
  let loading = $state(true);
  let loadError = $state<string | null>(null);
  let saving = $state(false);
  let errors = $state<Record<string, string>>({});
  const formId = $props.id();

  async function load() {
    loading = true;
    loadError = null;
    try {
      const r = await api.get<KonConfigReport>(
        `/api/admin/kon-config/${encodeURIComponent(konId)}`
      );
      report = r;
      values = initialValues(r);
      errors = {};
    } catch (e) {
      loadError = (e as Error)?.message || t("konSettings.loadFailed");
    } finally {
      loading = false;
    }
  }

  $effect(() => {
    void konId;
    void load();
  });

  const dirty = $derived(report ? isDirty(report, values) : false);

  async function save(event?: SubmitEvent) {
    event?.preventDefault();
    if (!report || saving) return;
    saving = true;
    errors = {};
    try {
      const r = await api.put<KonConfigReport>(
        `/api/admin/kon-config/${encodeURIComponent(konId)}`,
        { values: valuesToSave(report, values) }
      );
      report = r;
      values = initialValues(r);
      toast.success(t("konSettings.saved"), {
        description: r.pendingRestart ? t("konSettings.restartToApply") : undefined,
      });
    } catch (e) {
      const body = (e as { body?: { errors?: Record<string, string> } }).body;
      errors = body?.errors ?? {};
      toast.error(t("konSettings.saveFailed"), { description: (e as Error)?.message });
    } finally {
      saving = false;
    }
  }

  const sourceLabel = (key: string) =>
    report ? t(`konSettings.source_${sourceOf(report, key)}`) : "";
</script>

{#if loading && !report}
  <Card>
    <CardContent>
      <Skeleton lines={5} />
    </CardContent>
  </Card>
{:else if loadError}
  <EmptyState variant="error" description={loadError} onRetry={load} />
{:else if report && report.fields.length === 0}
  <EmptyState
    title={t("konSettings.noneTitle")}
    description={t("konSettings.noneDescription", { name: report.name })}
  />
{:else if report}
  <div class="kitsuden-kon-settings">
    {#if report.pendingRestart}
      <Alert variant="warning" title={t("konSettings.pendingTitle")}>
        {t("konSettings.pendingDescription")}
      </Alert>
    {/if}

    <form id={formId} onsubmit={save} class="kitsuden-kon-settings-form" novalidate>
      {#each report.fields as field (field.key)}
        {@const id = `${formId}-${field.key}`}
        {@const error = errors[field.key]}
        <div class="kitsuden-kon-setting" class:kitsuden-kon-setting--error={!!error}>
          <div class="kitsuden-kon-setting-text">
            <label for={id} class="kitsuden-kon-setting-label">{field.label}</label>
            {#if field.description}
              <p id="{id}-help" class="kitsuden-kon-setting-help">{field.description}</p>
            {/if}
            <span class="kitsuden-kon-setting-source">
              <Badge variant={sourceOf(report, field.key) === "panel" ? "accent" : "default"}>
                {sourceLabel(field.key)}
              </Badge>
              <code class="ta-data">{field.key}</code>
            </span>
            {#if error}<p class="kitsuden-kon-setting-error" role="alert">{error}</p>{/if}
          </div>
          <div class="kitsuden-kon-setting-control">
            {#if field.type === "boolean"}
              <Switch
                bind:checked={() => values[field.key] === true, (v) => (values[field.key] = v)}
                ariaLabel={field.label}
              />
            {:else if field.type === "enum"}
              <Select
                {id}
                bind:value={() => String(values[field.key] ?? ""), (v) => (values[field.key] = v)}
                options={(field.options ?? []).map((o) => ({ value: o, label: o }))}
                aria-describedby={field.description ? `${id}-help` : undefined}
              />
            {:else if field.type === "number"}
              <Input
                {id}
                type="number"
                min={field.min ?? undefined}
                max={field.max ?? undefined}
                bind:value={
                  () => {
                    const n = values[field.key];
                    return typeof n === "number" ? String(n) : "";
                  },
                  (v) => {
                    const n = v === "" || v === null || v === undefined ? null : Number(v);
                    values[field.key] = n !== null && Number.isFinite(n) ? n : null;
                  }
                }
                aria-describedby={field.description ? `${id}-help` : undefined}
              />
            {:else}
              <Input
                {id}
                bind:value={() => String(values[field.key] ?? ""), (v) => (values[field.key] = v)}
                aria-describedby={field.description ? `${id}-help` : undefined}
              />
            {/if}
          </div>
        </div>
      {/each}

      <div class="kitsuden-kon-settings-actions">
        <span class="kitsuden-kon-settings-state" role="status">
          {dirty ? t("konSettings.unsaved") : t("konSettings.upToDate")}
        </span>
        {#if dirty}
          <Button
            variant="ghost"
            onclick={() => report && ((values = initialValues(report)), (errors = {}))}
          >
            {t("record.discard")}
          </Button>
        {/if}
        <Button type="submit" disabled={!dirty} loading={saving}>{t("record.save")}</Button>
      </div>
    </form>
  </div>
{/if}

<style>
  .kitsuden-kon-settings {
    display: flex;
    flex-direction: column;
    gap: 1rem;
    max-width: 48rem;
  }
  .kitsuden-kon-settings-form {
    display: flex;
    flex-direction: column;
    border: 1px solid rgb(var(--ta-border));
    border-radius: 0.75rem;
    background: rgb(var(--ta-surface));
  }
  .kitsuden-kon-setting {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(10rem, 16rem);
    gap: 1rem 1.5rem;
    align-items: center;
    padding: 1rem 1.25rem;
    border-bottom: 1px solid rgb(var(--ta-border));
  }
  .kitsuden-kon-setting-text {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
    min-width: 0;
  }
  .kitsuden-kon-setting-label {
    font-size: 0.875rem;
    font-weight: 600;
  }
  .kitsuden-kon-setting-help {
    margin: 0;
    font-size: 0.8125rem;
    color: rgb(var(--ta-text-dim));
  }
  .kitsuden-kon-setting-source {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    font-size: 0.75rem;
    color: rgb(var(--ta-text-dim));
  }
  .kitsuden-kon-setting-error {
    margin: 0;
    font-size: 0.8125rem;
    color: rgb(var(--ta-danger));
  }
  .kitsuden-kon-setting--error {
    box-shadow: inset 3px 0 0 rgb(var(--ta-danger));
  }
  .kitsuden-kon-setting-control {
    display: flex;
    justify-content: flex-end;
  }
  .kitsuden-kon-setting-control :global(.ta-input),
  .kitsuden-kon-setting-control :global(.ta-select) {
    width: 100%;
  }
  .kitsuden-kon-settings-actions {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 0.5rem;
    padding: 0.75rem 1.25rem;
  }
  .kitsuden-kon-settings-state {
    margin-right: auto;
    font-size: 0.8125rem;
    color: rgb(var(--ta-text-dim));
  }
  @media (max-width: 640px) {
    .kitsuden-kon-setting {
      grid-template-columns: minmax(0, 1fr);
    }
    .kitsuden-kon-setting-control {
      justify-content: flex-start;
    }
  }
</style>
