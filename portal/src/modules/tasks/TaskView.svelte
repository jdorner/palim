<!-- A single task: details, the answer form, and its history. Shown on its own page and on the page of a submission. -->
<script lang="ts">
import { Markdown } from "@comark/svelte";
import { Badge, Button } from "@palim/ui";
import breaks from "comark/plugins/breaks";
import CaretRightIcon from "phosphor-svelte/lib/CaretRightIcon";
import { tick } from "svelte";
import { ApiError } from "$app/api";
import { session } from "$app/auth.svelte";
import { checkAnswer, describeErrors, displayValue, focusFirstError, shownFields } from "$app/form/answer";
import { clearDraft, type Draft, loadDraft, saveDraft } from "$app/form/drafts";
import FormFields from "$app/form/FormFields.svelte";
import LayoutTable from "$app/form/LayoutTable.svelte";
import { FormUploads } from "$app/form/uploads.svelte";
import { carryOver, initialValues } from "$app/form/values";
import { i18n, t } from "$app/i18n.svelte";
import { Textarea } from "$lib/components/ui/textarea";
import { createMarkdownPlugins, MARKDOWN_PARSER_OPTIONS } from "$lib/ui/markdownPlugins";
import { columnFields, type FormError, isHiddenColumn, prefill } from "$shared/forms";
import type { HumanTaskDetail, HumanTaskOutcome } from "$shared/portal";
import { dueText, eventText, isUrgent, outcomeLabel, userName } from "./labels";
import { tasks } from "./store.svelte";

interface Props {
  /** Task ID. */
  id: string;
  /** Part of another page: without assignees and history. */
  embedded?: boolean;
}

let { id, embedded = false }: Props = $props();

let task = $state<HumanTaskDetail | null>(null);
let loadError = $state<string | null>(null);
let values = $state<Record<string, unknown>>({});
let fieldErrors = $state<Record<string, string>>({});
let comment = $state("");
let submitting = $state(false);
let message = $state<{ kind: "error" | "info"; text: string } | null>(null);
/** The inputs the task was opened with: equal inputs are no draft. */
let start: Draft | null = null;

// Task bodies come from workflow definitions and runs: no raw HTML, `security` last.
// `breaks`: a workflow writes one line per value ("Amount: 579 €"), so each line break is kept.
const plugins = createMarkdownPlugins([breaks()]);

const fields = $derived(shownFields(task?.form ?? null));
const prefilled = $derived(prefill(task?.form ?? null));
const uploads = $derived(new FormUploads(`/api/portal/tasks/${encodeURIComponent(id)}`));

// Unsent files go when the page closes.
$effect(() => {
  const current = uploads;
  return () => current.clear();
});

/** Loads the task; `keepInput` keeps the entered values that still fit the form. */
async function load(taskId: string, keepInput = false) {
  try {
    const next = await tasks.fetchTask(taskId);
    // Another task was opened in the meantime.
    if (taskId !== id) return;
    const nextFields = shownFields(next.form);
    const preset = prefill(next.form).values;
    const userId = session.user?.id;
    if (keepInput) {
      values = carryOver(fields, nextFields, values, preset);
    } else {
      const initial = initialValues(nextFields, preset);
      start = { values: initial, comment: "" };
      const draft = userId && next.status === "open" ? loadDraft(userId, taskId, nextFields) : null;
      values = { ...initial, ...draft?.values };
      if (draft) comment = draft.comment;
    }
    if (userId && next.status !== "open") clearDraft(userId, taskId);
    uploads.keepOnly(values);
    task = next;
    loadError = null;
  } catch (err) {
    task = null;
    loadError =
      err instanceof ApiError && err.status === 404
        ? t("tasks.notAvailable")
        : t("tasks.loadFailed", { message: err instanceof Error ? err.message : String(err) });
  }
}

$effect(() => {
  const taskId = id;
  message = null;
  comment = "";
  fieldErrors = {};
  void load(taskId);
});

// What is typed into an open task is kept in this browser until it is sent.
$effect(() => {
  const input = { values: $state.snapshot(values), comment };
  const userId = session.user?.id;
  if (task?.status !== "open" || !start || !userId || submitting) return;
  saveDraft(userId, task.id, fields, input, start);
});

// Live updates of this task (answered elsewhere, cancelled, reassigned).
$effect(() => {
  const change = tasks.changed;
  if (change && change.id === id && !submitting) void load(change.id, true);
});

/** Shows refused values, from the own check or the server's. */
async function showErrors(errors: ReturnType<typeof describeErrors>) {
  fieldErrors = errors.fields;
  message = { kind: "error", text: errors.summary };
  await tick();
  focusFirstError(fields, fieldErrors);
}

async function answer(outcome: HumanTaskOutcome) {
  if (!task) return;
  message = null;
  fieldErrors = {};
  const { data, errors } = checkAnswer(task.form, values, outcome.requiresForm !== false, outcome.id);
  if (errors) {
    await showErrors(errors);
    return;
  }
  if ((task.requireComment || outcome.requiresComment) && comment.trim() === "") {
    message = {
      kind: "error",
      text: task.requireComment ? t("tasks.commentMissing") : t("tasks.commentMissingFor", { outcome: outcome.label }),
    };
    document.getElementById("task-comment")?.focus();
    return;
  }

  submitting = true;
  let refused: FormError[] | undefined;
  try {
    await tasks.complete(task, {
      outcome: outcome.id,
      ...(task.form ? { data } : {}),
      comment: comment.trim() || null,
    });
    uploads.sent();
    if (session.user) clearDraft(session.user.id, task.id);
    message = { kind: "info", text: t("tasks.answered") };
    await load(task.id, true);
  } catch (err) {
    if (err instanceof ApiError && err.status === 409) {
      await load(task.id, true);
      message = { kind: "error", text: task?.status === "open" ? t("tasks.changed") : t("tasks.alreadyHandled") };
    } else if (err instanceof ApiError && err.status === 404) {
      message = { kind: "error", text: t("tasks.notAvailable") };
    } else if (err instanceof ApiError && err.status === 422 && err.details?.length) {
      refused = err.details;
    } else {
      message = {
        kind: "error",
        text: t("tasks.submitFailed", { message: err instanceof Error ? err.message : String(err) }),
      };
    }
  } finally {
    submitting = false;
  }
  // After the inputs are enabled again, so the first one can take the focus.
  if (refused) await showErrors(describeErrors(fields, refused));
}

/** API path of a file the task shows. */
const taskFileUrl = (fileId: string) =>
  `/api/portal/tasks/${encodeURIComponent(id)}/files/${encodeURIComponent(fileId)}`;

/** Renders a context value. */
function contextValue(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

const outcomeVariant = (o: HumanTaskOutcome) =>
  o.style === "primary" ? "default" : o.style === "danger" ? "destructive" : "outline";
</script>

<div class="space-y-5">
  {#if loadError}
    <div class="error-card" role="alert"><p class="error-card-message">{loadError}</p></div>
  {:else if !task}
    <p class="py-8 text-center text-sm text-muted-foreground">{t("app.loading")}</p>
  {:else}
    {const due = $derived(dueText(task))}
    <header class="space-y-2">
      <h2 class="text-xl font-semibold leading-tight">{task.title}</h2>
      <div class="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <Badge variant={task.status === "open" ? "default" : "outline"} class="px-1.5 py-0">
          {t(`tasks.status.${task.status}`)}
        </Badge>
        {#if task.priority !== "normal"}
          <Badge variant={task.priority === "high" ? "warning-outline" : "outline"} class="px-1.5 py-0">
            {t(task.priority === "high" ? "tasks.priorityHigh" : "tasks.priorityLow")}
          </Badge>
        {/if}
        <span>{i18n.current.format.date(task.createdAt)}</span>
        {#if due}
          <span class={isUrgent(task) ? "font-medium text-destructive" : ""}>· {due}</span>
        {/if}
      </div>
    </header>

    {#if task.body}
      <div class="task-markdown"><Markdown value={task.body} options={MARKDOWN_PARSER_OPTIONS} {plugins} /></div>
    {/if}

    {#if task.context && Object.keys(task.context).length > 0}
      <section class="space-y-2">
        <h3 class="text-sm font-semibold">{t("tasks.details")}</h3>
        <dl class="grid grid-cols-[minmax(0,auto)_1fr] gap-x-4 gap-y-1 rounded-lg border p-3 text-sm">
          {#each Object.entries(task.context) as [key, value] (key)}
            <dt class="text-muted-foreground">{key}</dt>
            <dd class="min-w-0 break-words">{contextValue(value)}</dd>
          {/each}
        </dl>
      </section>
    {/if}

    {#if task.canRespond}
      <section class="space-y-4 rounded-lg border p-4">
        {#if fields.length > 0 || task.form?.layout?.length}
          <h3 class="text-sm font-semibold">{t("tasks.form")}</h3>
          <FormFields
            form={task.form}
            {fields}
            fileUrl={taskFileUrl}
            bind:values
            {uploads}
            bind:errors={fieldErrors}
            hints={prefilled.hints}
            disabled={submitting}
          />
        {/if}
        <div class="space-y-1">
          <label class="text-xs font-medium text-muted-foreground" for="task-comment">
            {task.requireComment ? t("tasks.commentRequired") : t("tasks.comment")}
          </label>
          <Textarea
            id="task-comment"
            rows={3}
            placeholder={task.requireComment ? "" : t("tasks.commentPlaceholder")}
            bind:value={comment}
            disabled={submitting}
            size="lg"
          />
        </div>
        {#if message}
          <p class="text-sm {message.kind === "error" ? "text-destructive" : "text-muted-foreground"}" role="alert">
            {message.text}
          </p>
        {/if}
        <div class="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          {#each task.outcomes as outcome (outcome.id)}
            <Button variant={outcomeVariant(outcome)} disabled={submitting} onclick={() => answer(outcome)}>
              {submitting ? t("tasks.submitting") : outcome.label}
            </Button>
          {/each}
        </div>
      </section>
    {:else}
      <section class="space-y-2 rounded-lg border p-4 text-sm">
        {#if message}
          <p class={message.kind === "error" ? "text-destructive" : "text-muted-foreground"} role="alert">
            {message.text}
          </p>
        {/if}
        {#if task.completion}
          <p>
            <span class="font-medium">{t("tasks.answer")}:</span>
            {t("tasks.answeredBy", {
              outcome: outcomeLabel(task, task.completion.outcome),
              user: userName(task.completion.by),
              time: i18n.current.format.date(task.completion.at),
            })}
          </p>
          {#if task.completion.comment}
            <p class="whitespace-pre-wrap text-muted-foreground">{task.completion.comment}</p>
          {/if}
          {#if task.completion.data && typeof task.completion.data === "object"}
            <dl class="grid grid-cols-[minmax(0,auto)_1fr] gap-x-4 gap-y-1">
              {#each Object.entries(task.completion.data as Record<string, unknown>) as [key, value] (key)}
                {const field = $derived(fields.find((f) => f.key === key))}
                {const text = $derived(displayValue(field, value))}
                {#if field?.kind === "table" && Array.isArray(value)}
                  {const columns = $derived(columnFields(field).filter((c) => !isHiddenColumn(c)))}
                  <dt class="col-span-2 text-muted-foreground">{field.label}</dt>
                  <dd class="col-span-2 min-w-0">
                    <LayoutTable
                      block={{
                        type: "table",
                        rows: value,
                        columns: columns.map((c) => ({ key: c.key, title: c.label })),
                      }}
                      format={(key, cell) =>
                        displayValue(
                          columns.find((c) => c.key === key),
                          cell,
                        )}
                    />
                  </dd>
                {:else if text}
                  <dt class="text-muted-foreground">{field?.label ?? key}</dt>
                  <dd class="min-w-0 break-words whitespace-pre-wrap">{text}</dd>
                {/if}
              {/each}
            </dl>
          {/if}
        {:else}
          <p class="text-muted-foreground">{t("tasks.noLongerOpen", { status: t(`tasks.status.${task.status}`) })}</p>
        {/if}
      </section>
    {/if}

    {#if !embedded}
      <details class="group">
        <summary
          class="inline-flex cursor-pointer list-none items-center gap-1 rounded text-sm text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden"
        >
          <CaretRightIcon size={14} class="transition-transform group-open:rotate-90" aria-hidden="true" />
          {t("tasks.moreDetails")}
        </summary>
        <div class="mt-3 space-y-5">
          <section class="space-y-2">
            <h3 class="text-sm font-semibold">{t("tasks.assignedTo")}</h3>
            <div class="flex flex-wrap gap-1.5">
              {#each task.assignees.users as user (user.id)}
                <Badge variant="secondary" class="font-normal">{userName(user)}</Badge>
              {/each}
              {#each task.assignees.roles as role (role)}
                <Badge variant="secondary" class="font-normal">{t("tasks.role", { role })}</Badge>
              {/each}
            </div>
          </section>

          <section class="space-y-2">
            <h3 class="text-sm font-semibold">{t("tasks.history")}</h3>
            <ol class="space-y-1 text-xs text-muted-foreground">
              {#each task.history as entry, i (i)}
                <li class="flex gap-2">
                  <span class="shrink-0 tabular-nums">{i18n.current.format.date(entry.at)}</span>
                  <span class="min-w-0 wrap-break-word">{eventText(entry)}</span>
                </li>
              {/each}
            </ol>
          </section>
        </div>
      </details>
    {/if}
  {/if}
</div>
