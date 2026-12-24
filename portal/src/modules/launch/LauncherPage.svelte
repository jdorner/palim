<!-- Starts one workflow: fill in its form, e.g. with photos, and send. Then the page of the submission opens. -->
<script lang="ts">
import { Button } from "@palim/ui";
import ArrowLeftIcon from "phosphor-svelte/lib/ArrowLeftIcon";
import { tick, untrack } from "svelte";
import { ApiError } from "$app/api";
import { checkAnswer, describeErrors, focusFirstError, shownFields } from "$app/form/answer";
import FormFields from "$app/form/FormFields.svelte";
import { FormUploads } from "$app/form/uploads.svelte";
import { carryOver, initialValues } from "$app/form/values";
import { t } from "$app/i18n.svelte";
import { randomId } from "$app/randomId";
import { router } from "$app/router.svelte";
import { toast } from "$lib/toast.svelte";
import { type FormError, type FormField, prefill } from "$shared/forms";
import { PORTAL_FORM_CHANGED } from "$shared/portal";
import { launchers } from "./store.svelte";

let { params }: { params: Record<string, string> } = $props();

let values = $state<Record<string, unknown>>({});
let fieldErrors = $state<Record<string, string>>({});
let submitting = $state(false);
let message = $state<string | null>(null);

/** Identifies this submission: sending it again, e.g. after a lost connection, starts nothing new. */
let clientKey = randomId();
/** The form the current values were entered in. */
let entered: { name: string; fields: FormField[] } | null = null;

if (!launchers.loaded) void launchers.load();

const launcher = $derived(launchers.items.find((item) => item.name === params.name) ?? null);
const fields = $derived(shownFields(launcher?.form ?? null));
const prefilled = $derived(prefill(launcher?.form ?? null));
const uploads = $derived(new FormUploads(`/api/portal/workflows/${encodeURIComponent(params.name ?? "")}`));

// Unsent files go when the page closes.
$effect(() => {
  const current = uploads;
  return () => current.clear();
});

// Fresh values for another launcher; a changed form keeps what still fits.
$effect(() => {
  if (!launcher) return;
  const next = { name: launcher.name, fields };
  untrack(() => {
    if (entered?.name === next.name) {
      values = carryOver(entered.fields, next.fields, values, prefilled.values);
      uploads.keepOnly(values);
    } else {
      startOver(next.fields);
    }
    entered = next;
  });
});

/** Empties the form for a new submission. */
function startOver(next: FormField[]) {
  clientKey = randomId();
  values = initialValues(next, prefilled.values);
  fieldErrors = {};
  message = null;
}

/** Shows refused values, from the own check or the server's. */
async function showErrors(errors: ReturnType<typeof describeErrors>) {
  fieldErrors = errors.fields;
  message = errors.summary;
  await tick();
  focusFirstError(fields, fieldErrors);
}

async function submit() {
  if (!launcher || submitting) return;
  message = null;
  fieldErrors = {};
  const { data, errors } = checkAnswer(launcher.form, values);
  if (errors) {
    await showErrors(errors);
    return;
  }

  submitting = true;
  let refused: FormError[] | undefined;
  try {
    const { submissionId } = await launchers.start(launcher.name, { data, formHash: launcher.formHash, clientKey });
    uploads.sent();
    toast.success(t("launch.sent"));
    // Its page shows how it goes on, and the first task when one waits for the user.
    router.navigate(`/submissions/${encodeURIComponent(submissionId)}`, true);
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) message = t("launch.notAvailable");
    else if (err instanceof ApiError && err.code === PORTAL_FORM_CHANGED) {
      await launchers.load();
      message = t("launch.formChanged");
    } else if (err instanceof ApiError && err.status === 409) message = t("launch.notConfigured");
    else if (err instanceof ApiError && err.status === 422 && err.details?.length) {
      refused = err.details;
    } else {
      message = t("launch.submitFailed", { message: err instanceof Error ? err.message : String(err) });
    }
  } finally {
    submitting = false;
  }
  // After the inputs are enabled again, so the first one can take the focus.
  if (refused) await showErrors(describeErrors(fields, refused));
}
</script>

<div class="space-y-5">
  {#if launchers.items.length !== 1}
    <a
      href="#/start"
      class="inline-flex items-center gap-1 text-sm text-muted-foreground no-underline hover:text-foreground"
    >
      <ArrowLeftIcon size={14} aria-hidden="true" />
      {t("launch.back")}
    </a>
  {/if}

  {#if launchers.error && !launchers.loaded}
    <div class="error-card space-y-2" role="alert">
      <p class="error-card-message">{t("launch.loadFailed", { message: launchers.error })}</p>
      <Button size="sm" variant="outline" onclick={() => launchers.load()}>{t("launch.retry")}</Button>
    </div>
  {:else if !launchers.loaded}
    <p class="py-8 text-center text-sm text-muted-foreground">{t("app.loading")}</p>
  {:else if !launcher}
    <p class="rounded-lg border p-4 text-sm">{t("launch.notAvailable")}</p>
  {:else}
    <header class="space-y-1">
      <h2 class="text-xl font-semibold leading-tight">{launcher.title}</h2>
      {#if launcher.description}
        <p class="whitespace-pre-wrap text-sm text-muted-foreground">{launcher.description}</p>
      {/if}
    </header>

    <form
      class="space-y-5"
      onsubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      {#if fields.length > 0 || launcher.form.layout?.length}
        <section class="space-y-4 rounded-lg border p-4">
          <FormFields
            form={launcher.form}
            {fields}
            bind:values
            {uploads}
            bind:errors={fieldErrors}
            hints={prefilled.hints}
            disabled={submitting}
          />
        </section>
      {/if}

      <!-- Pinned above the phone tab bar (h-14 + safe area), at the bottom on larger screens. -->
      <div
        class="sticky bottom-[calc(3.5rem+env(safe-area-inset-bottom))] -mx-4 space-y-2 border-t bg-background/95 px-4 py-3 backdrop-blur sm:bottom-0 sm:mx-0 sm:border-t-0 sm:px-0"
      >
        {#if message}
          <p class="text-sm text-destructive" role="alert">{message}</p>
        {/if}
        <Button type="submit" class="w-full sm:w-auto" disabled={submitting}>
          {submitting ? t("launch.submitting") : t("launch.submit")}
        </Button>
      </div>
    </form>
  {/if}
</div>
