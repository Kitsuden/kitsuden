<!--
  Import records from a CSV into a list (the action of its empty state).

    File      a CSV with a header row (`,` or `;`, as a spreadsheet saves it)
    Columns   each column goes to the field with its name or label; it can be changed or
              skipped. Required fields left without a column are said before importing
    Preview   the first rows as they will be saved, and the rows that cannot be read
    Import    one record at a time through the list's source (the same API and the same
              checks as the form), with progress; the rows the API refused, with its reason

  Nothing is written until "Import" is pressed. At most MAX_ROWS rows per file.
-->
<script lang="ts">
  import { t } from "$lib/i18n";
  import {
    csvMapping,
    csvRecords,
    parseCsv,
    type CsvRecords,
    type ImportField,
  } from "$lib/list/csv";
  import type { RecordSource } from "$lib/list/source";
  import {
    Alert,
    Button,
    Dialog,
    FileUpload,
    Progress,
    Select,
    type SelectOption,
  } from "$lib/tallao";

  const MAX_ROWS = 1000;

  interface Props {
    open?: boolean;
    source: RecordSource;
    /** Something was created: the list reloads. */
    onImported?: (count: number) => void;
  }

  let { open = $bindable(false), source, onImported }: Props = $props();

  const fields = $derived<ImportField[]>(
    source.formFields
      .map((f) => {
        const def = f as unknown as {
          key?: string;
          name?: string;
          label?: string;
          type?: string;
          isRequired?: boolean;
        };
        const key = def.key ?? def.name ?? "";
        return {
          key,
          label: def.label ?? key,
          type: def.type ?? "text",
          required: def.isRequired === true,
        };
      })
      .filter((f) => f.key)
  );

  let fileName = $state<string | null>(null);
  let rows = $state<string[][]>([]);
  let mapping = $state<(string | null)[]>([]);
  let readError = $state<string | null>(null);
  let phase = $state<"choose" | "map" | "importing" | "done">("choose");
  let progress = $state(0);
  let created = $state(0);
  let refused = $state<{ line: number; message: string }[]>([]);

  const header = $derived(rows[0] ?? []);
  const parsed = $derived<CsvRecords>(
    rows.length > 1 ? csvRecords(rows, mapping, fields) : { records: [], errors: [] }
  );
  const missing = $derived(
    fields.filter((f) => f.required && !mapping.includes(f.key)).map((f) => f.label)
  );
  const options = $derived<SelectOption[]>([
    { value: "", label: t("importCsv.skip") },
    ...fields.map((f) => ({ value: f.key, label: f.label })),
  ]);

  function reset() {
    fileName = null;
    rows = [];
    mapping = [];
    readError = null;
    phase = "choose";
    progress = 0;
    created = 0;
    refused = [];
  }

  $effect(() => {
    if (!open) reset();
  });

  async function read(files: File[]) {
    const file = files[0];
    if (!file) return;
    readError = null;
    try {
      const all = parseCsv(await file.text());
      if (all.length < 2) {
        readError = t("importCsv.empty");
        return;
      }
      if (all.length - 1 > MAX_ROWS) {
        readError = t("importCsv.tooMany", { max: MAX_ROWS, n: all.length - 1 });
        return;
      }
      fileName = file.name;
      rows = all;
      mapping = csvMapping(all[0]!, fields);
      phase = "map";
    } catch (e) {
      readError = (e as Error)?.message || t("importCsv.unreadable");
    }
  }

  async function run() {
    const records = parsed.records;
    phase = "importing";
    progress = 0;
    created = 0;
    refused = [...parsed.errors];
    for (const record of records) {
      try {
        await source.create(record.values);
        created += 1;
      } catch (e) {
        refused = [...refused, { line: record.line, message: (e as Error)?.message || "?" }];
      }
      progress += 1;
    }
    phase = "done";
    if (created > 0) onImported?.(created);
  }
</script>

<Dialog
  bind:open
  title={t("importCsv.title", { name: source.label })}
  description={fileName ?? t("importCsv.description")}
  size="2xl"
  closeLabel={t("importCsv.close")}
>
  {#if phase === "choose"}
    <FileUpload
      accept=".csv,text/csv"
      chooseLabel={t("importCsv.choose")}
      dropLabel={t("importCsv.drop")}
      onfiles={read}
    />
    <p class="kitsuden-import-hint">
      {t("importCsv.hint", { fields: fields.map((f) => f.label).join(", ") })}
    </p>
    {#if readError}<Alert variant="error">{readError}</Alert>{/if}
  {:else if phase === "map"}
    <div class="kitsuden-import">
      <p class="kitsuden-import-summary ta-num">
        {t(rows.length - 1 === 1 ? "importCsv.summaryOne" : "importCsv.summary", {
          rows: rows.length - 1,
          matched: mapping.filter(Boolean).length,
          columns: header.length,
        })}
      </p>
      <table class="kitsuden-import-map">
        <caption class="sr-only">{t("importCsv.columns")}</caption>
        <thead>
          <tr>
            <th scope="col">{t("importCsv.column")}</th>
            <th scope="col">{t("importCsv.field")}</th>
            <th scope="col">{t("importCsv.example")}</th>
          </tr>
        </thead>
        <tbody>
          {#each header as column, i (i)}
            <tr>
              <th scope="row">{column || t("importCsv.unnamed", { n: i + 1 })}</th>
              <td>
                <Select
                  aria-label={t("importCsv.fieldFor", { column: column || i + 1 })}
                  bind:value={() => mapping[i] ?? "", (v) => (mapping[i] = v || null)}
                  {options}
                />
              </td>
              <td class="kitsuden-import-example">{rows[1]?.[i] ?? ""}</td>
            </tr>
          {/each}
        </tbody>
      </table>

      {#if missing.length > 0}
        <Alert variant="warning">
          {t("importCsv.missingRequired", { fields: missing.join(", ") })}
        </Alert>
      {/if}
      {#if parsed.errors.length > 0}
        <Alert
          variant="warning"
          title={t(
            parsed.errors.length === 1 ? "importCsv.unreadableRowsOne" : "importCsv.unreadableRows",
            { n: parsed.errors.length }
          )}
        >
          <ul class="kitsuden-import-errors">
            {#each parsed.errors.slice(0, 5) as e (e.line)}
              <li>{t("importCsv.line", { n: e.line })}: {e.message}</li>
            {/each}
          </ul>
        </Alert>
      {/if}
    </div>
  {:else if phase === "importing"}
    <Progress
      value={progress}
      max={parsed.records.length}
      label={t("importCsv.importing")}
      valueText={t("importCsv.progress", { n: progress, total: parsed.records.length })}
    />
  {:else}
    <Alert
      variant={refused.length === 0 ? "success" : "warning"}
      title={t("importCsv.done", { n: created })}
    >
      {#if refused.length > 0}
        <p>
          {t(refused.length === 1 ? "importCsv.refusedOne" : "importCsv.refused", {
            n: refused.length,
          })}
        </p>
        <ul class="kitsuden-import-errors">
          {#each refused.slice(0, 10) as e (e.line)}
            <li>{t("importCsv.line", { n: e.line })}: {e.message}</li>
          {/each}
        </ul>
      {/if}
    </Alert>
  {/if}

  {#snippet footer()}
    {#if phase === "map"}
      <Button variant="ghost" onclick={reset}>{t("importCsv.another")}</Button>
      <Button disabled={parsed.records.length === 0 || missing.length > 0} onclick={run}>
        {t(parsed.records.length === 1 ? "importCsv.importOne" : "importCsv.import", {
          n: parsed.records.length,
        })}
      </Button>
    {:else if phase === "done"}
      <Button onclick={() => (open = false)}>{t("importCsv.close")}</Button>
    {:else if phase === "choose"}
      <Button variant="ghost" onclick={() => (open = false)}>{t("common.cancel")}</Button>
    {/if}
  {/snippet}
</Dialog>

<style>
  .kitsuden-import {
    display: flex;
    flex-direction: column;
    gap: 1rem;
  }
  .kitsuden-import-hint,
  .kitsuden-import-summary {
    margin: 0.75rem 0 0;
    font-size: 0.8125rem;
    color: rgb(var(--ta-text-dim));
  }
  .kitsuden-import-summary {
    margin: 0;
  }
  .kitsuden-import-map {
    width: 100%;
    border-collapse: collapse;
    font-size: 0.8125rem;
  }
  .kitsuden-import-map th,
  .kitsuden-import-map td {
    padding: 0.375rem 0.5rem;
    text-align: left;
    border-bottom: 1px solid rgb(var(--ta-border));
    vertical-align: middle;
  }
  .kitsuden-import-map thead th {
    font-size: 0.75rem;
    font-weight: 600;
    color: rgb(var(--ta-text-dim));
  }
  .kitsuden-import-map tbody th {
    font-weight: 500;
    max-width: 12rem;
    overflow-wrap: anywhere;
  }
  .kitsuden-import-example {
    max-width: 14rem;
    color: rgb(var(--ta-text-dim));
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .kitsuden-import-errors {
    margin: 0.25rem 0 0;
    padding-left: 1rem;
    font-size: 0.8125rem;
  }
</style>
