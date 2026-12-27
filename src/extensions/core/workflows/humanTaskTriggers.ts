/**
 * The trigger types `human-task` (a task was created) and `human-task-due`
 * (an open task reached its `dueIn`). Workflows use them to tell assignees
 * about their tasks.
 *
 * Tasks of a workflow that itself starts on one of these triggers never fire
 * them, or it would start itself for each of its own tasks. A loop through
 * other workflows (`start-workflow`) ends at the dispatch depth limit, because
 * the started runs count as children of the run that created the task.
 *
 * @module
 */

import type { ExtensionContext, HitlApi, HitlChange, HitlTaskRecord, Logger } from "@ext/types";
import { portalTaskUrl, WORKFLOW_TASK_SOURCE } from "@shared/portal";
import { type Static, Type } from "@sinclair/typebox";
import * as dagRunStore from "./dagRunStore";
import { runInRunScope } from "./runLineage";
import type { DagWorkflowDefinition } from "./schemas";

/** Trigger type fired for every new task. */
export const TASK_CREATED_TRIGGER = "human-task";

/** Trigger type fired once when a task is still open at its due time. */
export const TASK_DUE_TRIGGER = "human-task-due";

/** Payload schema of both triggers (`{{trigger.payload}}`). */
export const HumanTaskPayloadSchema = Type.Object({
  taskId: Type.String({ description: "ID of the task" }),
  title: Type.String({ description: "Title of the task" }),
  priority: Type.Union([Type.Literal("low"), Type.Literal("normal"), Type.Literal("high")], {
    description: "Priority of the task",
  }),
  createdAt: Type.String({ description: "ISO timestamp of when the task was created" }),
  dueAt: Type.Union([Type.String(), Type.Null()], {
    description: "ISO timestamp of when the task is due, or null",
  }),
  assignees: Type.Object({
    users: Type.Array(Type.String(), { description: "Assigned usernames" }),
    roles: Type.Array(Type.String(), { description: "Assigned role names" }),
  }),
  workflow: Type.Union(
    [
      Type.Object({
        workflowRunId: Type.String({ description: "Run that created the task" }),
        workflowName: Type.String({ description: "Workflow that created the task" }),
        stepSlug: Type.String({ description: "Slug of the humanTask step" }),
      }),
      Type.Null(),
    ],
    { description: "The workflow step that created the task, or null for a task of another source" },
  ),
  url: Type.String({ description: "Link to the task in the portal; empty while PORTAL_PUBLIC_URL is not set" }),
});

/** Payload of both triggers. */
export type HumanTaskPayload = Static<typeof HumanTaskPayloadSchema>;

/** The part of the trigger docs both types share. */
const SHARED_DOCS = `Tasks of workflows that start on \`human-task\` or \`human-task-due\` themselves never fire these triggers, so a notification workflow cannot start itself in a loop.

Payload (\`trigger.payload\`):

- \`taskId\`, \`title\`, \`priority\` (\`low\`, \`normal\`, \`high\`)
- \`createdAt\`, \`dueAt\`: ISO timestamps; \`dueAt\` is null for a task without due time
- \`assignees\`: \`{ users, roles }\`, lists of usernames and role names
- \`workflow\`: \`{ workflowRunId, workflowName, stepSlug }\` of the step that created the task
- \`url\`: link to the task in the portal; empty while \`PORTAL_PUBLIC_URL\` is not set

The payload has neither the task's text nor its form: people read them in the portal.

Example \`notify-ntfy\` step: \`"title": "{{trigger.payload.title}}"\`, \`"message": "A task is waiting for you."\`, \`"click": "{{trigger.payload.url}}"\`. To notify only some people, branch first, e.g. with an \`if\` step on \`{{trigger.payload.priority}}\`.
`;

/** Dependencies of {@link installHumanTaskTriggers}. */
export interface HumanTaskTriggerDeps {
  /** The extension's trigger type registry. */
  triggerTypes: Pick<ExtensionContext["triggerTypes"], "register" | "fire">;
  hitl: Pick<HitlApi, "subscribe" | "describeUser">;
  /** Looks up a loaded workflow definition by name. */
  getWorkflowDefinition: (name: string) => DagWorkflowDefinition | undefined;
  /** The portal's public URL (`PORTAL_PUBLIC_URL`), empty when not set. */
  portalUrl: string;
  log: Logger;
}

/** The workflow step that created a task, or null for a task of another source. */
function originOf(task: HitlTaskRecord): HumanTaskPayload["workflow"] {
  if (task.source.kind !== WORKFLOW_TASK_SOURCE) return null;
  const { workflow, stepSlug } = task.source.ref as { workflow?: unknown; stepSlug?: unknown };
  return { workflowRunId: task.source.id, workflowName: String(workflow ?? ""), stepSlug: String(stepSlug ?? "") };
}

/**
 * Registers both trigger types and fires them for task changes.
 *
 * @param deps - Trigger registry, HITL service, definition lookup, portal URL, logger
 * @returns A function that stops firing (call on shutdown)
 */
export function installHumanTaskTriggers(deps: HumanTaskTriggerDeps): () => void {
  const { triggerTypes, hitl, log } = deps;

  triggerTypes.register(TASK_CREATED_TRIGGER, {
    label: "Task created",
    description: "Fires for every new human task, e.g. to notify the assignees.",
    icon: "UserCheckIcon",
    outputSchema: HumanTaskPayloadSchema,
    docs: `Fires once for every human task a workflow creates in the portal. Every enabled workflow with this trigger starts, so one workflow can notify people about the tasks of all others. Reassigning a task does not fire it again. ${SHARED_DOCS}`,
  });
  triggerTypes.register(TASK_DUE_TRIGGER, {
    label: "Task due",
    description: "Fires once when a human task is still open at its due time, e.g. as a reminder.",
    icon: "UserCheckIcon",
    outputSchema: HumanTaskPayloadSchema,
    docs: `Fires once when a human task is still open \`dueIn\` milliseconds after it was created. Tasks whose \`humanTask\` step sets no \`dueIn\` never fire it; a \`timeout\` alone does not count, because the task ends then. ${SHARED_DOCS}`,
  });

  async function fire(type: string, task: HitlTaskRecord): Promise<void> {
    const workflow = originOf(task);
    const trigger = workflow && deps.getWorkflowDefinition(workflow.workflowName)?.trigger.type;
    if (trigger === TASK_CREATED_TRIGGER || trigger === TASK_DUE_TRIGGER) {
      log.debug(`Task ${task.id} does not fire "${type}": its workflow starts on tasks itself`);
      return;
    }
    const payload: HumanTaskPayload = {
      taskId: task.id,
      title: task.title,
      priority: task.priority,
      createdAt: new Date(task.createdAt).toISOString(),
      dueAt: task.dueAt === null ? null : new Date(task.dueAt).toISOString(),
      assignees: {
        users: task.assignees.users.flatMap((id) => hitl.describeUser(id)?.username ?? []),
        roles: task.assignees.roles,
      },
      workflow,
      url: deps.portalUrl ? portalTaskUrl(deps.portalUrl, task.id) : "",
    };
    // The started runs belong to whoever the creating run belongs to.
    const start = () => triggerTypes.fire(type, payload, { initiatorUserId: task.createdBy ?? undefined });
    const parent = workflow && dagRunStore.get(workflow.workflowRunId);
    await (parent ? runInRunScope(parent.id, parent.dispatchDepth, start) : start());
  }

  return hitl.subscribe(({ type, task }: HitlChange) => {
    if (type === "updated") return;
    const trigger = type === "created" ? TASK_CREATED_TRIGGER : TASK_DUE_TRIGGER;
    fire(trigger, task).catch((err) => log.error(`Could not fire the ${trigger} trigger for task ${task.id}:`, err));
  });
}
