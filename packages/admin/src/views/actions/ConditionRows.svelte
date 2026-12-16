<script lang="ts">
  /**
   * The conditions of a trigger or of a `core:branch` step (docs/automation.md#conditions): field,
   * operator and value per row. The value is read as JSON when it parses (`500`, `true`,
   * `["a","b"]`) and as text otherwise, which is what the rule engine compares.
   */
  import { t } from "$lib/i18n";
  import { Button, Input, Select } from "tallao";
  import { Plus, X } from "lucide-svelte";
  import { RULE_OPERATORS } from "@kitsuden/shared";
  import type { ConditionDraft } from "./rule-draft";

  interface Props {
    conditions: ConditionDraft[];
    match: "all" | "any";
    /** What a field looks like here: `amount` in a trigger, `event.amount` in a branch. */
    fieldExample: string;
  }

  let { conditions = $bindable(), match = $bindable(), fieldExample }: Props = $props();

  const operators = $derived(
    RULE_OPERATORS.map((op) => ({ value: op, label: t(`ruleEditor.op_${op}`) }))
  );

  function add() {
    conditions = [...conditions, { field: "", op: "eq", value: "" }];
  }

  function remove(index: number) {
    conditions = conditions.filter((_, i) => i !== index);
  }
</script>

<div class="kitsuden-conditions">
  {#if conditions.length > 1}
    <Select
      size="sm"
      width="auto"
      bind:value={match}
      options={[
        { value: "all", label: t("ruleEditor.matchAll") },
        { value: "any", label: t("ruleEditor.matchAny") },
      ]}
    />
  {/if}
  {#each conditions as condition, index (index)}
    <div class="kitsuden-condition">
      <Input
        bind:value={condition.field}
        placeholder={fieldExample}
        class="font-mono"
        aria-label={t("ruleEditor.field")}
      />
      <Select size="md" bind:value={condition.op} options={operators} />
      <Input
        bind:value={condition.value}
        placeholder={condition.op === "exists"
          ? t("ruleEditor.existsHint")
          : t("ruleEditor.valueHint")}
        aria-label={t("ruleEditor.value")}
      />
      <Button
        variant="ghost"
        size="sm"
        onclick={() => remove(index)}
        ariaLabel={t("ruleEditor.removeCondition")}
      >
        <X size={14} aria-hidden="true" />
      </Button>
    </div>
  {/each}
  <div>
    <Button variant="ghost" size="sm" onclick={add}>
      <Plus size={14} aria-hidden="true" />
      {t("ruleEditor.addCondition")}
    </Button>
  </div>
</div>

<style>
  .kitsuden-conditions {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }
  .kitsuden-condition {
    display: grid;
    grid-template-columns: minmax(8rem, 2fr) minmax(7rem, 1fr) minmax(6rem, 2fr) auto;
    gap: 0.5rem;
    align-items: center;
  }
  @media (max-width: 640px) {
    .kitsuden-condition {
      grid-template-columns: 1fr 1fr;
    }
  }
</style>
