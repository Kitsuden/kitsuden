<!--
  An agent's run settings: how many steps a run may take, how long its answers may
  be, temperature, provider, model and the kon tools its runs add. Empty = the
  default. The server's caps win: each limit shows the value in use and its cap.
  API: GET/PUT /api/v1/agents/:id/run-settings (lib/run-settings.ts).
-->
<script lang="ts">
  import {
    Card,
    CardContent,
    CardHeader,
    CardTitle,
    EmptyState,
    Field,
    Input,
    NumberInput,
    SaveBar,
    Select,
    Skeleton,
    toast,
  } from "tallao";
  import { onMount } from "svelte";

  import { t } from "$lib/i18n";
  import {
    getAgentMcpSettings,
    getAgentRunSettings,
    setAgentRunSettings,
  } from "$lib/services/agents";
  import type { AgentRunSettings, RunSettingsChange } from "$lib/types/agents";

  interface Props {
    agentId: string;
  }
  const { agentId }: Props = $props();

  let data = $state<AgentRunSettings | null>(null);
  let loading = $state(true);
  let saving = $state(false);
  let error = $state<string | null>(null);
  let saveError = $state<string | null>(null);
  /** Suggestions for the toolset: the kons that have tools. */
  let kons = $state<string[]>([]);

  let maxSteps = $state<number | null>(null);
  let maxOutputTokens = $state<number | null>(null);
  let temperature = $state<number | null>(null);
  let provider = $state("");
  let model = $state("");
  let toolset = $state("");

  onMount(() => {
    void load();
    // Only suggestions: without them the field still works.
    getAgentMcpSettings(agentId)
      .then((mcp) => (kons = mcp.options.kons))
      .catch(() => {});
  });

  function fill(view: AgentRunSettings) {
    data = view;
    maxSteps = view.settings.maxSteps ?? null;
    maxOutputTokens = view.settings.maxOutputTokens ?? null;
    temperature = view.settings.temperature ?? null;
    provider = view.settings.provider ?? "";
    model = view.settings.model ?? "";
    toolset = view.settings.toolset ?? "";
    saveError = null;
  }

  async function load() {
    try {
      loading = true;
      error = null;
      fill(await getAgentRunSettings(agentId));
    } catch (e) {
      error = e instanceof Error ? e.message : t("agentRunSettings.errorLoading");
    } finally {
      loading = false;
    }
  }

  /** The fields that differ from the saved ones; an empty one is `null`. */
  const changes = $derived.by((): RunSettingsChange => {
    const saved = data?.settings;
    if (!saved) return {};
    const form = {
      maxSteps,
      maxOutputTokens,
      temperature,
      provider: provider || null,
      model: model.trim() || null,
      toolset: toolset.trim() || null,
    };
    return Object.fromEntries(
      Object.entries(form).filter(
        ([name, value]) => value !== (saved[name as keyof typeof saved] ?? null)
      )
    );
  });
  const dirty = $derived(Object.keys(changes).length > 0);

  function discard() {
    if (data) fill(data);
  }

  async function save() {
    try {
      saving = true;
      saveError = null;
      fill(await setAgentRunSettings(agentId, changes));
      toast.success(t("agentRunSettings.saved"));
    } catch (e) {
      saveError = e instanceof Error ? e.message : t("agentRunSettings.errorSaving");
    } finally {
      saving = false;
    }
  }

  const PROVIDER_NAME: Record<string, string> = {
    openai: "OpenAI",
    anthropic: "Anthropic",
    deepseek: "DeepSeek",
    ollama: "Ollama",
  };

  /** The saved provider lost its key: it stays on the list, or the form would show another one. */
  const savedWithoutKey = $derived(
    data?.settings.provider && !data.providers.includes(data.settings.provider)
      ? data.settings.provider
      : null
  );
  const providerOptions = $derived(
    [...(data?.providers ?? []), ...(savedWithoutKey ? [savedWithoutKey] : [])].map((value) => ({
      value,
      label: PROVIDER_NAME[value] ?? value,
    }))
  );
  /**
   * Hundredths, or as fine as the saved value (the API takes any): the browser refuses to
   * submit a form with a number between two steps, and no other field could be saved.
   */
  const temperatureStep = $derived.by(() => {
    const decimals = String(data?.settings.temperature ?? "").split(".")[1]?.length ?? 0;
    return Number(`1e-${Math.max(2, decimals)}`);
  });
  /** With no provider chosen, the server's may be Anthropic: the API does not say which one it is. */
  const mayBeAnthropic = $derived(
    provider === "anthropic" || (!provider && !!data?.providers.includes("anthropic"))
  );
</script>

<div data-testid="agent-run-settings">
  <Card>
    <CardHeader>
      <CardTitle level={2}>{t("agentRunSettings.title")}</CardTitle>
      <p class="text-xs text-kitsuden-subtle">{t("agentRunSettings.help")}</p>
    </CardHeader>
    <CardContent>
      {#if loading}
        <Skeleton lines={4} />
      {:else if error}
        <EmptyState
          variant="error"
          size="sm"
          title={t("agentRunSettings.errorLoading")}
          description={error}
          onRetry={load}
        />
      {:else if data}
        <form
          id="agent-run-form"
          onsubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <div class="grid grid-cols-1 md:grid-cols-3 gap-3 items-start">
            <Field
              label={t("agentRunSettings.steps")}
              hint={t("agentRunSettings.stepsHelp", {
                value: data.effective.maxSteps,
                cap: data.caps.maxSteps,
              })}
            >
              <NumberInput
                id="run-steps"
                min={1}
                max={50}
                bind:value={maxSteps}
                placeholder={t("agentRunSettings.default")}
              />
            </Field>
            <Field
              label={t("agentRunSettings.length")}
              hint={t("agentRunSettings.lengthHelp", {
                value: data.effective.maxOutputTokens,
                cap: data.caps.maxOutputTokens,
              })}
            >
              <NumberInput
                id="run-length"
                min={256}
                max={32000}
                bind:value={maxOutputTokens}
                placeholder={t("agentRunSettings.default")}
              />
            </Field>
            <Field
              label={t("agentRunSettings.temperature")}
              hint={t("agentRunSettings.temperatureHelp", { value: data.effective.temperature })}
            >
              <NumberInput
                id="run-temperature"
                min={0}
                max={2}
                step={temperatureStep}
                bind:value={temperature}
                placeholder={t("agentRunSettings.default")}
              />
            </Field>
            <Field label={t("agentRunSettings.provider")} hint={t("agentRunSettings.providerHelp")}>
              <Select
                id="run-provider"
                bind:value={provider}
                placeholder={t("agentRunSettings.providerServer")}
                options={providerOptions}
              />
            </Field>
            <Field label={t("agentRunSettings.model")} hint={t("agentRunSettings.modelHelp")}>
              <Input
                id="run-model"
                maxlength={100}
                bind:value={model}
                placeholder={t("agentRunSettings.modelDefault")}
              />
            </Field>
            <Field label={t("agentRunSettings.toolset")} hint={t("agentRunSettings.toolsetHelp")}>
              <Input
                id="run-toolset"
                list="run-toolsets"
                maxlength={500}
                bind:value={toolset}
                placeholder={t("agentRunSettings.toolsetNone")}
              />
            </Field>
          </div>
          <datalist id="run-toolsets">
            {#each kons as option (option)}
              <option value={option}></option>
            {/each}
          </datalist>
          {#if savedWithoutKey && provider === savedWithoutKey}
            <p class="text-xs text-kitsuden-danger mt-3" role="status">
              {t("agentRunSettings.providerWithoutKey", {
                provider: PROVIDER_NAME[savedWithoutKey] ?? savedWithoutKey,
              })}
            </p>
          {/if}
          {#if mayBeAnthropic}
            <p class="text-xs text-kitsuden-subtle mt-3" role="status">
              {t("agentRunSettings.anthropic")}
            </p>
          {/if}
          <SaveBar
            form="agent-run-form"
            sticky={false}
            {dirty}
            {saving}
            error={saveError ?? undefined}
            disableWhenClean
            saveLabel={t("agentRunSettings.save")}
            cancelLabel={t("record.discard")}
            onCancel={dirty ? discard : undefined}
          />
        </form>
      {/if}
    </CardContent>
  </Card>
</div>
