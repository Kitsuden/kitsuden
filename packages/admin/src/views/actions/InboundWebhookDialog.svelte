<script lang="ts">
  /**
   * InboundWebhookDialog.svelte: create an incoming webhook, or show the address of one
   *
   * An incoming webhook is a `webhook_in` action (docs/automation.md, "Incoming webhooks"). The
   * dialog has two faces: the form, and what to give the provider (the address, the secret, the
   * event a rule listens to). An existing webhook opens on the second one.
   */
  import { t } from "$lib/i18n";
  import { Check, Copy } from "lucide-svelte";
  import { Alert, Button, Dialog, Field, Input, Select, toast } from "tallao";
  import {
    emptyInboundWebhook,
    inboundAddress,
    inboundEvent,
    inboundProblem,
    newSecret,
    slugOf,
    toInboundAction,
    type InboundAuth,
    type InboundScheme,
    type InboundWebhookDraft,
  } from "./inbound-webhook-draft";

  const API = import.meta.env.VITE_API_URL ?? "";

  interface Props {
    open: boolean;
    /** An existing webhook: the dialog only shows where it listens. */
    existing?: { name: string; slug: string } | null;
    onSaved?: () => void;
    /** "Create a rule for it": the parent opens the rule editor on this event. */
    onCreateRule?: (eventName: string) => void;
  }

  let { open = $bindable(), existing = null, onSaved, onCreateRule }: Props = $props();

  const freshSecret = () => newSecret((bytes) => crypto.getRandomValues(bytes));

  let draft = $state<InboundWebhookDraft>(emptyInboundWebhook(""));
  let saving = $state(false);
  let error = $state<string | null>(null);
  /** Set once the webhook exists: the dialog shows what to give the provider. */
  let created = $state<{ name: string; slug: string; secret: string | null } | null>(null);
  let copied = $state<string | null>(null);

  $effect(() => {
    if (!open) return;
    error = null;
    copied = null;
    if (existing) {
      created = { name: existing.name, slug: existing.slug, secret: null };
    } else {
      created = null;
      draft = emptyInboundWebhook(freshSecret());
    }
  });

  const slug = $derived(slugOf(draft));
  const problem = $derived(inboundProblem(draft));
  const origin = $derived(typeof window === "undefined" ? "" : window.location.origin);

  const PROBLEM_TEXT = {
    name: () => t("inboundWebhook.problemName"),
    slug: () => t("inboundWebhook.problemSlug"),
    secret: () => t("inboundWebhook.problemSecret"),
    standardSecret: () => t("inboundWebhook.problemStandardSecret"),
  };

  async function save(e: Event) {
    e.preventDefault();
    if (problem) return;
    saving = true;
    error = null;
    try {
      const res = await fetch(`${API}/api/actions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify(toInboundAction(draft)),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
        const message = typeof body?.error === "string" ? body.error : `HTTP ${res.status}`;
        throw new Error(message);
      }
      created = { name: draft.name.trim(), slug, secret: draft.secret };
      onSaved?.();
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    } finally {
      saving = false;
    }
  }

  async function copy(what: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      copied = what;
      setTimeout(() => (copied = copied === what ? null : copied), 2000);
    } catch {
      toast.error(t("inboundWebhook.copyFailed"));
    }
  }
</script>

<Dialog
  bind:open
  title={created ? created.name : t("inboundWebhook.newTitle")}
  description={created ? t("inboundWebhook.readyHint") : t("inboundWebhook.newHint")}
  size="lg"
>
  {#if created}
    {@const address = inboundAddress(created.slug, API, origin)}
    {@const eventName = inboundEvent(created.slug)}
    <div class="kitsuden-hook">
      {#snippet line(id: string, label: string, value: string, hint?: string)}
        <Field {label} {hint}>
          <div class="kitsuden-hook-line">
            <Input {value} readonly class="font-mono" />
            <Button
              variant="secondary"
              onclick={() => copy(id, value)}
              aria-label={t("inboundWebhook.copy", { what: label })}
            >
              {#if copied === id}
                <Check size={16} aria-hidden="true" />
              {:else}
                <Copy size={16} aria-hidden="true" />
              {/if}
            </Button>
          </div>
        </Field>
      {/snippet}

      {@render line(
        "address",
        t("inboundWebhook.address"),
        address,
        t("inboundWebhook.addressHint")
      )}
      {#if created.secret}
        {@render line("secret", t("inboundWebhook.secret"), created.secret)}
        <Alert variant="warning">{t("inboundWebhook.secretOnce")}</Alert>
      {/if}
      {@render line("event", t("inboundWebhook.event"), eventName, t("inboundWebhook.eventHint"))}
    </div>
  {:else}
    <form id="inbound-webhook-form" onsubmit={save} class="kitsuden-hook">
      {#if error}
        <Alert variant="error" title={t("inboundWebhook.saveFailed")}>{error}</Alert>
      {/if}
      <Field label={t("inboundWebhook.name")} required>
        <Input bind:value={draft.name} required placeholder={t("inboundWebhook.namePlaceholder")} />
      </Field>
      <Field
        label={t("inboundWebhook.slug")}
        hint={slug ? inboundAddress(slug, API, origin) : t("inboundWebhook.slugHint")}
      >
        <Input bind:value={draft.slug} placeholder={slug || "billing"} class="font-mono" />
      </Field>
      <div class="kitsuden-hook-row">
        <Field label={t("inboundWebhook.auth")}>
          <Select
            bind:value={draft.authType}
            options={[
              { value: "hmac" satisfies InboundAuth, label: t("inboundWebhook.authHmac") },
              { value: "bearer" satisfies InboundAuth, label: t("inboundWebhook.authBearer") },
            ]}
          />
        </Field>
        {#if draft.authType === "hmac"}
          <Field label={t("inboundWebhook.scheme")}>
            <Select
              bind:value={draft.signatureScheme}
              options={[
                { value: "body" satisfies InboundScheme, label: t("inboundWebhook.schemeBody") },
                { value: "stripe" satisfies InboundScheme, label: "Stripe" },
                {
                  value: "standard-webhooks" satisfies InboundScheme,
                  label: "Standard Webhooks (Svix)",
                },
              ]}
            />
          </Field>
        {/if}
      </div>
      <Field
        label={t("inboundWebhook.secret")}
        hint={draft.signatureScheme === "standard-webhooks" && draft.authType === "hmac"
          ? t("inboundWebhook.secretStandardHint")
          : t("inboundWebhook.secretHint")}
        required
      >
        <div class="kitsuden-hook-line">
          <Input bind:value={draft.secret} required class="font-mono" autocomplete="off" />
          <Button variant="secondary" onclick={() => (draft.secret = freshSecret())}>
            {t("inboundWebhook.generate")}
          </Button>
        </div>
      </Field>
      {#if problem && draft.name}
        <Alert variant="warning">{PROBLEM_TEXT[problem]()}</Alert>
      {/if}
    </form>
  {/if}

  {#snippet footer()}
    {#if created}
      {#if onCreateRule}
        <Button
          variant="secondary"
          onclick={() => {
            const eventName = inboundEvent(created!.slug);
            open = false;
            onCreateRule?.(eventName);
          }}
        >
          {t("inboundWebhook.createRule")}
        </Button>
      {/if}
      <Button onclick={() => (open = false)}>{t("inboundWebhook.done")}</Button>
    {:else}
      <Button variant="ghost" onclick={() => (open = false)}>{t("common.cancel")}</Button>
      <Button
        type="submit"
        form="inbound-webhook-form"
        loading={saving}
        disabled={saving || problem !== null}
      >
        {saving ? t("actionsView.creating") : t("common.create")}
      </Button>
    {/if}
  {/snippet}
</Dialog>

<style>
  .kitsuden-hook {
    display: flex;
    flex-direction: column;
    gap: 1rem;
  }
  .kitsuden-hook-row {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(12rem, 1fr));
    gap: 1rem;
  }
  .kitsuden-hook-line {
    display: flex;
    gap: 0.5rem;
    align-items: center;
  }
  .kitsuden-hook-line :global(input) {
    flex: 1;
    min-width: 0;
  }
</style>
