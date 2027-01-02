<script lang="ts">
  /**
   * The automation rule editor (docs/automation.md)
   * ============================================================================
   *
   * WHEN an event (or a cron, or by hand) · IF its conditions · THEN the steps. Steps that do work
   * take their handler from the catalog and a JSON config; `core:branch` and `core:wait` have their
   * own form, because they decide the shape of the rule: a branch jumps forward to a step with an
   * id (or ends the rule), a wait parks the rest for a while. The flow column draws the result.
   *
   * A saved rule can be tried: the dry run fills every step from a sample event and says which
   * path it takes, without sending or writing anything.
   */
  import { t } from "$lib/i18n";
  import {
    Alert,
    Badge,
    Button,
    Dialog,
    Field,
    Input,
    Select,
    Switch,
    Textarea,
    toast,
  } from "tallao";
  import { ArrowDown, ArrowUp, GitBranch, Hourglass, Play, Plus, Trash2 } from "lucide-svelte";
  import { BRANCH_HANDLER, RULE_END, WAIT_HANDLER } from "@kitsuden/shared";
  import ConditionRows from "./ConditionRows.svelte";
  import {
    emptyRule,
    emptyStep,
    fromRule,
    laterTargets,
    toRule,
    type EditableRule,
    type RuleDraft,
    type StepDraft,
  } from "./rule-draft";

  const API = import.meta.env.VITE_API_URL ?? "";

  interface CatalogEvent {
    name: string;
    source: string;
    description: string;
    payload: Record<string, string>;
  }
  interface CatalogHandler {
    id: string;
    source: string;
    label: string;
    description: string;
    config: Record<string, string>;
  }
  interface DryRunStep {
    handler: string;
    id?: string;
    config: Record<string, unknown>;
    preview?: unknown;
    problem?: string;
    skipped?: boolean;
    afterWait?: boolean;
  }
  interface DryRun {
    wouldRun: boolean;
    conditions: {
      passed: boolean;
      outcomes: Array<{
        condition: { field: string; op: string };
        actual?: unknown;
        passed: boolean;
      }>;
    };
    steps: DryRunStep[];
    note?: string;
  }

  interface Props {
    open: boolean;
    /** The rule to edit, or `null` for a new one. */
    rule: EditableRule | null;
    onSaved: () => void;
    /** A new rule opens listening to this event (an incoming webhook's `webhook:<slug>`). */
    initialEvent?: string | null;
  }

  let { open = $bindable(), rule, onSaved, initialEvent = null }: Props = $props();

  let draft = $state<RuleDraft>(emptyRule());
  let events = $state<CatalogEvent[]>([]);
  let handlers = $state<CatalogHandler[]>([]);
  let catalogError = $state<string | null>(null);
  let saving = $state(false);
  let problem = $state<string | null>(null);
  // Editing: the list rows carry no steps, so the stored rule is read whole when the dialog opens.
  let loading = $state(false);
  let loadError = $state<string | null>(null);

  let sampleEvent = $state("");
  let samplePayload = $state("{}");
  let trying = $state(false);
  let dryRun = $state<DryRun | null>(null);
  let dryRunError = $state<string | null>(null);

  // A new draft each time the dialog opens: on another rule, or on a new one.
  let openedFor: string | null | undefined = undefined;
  $effect(() => {
    if (!open) {
      openedFor = undefined;
      return;
    }
    const key = rule?.id ?? null;
    if (openedFor === key) return;
    openedFor = key;
    draft = rule ? fromRule(rule) : emptyRule();
    if (!rule && initialEvent) draft.eventName = initialEvent;
    problem = null;
    dryRun = null;
    dryRunError = null;
    sampleEvent = draft.eventName;
    samplePayload = "{}";
    loadError = null;
    void loadCatalog();
    if (rule) void loadRule(rule.id);
  });

  async function errorOf(res: Response): Promise<string> {
    const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    const text = body?.error ?? body?.detail ?? body?.title ?? body?.message;
    return typeof text === "string" && text ? text : `HTTP ${res.status}`;
  }

  async function loadRule(id: string) {
    loading = true;
    try {
      const res = await fetch(`${API}/api/actions/${encodeURIComponent(id)}`, {
        credentials: "include",
      });
      if (!res.ok) throw new Error(await errorOf(res));
      const stored = (await res.json()) as Partial<EditableRule> | null;
      if (typeof stored?.name !== "string" || typeof stored.trigger !== "string") {
        throw new Error(`HTTP ${res.status}: not a rule`);
      }
      if (openedFor !== id) return;
      draft = fromRule(stored as EditableRule);
      sampleEvent = draft.eventName;
    } catch (err) {
      if (openedFor === id) loadError = err instanceof Error ? err.message : String(err);
    } finally {
      if (openedFor === id) loading = false;
    }
  }

  async function loadCatalog() {
    catalogError = null;
    try {
      const res = await fetch(`${API}/api/automation/catalog`, { credentials: "include" });
      if (!res.ok) throw new Error(await errorOf(res));
      const data = (await res.json()) as { events: CatalogEvent[]; handlers: CatalogHandler[] };
      events = data.events ?? [];
      handlers = data.handlers ?? [];
    } catch (err) {
      catalogError = err instanceof Error ? err.message : String(err);
    }
  }

  const handlerById = $derived(new Map(handlers.map((h) => [h.id, h])));

  const eventOptions = $derived.by(() => {
    const options = events.map((e) => ({ value: e.name, label: `${e.name} · ${e.source}` }));
    // A stored event the catalog no longer lists (its kon was removed) stays visible.
    if (draft.eventName && !events.some((e) => e.name === draft.eventName)) {
      options.unshift({ value: draft.eventName, label: draft.eventName });
    }
    return options;
  });

  const handlerOptions = $derived.by(() => {
    const options = handlers.map((h) => ({ value: h.id, label: `${h.label} · ${h.id}` }));
    for (const step of draft.steps) {
      if (step.handler && !handlers.some((h) => h.id === step.handler)) {
        options.push({ value: step.handler, label: step.handler });
      }
    }
    return options;
  });

  const selectedEvent = $derived(events.find((e) => e.name === draft.eventName));

  function addStep(handler?: string) {
    draft.steps = [
      ...draft.steps,
      emptyStep(handler ?? handlers.find((h) => h.source !== "core")?.id ?? "core:webhook"),
    ];
  }

  function removeStep(index: number) {
    draft.steps = draft.steps.filter((_, i) => i !== index);
  }

  function moveStep(index: number, by: -1 | 1) {
    const to = index + by;
    if (to < 0 || to >= draft.steps.length) return;
    const next = [...draft.steps];
    [next[index], next[to]] = [next[to]!, next[index]!];
    draft.steps = next;
  }

  function changeHandler(step: StepDraft, handler: string) {
    const fresh = emptyStep(handler);
    Object.assign(step, { ...fresh, key: step.key, id: step.id, handler });
  }

  function targetOptions(index: number) {
    return [
      { value: "", label: t("ruleEditor.nextStep") },
      { value: RULE_END, label: t("ruleEditor.endRule") },
      ...laterTargets(draft.steps, index).map((s) => ({
        value: s.id,
        label: t("ruleEditor.goToStep", { n: s.position + 1, id: s.id }),
      })),
    ];
  }

  /** Where a branch goes, in words, for the flow column. */
  function targetLabel(target: string, index: number): string {
    if (target === "") {
      return index + 1 < draft.steps.length
        ? t("ruleEditor.stepN", { n: index + 2 })
        : t("ruleEditor.endRule");
    }
    if (target === RULE_END) return t("ruleEditor.endRule");
    const at = draft.steps.findIndex((s) => s.id.trim() === target);
    return at >= 0 ? t("ruleEditor.stepNamed", { n: at + 1, id: target }) : target;
  }

  const built = $derived(toRule(draft));

  async function save(e?: Event) {
    e?.preventDefault();
    if ("problem" in built) {
      problem = built.problem;
      return;
    }
    saving = true;
    problem = null;
    try {
      const body = rule
        ? {
            name: built.rule.name,
            description: built.rule.description ?? null,
            trigger: built.rule.trigger,
            triggerConfig: built.rule.triggerConfig,
            config: built.rule.config,
          }
        : { ...built.rule, status: "active" };
      const res = await fetch(`${API}/api/actions${rule ? `/${rule.id}` : ""}`, {
        method: rule ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error(await errorOf(res));
      toast.success(rule ? t("ruleEditor.saved") : t("ruleEditor.created"));
      open = false;
      onSaved();
    } catch (err) {
      problem = err instanceof Error ? err.message : String(err);
    } finally {
      saving = false;
    }
  }

  async function tryRule() {
    if (!rule) return;
    let payload: unknown;
    try {
      payload = JSON.parse(samplePayload || "{}");
    } catch {
      dryRunError = t("ruleEditor.payloadNotJson");
      return;
    }
    trying = true;
    dryRunError = null;
    dryRun = null;
    try {
      const res = await fetch(`${API}/api/automation/actions/${rule.id}/dry-run`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ event: sampleEvent || undefined, payload }),
      });
      if (!res.ok) throw new Error(await errorOf(res));
      dryRun = (await res.json()) as DryRun;
    } catch (err) {
      dryRunError = err instanceof Error ? err.message : String(err);
    } finally {
      trying = false;
    }
  }

  function samplePayloadFromEvent() {
    const fields = selectedEvent?.payload ?? {};
    samplePayload = JSON.stringify(
      Object.fromEntries(Object.keys(fields).map((k) => [k, ""])),
      null,
      2
    );
    sampleEvent = draft.eventName;
  }

  const json = (value: unknown) => JSON.stringify(value, null, 2);
</script>

<Dialog
  bind:open
  title={rule ? t("ruleEditor.editTitle") : t("ruleEditor.newTitle")}
  description={t("ruleEditor.description")}
  size="2xl"
>
  <form id="rule-form" class="kitsuden-rule" onsubmit={save}>
    {#if loadError}
      <Alert variant="error" title={t("ruleEditor.loadFailed")}>{loadError}</Alert>
    {:else if loading}
      <p class="kitsuden-rule-hint" role="status">{t("ruleEditor.loading")}</p>
    {/if}
    {#if catalogError}
      <Alert variant="warning" title={t("ruleEditor.catalogFailed")}>{catalogError}</Alert>
    {/if}

    <div class="kitsuden-rule-row">
      <Field label={t("ruleEditor.name")} required>
        <Input bind:value={draft.name} required placeholder={t("ruleEditor.namePlaceholder")} />
      </Field>
      <Field label={t("common.description")}>
        <Input bind:value={draft.description} placeholder={t("actionsView.whatThisActionDoes")} />
      </Field>
    </div>

    <section class="kitsuden-rule-section">
      <h3>{t("ruleEditor.when")}</h3>
      <div class="kitsuden-rule-row">
        <Field label={t("actionsView.trigger")}>
          <Select
            bind:value={draft.trigger}
            options={[
              { value: "event", label: t("actionsView.systemEvent") },
              { value: "cron", label: t("actionsView.cronSchedule") },
              { value: "manual", label: t("actionsView.manualOnly") },
            ]}
          />
        </Field>
        {#if draft.trigger === "event"}
          <Field label={t("actionsView.eventName")} hint={selectedEvent?.description}>
            <Select
              bind:value={draft.eventName}
              options={eventOptions}
              placeholder={t("ruleEditor.chooseEvent")}
            />
          </Field>
        {:else if draft.trigger === "cron"}
          <Field label={t("actionsView.cronExpression")}>
            <Input bind:value={draft.cronExpression} placeholder="0 * * * *" class="font-mono" />
          </Field>
        {/if}
      </div>
      {#if selectedEvent && Object.keys(selectedEvent.payload).length > 0}
        <p class="kitsuden-rule-hint">
          {t("ruleEditor.payloadFields")}
          {#each Object.keys(selectedEvent.payload) as field, i (field)}{i > 0 ? ", " : ""}<code>
              {field}
            </code>{/each}
        </p>
      {/if}
    </section>

    <section class="kitsuden-rule-section">
      <h3>{t("ruleEditor.if")}</h3>
      <p class="kitsuden-rule-hint">{t("ruleEditor.ifHint")}</p>
      <ConditionRows
        bind:conditions={draft.conditions}
        bind:match={draft.match}
        fieldExample="amount"
      />
    </section>

    <section class="kitsuden-rule-section">
      <h3>{t("ruleEditor.then")}</h3>
      <ol class="kitsuden-steps">
        {#each draft.steps as step, index (step.key)}
          {@const handler = handlerById.get(step.handler)}
          <li
            class="kitsuden-step"
            class:is-flow={step.handler === BRANCH_HANDLER || step.handler === WAIT_HANDLER}
          >
            <div class="kitsuden-step-head">
              <Badge size="sm" variant="secondary">{index + 1}</Badge>
              {#if step.handler === BRANCH_HANDLER}
                <GitBranch size={16} aria-hidden="true" />
              {:else if step.handler === WAIT_HANDLER}
                <Hourglass size={16} aria-hidden="true" />
              {/if}
              <div class="kitsuden-step-handler">
                <Select
                  bind:value={() => step.handler, (v) => changeHandler(step, v ?? step.handler)}
                  options={handlerOptions}
                  aria-label={t("ruleEditor.handler")}
                />
              </div>
              <div class="kitsuden-step-id">
                <Input
                  bind:value={step.id}
                  placeholder={t("ruleEditor.idPlaceholder")}
                  class="font-mono"
                  aria-label={t("ruleEditor.stepId")}
                />
              </div>
              <Button
                variant="ghost"
                size="sm"
                disabled={index === 0}
                onclick={() => moveStep(index, -1)}
                ariaLabel={t("ruleEditor.moveUp")}
              >
                <ArrowUp size={14} aria-hidden="true" />
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={index === draft.steps.length - 1}
                onclick={() => moveStep(index, 1)}
                ariaLabel={t("ruleEditor.moveDown")}
              >
                <ArrowDown size={14} aria-hidden="true" />
              </Button>
              <Button
                variant="danger-ghost"
                size="sm"
                disabled={draft.steps.length === 1}
                onclick={() => removeStep(index)}
                ariaLabel={t("ruleEditor.removeStep")}
              >
                <Trash2 size={14} aria-hidden="true" />
              </Button>
            </div>

            {#if step.handler === BRANCH_HANDLER}
              <p class="kitsuden-rule-hint">{t("ruleEditor.branchHint")}</p>
              <ConditionRows
                bind:conditions={step.conditions}
                bind:match={step.match}
                fieldExample="event.amount"
              />
              <div class="kitsuden-rule-row">
                <Field label={t("ruleEditor.whenTrue")}>
                  <Select bind:value={step.then} options={targetOptions(index)} />
                </Field>
                <Field label={t("ruleEditor.whenFalse")}>
                  <Select bind:value={step.else} options={targetOptions(index)} />
                </Field>
              </div>
            {:else if step.handler === WAIT_HANDLER}
              <p class="kitsuden-rule-hint">{t("ruleEditor.waitHint")}</p>
              <div class="kitsuden-rule-row">
                <Field label={t("ruleEditor.waitMode")}>
                  <Select
                    bind:value={step.waitMode}
                    options={[
                      { value: "duration", label: t("ruleEditor.waitFor") },
                      { value: "until", label: t("ruleEditor.waitUntil") },
                    ]}
                  />
                </Field>
                {#if step.waitMode === "duration"}
                  <Field label={t("ruleEditor.amount")}>
                    <Input bind:value={step.amount} type="number" min="1" />
                  </Field>
                  <Field label={t("ruleEditor.unit")}>
                    <Select
                      bind:value={step.unit}
                      options={[
                        { value: "minutes", label: t("ruleEditor.minutes") },
                        { value: "hours", label: t("ruleEditor.hours") },
                        { value: "days", label: t("ruleEditor.days") },
                        { value: "seconds", label: t("ruleEditor.seconds") },
                      ]}
                    />
                  </Field>
                {:else}
                  <Field label={t("ruleEditor.untilDate")} hint={t("ruleEditor.untilHint")}>
                    <Input
                      bind:value={step.until}
                      placeholder={"{{event.dueAt}}"}
                      class="font-mono"
                    />
                  </Field>
                {/if}
              </div>
            {:else}
              {#if handler}
                <p class="kitsuden-rule-hint">{handler.description}</p>
              {/if}
              <Field label={t("ruleEditor.config")} hint={t("ruleEditor.configHint")}>
                <Textarea bind:value={step.configText} rows={4} class="font-mono" />
              </Field>
              {#if handler && Object.keys(handler.config).length > 0}
                <dl class="kitsuden-step-keys">
                  {#each Object.entries(handler.config) as [key, what] (key)}
                    <dt><code>{key}</code></dt>
                    <dd>{what}</dd>
                  {/each}
                </dl>
              {/if}
              <Switch
                bind:checked={step.continueOnError}
                label={t("ruleEditor.continueOnError")}
                size="sm"
              />
            {/if}
          </li>
        {/each}
      </ol>
      <div class="kitsuden-step-add">
        <Button variant="secondary" size="sm" onclick={() => addStep()}>
          <Plus size={14} aria-hidden="true" />
          {t("ruleEditor.addStep")}
        </Button>
        <Button variant="ghost" size="sm" onclick={() => addStep(BRANCH_HANDLER)}>
          <GitBranch size={14} aria-hidden="true" />
          {t("ruleEditor.addBranch")}
        </Button>
        <Button variant="ghost" size="sm" onclick={() => addStep(WAIT_HANDLER)}>
          <Hourglass size={14} aria-hidden="true" />
          {t("ruleEditor.addWait")}
        </Button>
      </div>
    </section>

    <section class="kitsuden-rule-section">
      <h3>{t("ruleEditor.flow")}</h3>
      <ol class="kitsuden-flow">
        {#each draft.steps as step, index (step.key)}
          <li>
            <span class="kitsuden-flow-n">{index + 1}</span>
            {#if step.handler === BRANCH_HANDLER}
              <span>
                {t("ruleEditor.flowBranch", {
                  yes: targetLabel(step.then, index),
                  no: targetLabel(step.else, index),
                })}
              </span>
            {:else if step.handler === WAIT_HANDLER}
              <span>
                {step.waitMode === "until"
                  ? t("ruleEditor.flowWaitUntil", { until: step.until || "…" })
                  : t("ruleEditor.flowWait", {
                      amount: step.amount,
                      unit: t(
                        `ruleEditor.${Number(step.amount) === 1 ? step.unit.slice(0, -1) : step.unit}`
                      ),
                    })}
              </span>
            {:else}
              <span>{handlerById.get(step.handler)?.label ?? step.handler}</span>
            {/if}
            {#if step.id.trim()}<code>{step.id.trim()}</code>{/if}
          </li>
        {/each}
        <li class="kitsuden-flow-end">
          <span class="kitsuden-flow-n">■</span>{t("ruleEditor.endRule")}
        </li>
      </ol>
      {#if "problem" in built}
        <Alert variant="warning">{built.problem}</Alert>
      {/if}
    </section>

    {#if rule}
      <section class="kitsuden-rule-section">
        <h3>{t("ruleEditor.tryIt")}</h3>
        <p class="kitsuden-rule-hint">{t("ruleEditor.tryHint")}</p>
        <div class="kitsuden-rule-row">
          <Field label={t("actionsView.eventName")}>
            <Input bind:value={sampleEvent} class="font-mono" />
          </Field>
          <div class="kitsuden-rule-actions">
            <Button
              variant="ghost"
              size="sm"
              onclick={samplePayloadFromEvent}
              disabled={!selectedEvent}
            >
              {t("ruleEditor.fillFields")}
            </Button>
          </div>
        </div>
        <Field label={t("ruleEditor.samplePayload")}>
          <Textarea bind:value={samplePayload} rows={4} class="font-mono" />
        </Field>
        <div>
          <Button variant="secondary" size="sm" loading={trying} onclick={tryRule}>
            <Play size={14} aria-hidden="true" />
            {t("ruleEditor.runDry")}
          </Button>
        </div>
        {#if dryRunError}
          <Alert variant="error">{dryRunError}</Alert>
        {/if}
        {#if dryRun}
          <div class="kitsuden-dry">
            <p>
              <Badge variant={dryRun.wouldRun ? "success" : "warning"}>
                {dryRun.wouldRun ? t("ruleEditor.wouldRun") : t("ruleEditor.wouldNotRun")}
              </Badge>
            </p>
            {#each dryRun.conditions.outcomes as outcome, i (i)}
              <p class="kitsuden-rule-hint">
                <Badge size="sm" variant={outcome.passed ? "success" : "error"}>
                  {outcome.passed ? t("ruleEditor.holds") : t("ruleEditor.fails")}
                </Badge>
                <code>{outcome.condition.field} {outcome.condition.op}</code>
                {t("ruleEditor.found", { value: json(outcome.actual) ?? "undefined" })}
              </p>
            {/each}
            <ol class="kitsuden-dry-steps">
              {#each dryRun.steps as step, i (i)}
                <li class:is-skipped={step.skipped}>
                  <div class="kitsuden-step-head">
                    <Badge size="sm" variant="secondary">{i + 1}</Badge>
                    <code>{step.handler}</code>
                    {#if step.id}<code>{step.id}</code>{/if}
                    {#if step.skipped}
                      <Badge size="sm" variant="default">{t("ruleEditor.offPath")}</Badge>
                    {/if}
                    {#if step.afterWait}
                      <Badge size="sm" variant="info">{t("ruleEditor.afterWait")}</Badge>
                    {/if}
                    {#if step.problem}
                      <Badge size="sm" variant="error">{t("ruleEditor.problem")}</Badge>
                    {/if}
                  </div>
                  {#if step.problem}<p class="kitsuden-rule-hint">{step.problem}</p>{/if}
                  {#if step.preview !== undefined}
                    <pre>{json(step.preview)}</pre>
                  {:else if !step.skipped}
                    <pre>{json(step.config)}</pre>
                  {/if}
                </li>
              {/each}
            </ol>
            {#if dryRun.note}<p class="kitsuden-rule-hint">{dryRun.note}</p>{/if}
          </div>
        {/if}
      </section>
    {/if}

    {#if problem}
      <Alert variant="error" title={t("ruleEditor.notSaved")}>{problem}</Alert>
    {/if}
  </form>

  {#snippet footer()}
    <Button variant="ghost" onclick={() => (open = false)}>{t("common.cancel")}</Button>
    <Button
      type="submit"
      form="rule-form"
      loading={saving}
      disabled={saving || loading || loadError !== null || "problem" in built}
    >
      {rule ? t("ruleEditor.save") : t("common.create")}
    </Button>
  {/snippet}
</Dialog>

<style>
  .kitsuden-rule {
    display: flex;
    flex-direction: column;
    gap: 1.25rem;
  }
  .kitsuden-rule-section {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
  }
  .kitsuden-rule-section h3 {
    font-size: 0.75rem;
    font-weight: 600;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--color-text-muted, currentColor);
    margin: 0;
  }
  .kitsuden-rule-row {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(12rem, 1fr));
    gap: 0.75rem;
    align-items: end;
  }
  .kitsuden-rule-actions {
    display: flex;
    align-items: end;
    padding-bottom: 0.25rem;
  }
  .kitsuden-rule-hint {
    font-size: 0.8125rem;
    color: var(--color-text-muted, currentColor);
    margin: 0;
  }
  .kitsuden-steps,
  .kitsuden-dry-steps {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
  }
  .kitsuden-step,
  .kitsuden-dry-steps li {
    display: flex;
    flex-direction: column;
    gap: 0.625rem;
    padding: 0.875rem;
    border: 1px solid var(--color-border, rgba(127, 127, 127, 0.25));
    border-radius: 0.625rem;
  }
  .kitsuden-step.is-flow {
    border-style: dashed;
  }
  .kitsuden-dry-steps li.is-skipped {
    opacity: 0.55;
  }
  .kitsuden-step-head {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    flex-wrap: wrap;
  }
  .kitsuden-step-handler {
    flex: 2 1 14rem;
  }
  .kitsuden-step-id {
    flex: 1 1 8rem;
  }
  .kitsuden-step-keys {
    display: grid;
    grid-template-columns: max-content 1fr;
    gap: 0.25rem 0.75rem;
    font-size: 0.8125rem;
    margin: 0;
  }
  .kitsuden-step-keys dd {
    margin: 0;
    color: var(--color-text-muted, currentColor);
  }
  .kitsuden-step-add {
    display: flex;
    gap: 0.5rem;
    flex-wrap: wrap;
  }
  .kitsuden-flow {
    list-style: none;
    margin: 0;
    padding: 0 0 0 0.25rem;
    display: flex;
    flex-direction: column;
    gap: 0.375rem;
    border-left: 2px solid var(--color-border, rgba(127, 127, 127, 0.25));
  }
  .kitsuden-flow li {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    font-size: 0.875rem;
    padding-left: 0.5rem;
  }
  .kitsuden-flow-n {
    display: inline-grid;
    place-items: center;
    min-width: 1.5rem;
    height: 1.5rem;
    border-radius: 999px;
    font-size: 0.75rem;
    font-variant-numeric: tabular-nums;
    background: var(--color-surface-2, rgba(127, 127, 127, 0.12));
  }
  .kitsuden-flow-end {
    color: var(--color-text-muted, currentColor);
  }
  .kitsuden-dry {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }
  pre {
    margin: 0;
    font-size: 0.75rem;
    white-space: pre-wrap;
    word-break: break-word;
  }
</style>
