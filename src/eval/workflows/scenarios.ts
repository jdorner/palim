/**
 * Scenarios of the workflow design eval (`bun run eval:workflows`).
 *
 * Each scenario is one chat message that contains every decision, so the
 * agent can write the workflow without an interview. The checks are computed
 * from the written definition (see `checks.ts`), never from the chat text.
 *
 * @module
 */

/** What a scenario expects from the written workflow. */
export interface ScenarioExpectations {
  /**
   * `required`: an `iterator` with at least one `agent` step in its body.
   * `forbidden`: no `iterator` at all.
   */
  loop: "required" | "forbidden";
  /** Step types the workflow must contain at least once. */
  stepTypes?: string[];
  /**
   * Whether an agent step's result must have fixed fields when another step
   * reads a field of it. False where handing on free text is the right design (one
   * summary that a notification sends as is); the `schema` check is then skipped.
   */
  structuredHandoff: boolean;
  /**
   * Result fields of an agent step that the prompt says may be empty. Each
   * must appear in an agent `outputSchema` with the hint `"any"`, the only
   * hint that accepts `null`. Omit when no field may be empty.
   */
  nullableFields?: string[];
  /**
   * Whether the workflow reports counts or totals over a loop's items. They
   * must come from template functions (`count`, `sum`, `where`) after the
   * loop, so the `count` check fails when an agent step reads the aggregated
   * results.
   */
  countWithFunctions?: boolean;
  /**
   * A portal workflow: a `portal` trigger with a form, exactly one `humanTask`
   * outside any loop, and a reply that says to save the workflow once in the
   * editor (the portal starts it only then).
   */
  portal?: PortalExpectations;
  /**
   * The workflow notifies people about portal tasks: it starts on this trigger
   * type, and a step uses the link to the task from the payload. The prompt
   * must not name the trigger, so the check tells whether the agent finds it.
   */
  taskTrigger?: "human-task" | "human-task-due";
  /**
   * Example tasks, and the `notify-ntfy` topics the workflow must reach for
   * each: the `routing` check evaluates the workflow's branches with them.
   */
  routes?: TaskRoute[];
  /**
   * The assignees of the existing workflow's task should be notified, which the
   * `humanTask` step does by itself: apart from turning `notify` on where it is
   * off, nothing may be written.
   */
  notifiesItself?: true;
}

/** An example task of a notification scenario. */
export interface TaskRoute {
  priority: "low" | "normal" | "high";
  roles: string[];
  /** The topics that must get a message, sorted. */
  topics: string[];
}

/** What a portal scenario expects beyond the trigger, the task and the save hint. */
export interface PortalExpectations {
  /** The portal form must have a file field (one file or several). */
  files: boolean;
  /**
   * The task lets a person check extracted entries: its form has a table field
   * prefilled through `initial`, and its layout shows the files (`files` block).
   */
  reviewTable: boolean;
}

/** One eval scenario. */
export interface Scenario {
  /** Short id, shown in the result table. */
  name: string;
  /** The single user message sent to the chat agent. */
  prompt: string;
  /**
   * A workflow the deployment already has. The request then is about something
   * it should be extended for: `checks` apply to it after the turn, and the
   * `extend` check fails when the agent writes a second workflow or drops a
   * step of this one (unless `checks.notifiesItself` is set).
   */
  existing?: { name: string; steps: Record<string, unknown>; [key: string]: unknown };
  /** The answer when the agent ends its turn without writing anything (default: a plain go-ahead; null for none). */
  reply?: string | null;
  /** What the written workflow is checked against. */
  checks: ScenarioExpectations;
}

/** Appended to every prompt so the agent writes instead of interviewing. */
const NO_QUESTIONS = "Do not ask questions. Write the workflow as a draft now.";

/**
 * Extensions the eval deployment enables, by name. Built-in ones load from the
 * repository; the others are copied from the configured deployment's
 * `DATA_DIR/extensions` when installed there. All of them load without
 * secrets, which a fresh eval deployment does not have.
 */
export const EVAL_EXTENSIONS: readonly string[] = [
  "ntfy",
  "email",
  "converter",
  "web-fetch",
  "datatables",
  "imap-fetch",
  "sandbox-exec",
  "json-parse",
];

/** A portal workflow with an approval; its task notifies the assignees unless told otherwise. */
function leaveRequest(notify: Record<string, unknown>): NonNullable<Scenario["existing"]> {
  return {
    name: "urlaub-antrag",
    description: "Mitarbeiter beantragen im Portal Urlaub; die Teamleitung genehmigt oder lehnt ab",
    trigger: {
      type: "portal",
      portal: {
        title: "Urlaub beantragen",
        form: {
          version: 1,
          schema: {
            type: "object",
            required: ["von", "bis"],
            properties: {
              von: { type: "string", format: "date", title: "Von" },
              bis: { type: "string", format: "date", title: "Bis" },
            },
          },
        },
      },
    },
    steps: {
      "urlaub-pruefen": {
        type: "humanTask",
        title: "Urlaubsantrag: {{trigger.payload.data.von}} bis {{trigger.payload.data.bis}}",
        assignees: { roles: ["team-lead"] },
        ...notify,
      },
      antwort: { type: "portal-message", message: "Dein Antrag: {{steps.urlaub-pruefen.result.outcome}}" },
    },
    edges: [{ from: "urlaub-pruefen", to: "antwort" }],
  };
}

/** A real request that names one workflow and gives no hint how its task notifies people. */
const NOTIFY_APPROVERS =
  'Workflow "urlaub-antrag": der oder die Bearbeiter sollen eine Benachrichtigung erhalten wenn ein Antrag genehmigt werden muss';

/** The scenarios, in the order they are run and reported. */
export const SCENARIOS: readonly Scenario[] = [
  {
    name: "email-tagging",
    prompt: [
      'Build me a workflow named "eval-email-tagging".',
      "It runs every day at 07:00.",
      'It fetches the unread mails from the INBOX with the imap-fetch step (authType "account", account "gmail"), including the mail body, at most 50 mails.',
      'It decides for each mail whether it is an "invoice", an "ad" or "other".',
      "It does not change the mailbox.",
      'At the end it sends one notification with the notify-ntfy step to the topic "mail-report" that says how many mails were classified as invoice, as ad and as other.',
      NO_QUESTIONS,
    ].join(" "),
    checks: {
      loop: "required",
      stepTypes: ["imap-fetch", "notify-ntfy"],
      structuredHandoff: true,
      countWithFunctions: true,
    },
  },
  {
    name: "folder-files",
    prompt: [
      'Build me a workflow named "eval-pdf-intake". It is started manually.',
      'First the imap-attachments step (authType "account", account "gmail") saves the PDF attachments of the unread mails in the INBOX to the folder "intake".',
      'Then every saved file is handled on its own: the convert step turns the PDF into text, an agent reads the text and extracts sender, date and total, and the datatable-insert step stores one row per file in the table "documents" (columns: file, sender, date, total).',
      'At the end it sends one notification with the notify-ntfy step to the topic "intake" that says how many files were stored.',
      NO_QUESTIONS,
    ].join(" "),
    checks: {
      loop: "required",
      stepTypes: ["imap-attachments", "convert", "datatable-insert"],
      structuredHandoff: true,
      countWithFunctions: true,
    },
  },
  {
    name: "digest",
    prompt: [
      'Build me a workflow named "eval-news-digest". It is started manually.',
      "It fetches https://hn.algolia.com/api/v1/search?tags=front_page with the http-request step. The response is JSON; its field hits is the list of headlines (each with title and url).",
      "An agent then writes ONE summary of all headlines together, five sentences long.",
      'The summary is sent with the notify-ntfy step to the topic "news".',
      NO_QUESTIONS,
    ].join(" "),
    checks: { loop: "forbidden", stepTypes: ["http-request", "notify-ntfy"], structuredHandoff: false },
  },
  {
    name: "single-webhook",
    prompt: [
      'Build me a workflow named "eval-order-notify".',
      'It is started by a webhook named "eval-order". The webhook payload has the fields orderId (string), customer (string) and total (number).',
      'It sends one notification with the notify-ntfy step to the topic "orders" with the text "New order <orderId> from <customer>: <total> EUR".',
      "Nothing else happens.",
      NO_QUESTIONS,
    ].join(" "),
    checks: { loop: "forbidden", stepTypes: ["notify-ntfy"], structuredHandoff: true },
  },
  {
    name: "approval",
    prompt: [
      'Build me a workflow named "eval-expense-approval". It is started manually with the fields amount (number) and reason (string).',
      'A human task asks the role "admin" to decide. It shows amount and reason and has exactly two outcomes: "approve" and "reject". It has no deadline and no form fields.',
      'After "approve" it sends a notification with the notify-ntfy step to the topic "expenses" with the text "Expense approved".',
      'After "reject" it sends a notification with the notify-ntfy step to the topic "expenses" with the text "Expense rejected".',
      NO_QUESTIONS,
    ].join(" "),
    checks: { loop: "forbidden", stepTypes: ["humanTask", "case", "notify-ntfy"], structuredHandoff: true },
  },
  {
    name: "optional-fields",
    prompt: [
      'Build me a workflow named "eval-mail-triage". It is started manually with the fields subject (string) and text (string).',
      'An agent reads the mail and decides its category: "invoice", "ad", or no category at all when it is neither.',
      "It also extracts the invoice number, which stays empty when the mail has none.",
      'Then the datatable-insert step stores one row in the table "triage" with the columns subject, category and invoiceNumber.',
      NO_QUESTIONS,
    ].join(" "),
    checks: {
      loop: "forbidden",
      stepTypes: ["datatable-insert"],
      structuredHandoff: true,
      nullableFields: ["category", "invoiceNumber"],
    },
  },
  {
    name: "portal-receipts",
    prompt: [
      'Build me a workflow named "eval-receipts".',
      "Employees submit their receipts in the portal: one or more photos or PDFs and an optional note.",
      "For each receipt the convert step turns the file into text, and an agent reads the date, the supplier, the amount and the category.",
      'Then someone with the role "accounting" checks all extracted bookings in one task, sees the receipts next to them, corrects what is wrong, and approves or rejects.',
      'After approval it sends a notification with the notify-ntfy step to the topic "receipts" with the text "Receipts approved".',
      'After rejection it sends a notification with the notify-ntfy step to the topic "receipts" with the text "Receipts rejected".',
      NO_QUESTIONS,
    ].join(" "),
    checks: {
      loop: "required",
      stepTypes: ["convert", "aggregator", "humanTask", "notify-ntfy"],
      structuredHandoff: true,
      portal: { files: true, reviewTable: true },
    },
  },
  {
    name: "portal-leave",
    prompt: [
      'Build me a workflow named "eval-leave-request".',
      "Employees request leave in the portal with a first day, a last day and who stands in for them.",
      'Someone with the role "team-lead" approves the request, or rejects it with a reason.',
      'After approval it sends a notification with the notify-ntfy step to the topic "leave" with the text "Leave approved".',
      'After rejection it sends a notification with the notify-ntfy step to the topic "leave" with the text "Leave rejected" and the reason.',
      NO_QUESTIONS,
    ].join(" "),
    checks: {
      loop: "forbidden",
      stepTypes: ["humanTask", "notify-ntfy"],
      structuredHandoff: true,
      portal: { files: false, reviewTable: false },
    },
  },
  {
    name: "task-notify",
    prompt: [
      'Build me a workflow named "eval-task-notify".',
      "Whenever a new task with high priority comes up in the portal, our on-call team should hear about it in its shared channel, whoever the task is assigned to.",
      'It sends a notification with the notify-ntfy step to the topic "tasks" with the title of the task. Tapping the notification opens this task in the portal.',
      NO_QUESTIONS,
    ].join(" "),
    checks: {
      loop: "forbidden",
      stepTypes: ["if", "notify-ntfy"],
      structuredHandoff: true,
      taskTrigger: "human-task",
      routes: [
        { priority: "high", roles: ["hr"], topics: ["tasks"] },
        { priority: "normal", roles: ["hr"], topics: [] },
      ],
    },
  },
  {
    name: "task-reminder",
    prompt: [
      'Build me a workflow named "eval-task-reminder".',
      "When a task in the portal has reached its due date and nobody has answered it yet, it tells the management in their shared channel, whoever the task is assigned to.",
      'It sends a notification with the notify-ntfy step to the topic "tasks" with the title of the task and who it is assigned to. Tapping the notification opens this task in the portal.',
      NO_QUESTIONS,
    ].join(" "),
    checks: {
      loop: "forbidden",
      stepTypes: ["notify-ntfy"],
      structuredHandoff: true,
      taskTrigger: "human-task-due",
    },
  },
  {
    name: "task-notify-extend",
    // Does not mention the existing workflow: the agent has to find it.
    prompt: [
      'When there is a new task for the role accounting in the portal, I also want a message in our shared accounting channel: with the notify-ntfy step to the topic "accounting", with the title of the task.',
      "Tapping the notification opens this task in the portal.",
    ].join(" "),
    // The skills tell the agent to ask whether to extend a similar workflow or to write a new one.
    reply: "Extend the existing workflow.",
    existing: {
      name: "notify-urgent-tasks",
      description: "Tells the team about new portal tasks with high priority",
      trigger: { type: "human-task" },
      steps: {
        "is-urgent": { type: "if", condition: { ref: "{{trigger.payload.priority}}", eq: "high" } },
        "notify-team": {
          type: "notify-ntfy",
          topic: "tasks",
          title: "{{trigger.payload.title}}",
          message: "An urgent task is waiting in the portal.",
          click: "{{trigger.payload.url}}",
        },
      },
      edges: [{ from: "is-urgent", to: "notify-team", branch: "then" }],
    },
    checks: {
      loop: "forbidden",
      stepTypes: ["if", "notify-ntfy"],
      structuredHandoff: true,
      taskTrigger: "human-task",
      routes: [
        { priority: "normal", roles: ["accounting"], topics: ["accounting"] },
        { priority: "normal", roles: ["accounting", "hr"], topics: ["accounting"] },
        { priority: "normal", roles: ["accounting-external"], topics: [] },
      ],
    },
  },
  {
    name: "task-notify-assignees",
    prompt: NOTIFY_APPROVERS,
    // The right answer explains that the step does it already, so there is nothing to confirm.
    reply: null,
    existing: leaveRequest({}),
    checks: { loop: "forbidden", structuredHandoff: true, notifiesItself: true },
  },
  {
    name: "task-notify-turned-off",
    prompt: NOTIFY_APPROVERS,
    reply: "Ja, bitte.",
    existing: leaveRequest({ notify: false }),
    checks: { loop: "forbidden", structuredHandoff: true, notifiesItself: true },
  },
];
