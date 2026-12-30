/**
 * Demo data for the documentation screenshots.
 *
 * Everything here is invented for the docs: workflow files copied into the
 * demo's work directory before boot, plus a chat and workflow runs created
 * through the API once Palim runs. Chat answers and agent results come from
 * the real model, so wording differs between runs; the structure does not.
 *
 * @module
 */

import path from "node:path";
import type { DemoInstance } from "./demoInstance";

/** Folder holding the demo workflow files. */
const DEMO_DIR = path.join(import.meta.dir, "demo");

/** How long a chat answer or a workflow run may take with a local model. */
const LLM_TIMEOUT_MS = 5 * 60_000;

/** What the error report recipe created: the chat, its error workflow, and the run a failure started. */
export interface ErrorReportData {
  /** Conversation ID of the recipe chat (`/chat/<id>`). */
  chatId: string;
  /** Name of the error workflow the chat wrote. */
  workflow: string;
  /** Run of the error workflow that the test failure started. */
  runId: string;
  /** Files the error run wrote below the work directory, by relative path. */
  files: Record<string, string>;
}

/**
 * The messages of the recipe `recipes/error-reports.md`, word for word: the
 * page quotes them, so change both together.
 */
export const ERROR_REPORT_MESSAGES = [
  "Create a workflow with the trigger Job failed: for every failed job or workflow step, an agent finds out why and writes a short report to reports/errors/, one Markdown file per failure. The agent must only read, never change anything.",
  'I have approved and activated it. To test it, create a workflow test-failure whose only step fails with the message "The export server did not answer", and run it.',
] as const;

/** The answer when the chat asks back before writing the error workflow (the recipe mentions it). */
export const ERROR_REPORT_GO_AHEAD = "Yes, go ahead.";

/** What the quickstart flow created: the chat, the workflow it wrote, and a run of it. */
export interface QuickstartData {
  /** Conversation ID of the quickstart chat (`/chat/<id>`). */
  chatId: string;
  /** Name of the workflow the chat wrote. */
  workflow: string;
  /** Manual run of that workflow; empty until {@link runQuickstart}. */
  runId: string;
  /** Files that run wrote, relative to the work directory, with their content. */
  files: Record<string, string>;
}

/** IDs of the seeded objects that screenshots link to. */
export interface SeededData {
  /** Conversation ID of the demo chat (`/chat/<id>`). */
  chatId: string;
  /** Run of `ticket-triage` (`/workflows/ticket-triage/runs/<id>`). */
  triageRunId: string;
  /** Set when a quickstart screenshot was requested. */
  quickstart?: QuickstartData;
  /** Set when an error report screenshot was requested. */
  errorReports?: ErrorReportData;
}

/**
 * The messages of the quickstart tutorial (`start/quickstart.md`), word for
 * word: change both together.
 */
export const QUICKSTART_MESSAGES = [
  "Summarize the top 5 stories on Hacker News right now, one line each, with the link.",
  "Make that a workflow that runs every morning at 7 UTC and saves the summary as a Markdown file in the folder hn-digest, named after the date.",
  "Yes, go ahead.",
];

/**
 * Copies the demo workflow files into the empty work directory.
 *
 * @param workDir - The demo's agent work directory
 */
export async function prepareWorkDir(workDir: string): Promise<void> {
  for (const file of new Bun.Glob("workflows/*.json5").scanSync({ cwd: DEMO_DIR })) {
    await Bun.write(path.join(workDir, file), Bun.file(path.join(DEMO_DIR, file)));
  }
  // The folder the demo file watcher watches.
  await Bun.write(path.join(workDir, "inbox/invoices/.keep"), "");
}

/**
 * Creates the demo triggers: two schedules, a file watcher and a webhook.
 *
 * @param demo - The demo instance
 * @throws When the API rejects one of them
 */
async function seedTriggers(demo: DemoInstance): Promise<void> {
  const create = async (url: string, body: object, what: string) =>
    json(await demo.api(url, { method: "POST", body: JSON.stringify(body) }), what);
  await create(
    "/ext/scheduler/schedules",
    {
      id: "weekly-report",
      name: "Weekly report",
      description: "Monday morning summary of last week's tickets",
      pattern: "0 8 * * 1",
      tz: "Europe/Berlin",
    },
    "Create schedule weekly-report",
  );
  await create(
    "/ext/scheduler/schedules",
    { id: "inbox-check", name: "Inbox check", description: "Look for new mail every 15 minutes", every: 900_000 },
    "Create schedule inbox-check",
  );
  await create(
    "/ext/filewatcher/",
    {
      slug: "invoice-inbox",
      name: "Invoice inbox",
      path: "inbox/invoices",
      patterns: ["*.pdf", "*.jpg"],
      events: ["new"],
    },
    "Create file watcher invoice-inbox",
  );
  await create(
    "/ext/webhooks/",
    { slug: "github-push", name: "GitHub pushes", authType: "hmac-sha256", secret: "demo-secret-not-real" },
    "Create webhook github-push",
  );
}

/**
 * Creates the demo connections, global secrets and variables. Every secret
 * value is a placeholder; nothing is tested, so the connections stay untested.
 *
 * @param demo - The demo instance
 * @throws When the API rejects one of them
 */
async function seedSettings(demo: DemoInstance): Promise<void> {
  const create = async (url: string, body: object, what: string) =>
    json(await demo.api(url, { method: "POST", body: JSON.stringify(body) }), what);
  await create(
    "/api/connections",
    {
      name: "github-api",
      type: "http",
      authMode: "bearer",
      description: "GitHub REST API for issue updates",
      config: { baseUrl: "https://api.github.com" },
      secrets: { token: "demo-token-not-real" },
      consumers: ["workflow:ticket-triage"],
    },
    "Create connection github-api",
  );
  await create(
    "/api/connections",
    {
      name: "helpdesk",
      type: "http",
      authMode: "apiKey",
      description: "Helpdesk API",
      config: { baseUrl: "https://helpdesk.example.com/api", placement: "header", keyName: "X-API-Key" },
      secrets: { key: "demo-key-not-real" },
      consumers: ["workflow:*"],
    },
    "Create connection helpdesk",
  );
  await create(
    "/api/connections",
    {
      name: "support-mailbox",
      type: "mail",
      authMode: "password",
      description: "Support inbox",
      config: {
        username: "support@example.com",
        incomingProtocol: "imap",
        incomingHost: "imap.example.com",
        smtpHost: "smtp.example.com",
      },
      secrets: { password: "demo-password-not-real" },
      consumers: ["workflow:feedback-digest"],
    },
    "Create connection support-mailbox",
  );
  await create(
    "/api/secrets",
    {
      secrets: { SLACK_WEBHOOK_URL: "https://hooks.example.com/demo-not-real" },
      consumers: ["workflow:feedback-digest"],
      descriptions: { SLACK_WEBHOOK_URL: "Incoming webhook of the #support channel" },
    },
    "Create secret SLACK_WEBHOOK_URL",
  );
  await create(
    "/api/secrets",
    {
      secrets: { TRANSLATION_API_KEY: "demo-key-not-real" },
      consumers: ["workflow:*"],
      descriptions: { TRANSLATION_API_KEY: "Key for the translation service" },
    },
    "Create secret TRANSLATION_API_KEY",
  );
  await create(
    "/api/variables",
    {
      variables: { OUTBOX_DIR: "outbox", SUPPORT_EMAIL: "support@example.com", DEFAULT_TIMEZONE: "Europe/Berlin" },
      descriptions: {
        OUTBOX_DIR: "Folder the workflows write their reports to",
        SUPPORT_EMAIL: "Reply-to address for customer mails",
        DEFAULT_TIMEZONE: "Time zone for dates in reports",
      },
    },
    "Create variables",
  );
}

/**
 * Enables Data Tables and creates a table of support tickets with a few rows.
 *
 * @param demo - The demo instance
 * @throws When the API rejects the table or its rows
 */
async function seedDataTable(demo: DemoInstance): Promise<void> {
  await json(
    await demo.api("/api/extensions/datatables", { method: "PUT", body: JSON.stringify({ enabled: true }) }),
    "Enable Data Tables",
  );
  const post = async (url: string, body: object, what: string) =>
    json(await demo.api(url, { method: "POST", body: JSON.stringify(body) }), what);
  await post(
    "/ext/datatables/tables",
    {
      name: "tickets",
      label: "Support tickets",
      description: "Tickets sorted by the ticket-triage workflow",
      keyColumn: "ticket_id",
      columns: [
        { key: "ticket_id", label: "Ticket", type: "text" },
        { key: "subject", label: "Subject", type: "text", required: true },
        { key: "category", label: "Category", type: "text" },
        { key: "priority", label: "Priority", type: "integer" },
        { key: "received", label: "Received", type: "date" },
        { key: "answered", label: "Answered", type: "boolean", default: false },
      ],
    },
    "Create table tickets",
  );
  const rows: Array<[string, string, string, number, string, boolean]> = [
    ["T-1041", "Checkout fails with error 502", "bug", 1, "2026-12-14", true],
    ["T-1042", "How do I change my invoice address?", "billing", 3, "2026-12-14", true],
    ["T-1043", "Export to CSV drops the last column", "bug", 2, "2026-12-15", false],
    ["T-1044", "Dark mode for the mobile app", "feature", 4, "2026-12-15", false],
    ["T-1045", "Charged twice for one order", "billing", 1, "2026-12-15", false],
    ["T-1046", "Password reset mail never arrives", "account", 2, "2026-12-16", false],
  ];
  await post(
    "/ext/datatables/tables/tickets/rows",
    {
      rows: rows.map(([ticket_id, subject, category, priority, received, answered]) => ({
        ticket_id,
        subject,
        category,
        priority,
        received,
        answered,
      })),
    },
    "Insert ticket rows",
  );
}

/**
 * Runs git in a folder with a fixed author, so the demo repository needs no
 * git configuration.
 *
 * @param cwd - Repository folder
 * @param args - Git arguments
 * @throws When git fails
 */
async function git(cwd: string, ...args: string[]): Promise<void> {
  const proc = Bun.spawn(["git", "-c", "user.name=Palim Docs", "-c", "user.email=docs@example.com", ...args], {
    cwd,
    stdout: "ignore",
    stderr: "pipe",
    env: { PATH: process.env.PATH ?? "", HOME: cwd, GIT_CONFIG_NOSYSTEM: "1" },
  });
  if ((await proc.exited) !== 0) throw new Error(`git ${args.join(" ")}: ${await new Response(proc.stderr).text()}`);
}

/**
 * Writes one demo extension folder: a manifest without any feature, read
 * from its `package.json`.
 *
 * @param repo - Repository folder
 * @param name - Extension name
 * @param version - Version for `package.json`
 * @param description - Description for `package.json`
 */
async function writeDemoExtension(repo: string, name: string, version: string, description: string): Promise<void> {
  await Bun.write(
    path.join(repo, name, "package.json"),
    `${JSON.stringify({ name, version, description, module: "index.ts", type: "module" }, null, 2)}\n`,
  );
  await Bun.write(
    path.join(repo, name, "index.ts"),
    `import pkg from "./package.json";

export default {
  manifest: { name: pkg.name, version: pkg.version, description: pkg.description },
  async initialize() {},
  async shutdown() {},
};
`,
  );
}

/**
 * Enables the Extension Hub, builds a local git repository with two demo
 * extensions (one in two releases), adds it as a source, and installs the
 * older release, so the catalog shows an update.
 *
 * @param demo - The demo instance
 * @throws When git or the hub API fails
 */
async function seedHub(demo: DemoInstance): Promise<void> {
  await json(
    await demo.api("/api/extensions/extension-hub", { method: "PUT", body: JSON.stringify({ enabled: true }) }),
    "Enable the Extension Hub",
  );
  const repo = path.join(demo.dir, "hub-source");
  await writeDemoExtension(repo, "ticket-tools", "1.0.0", "Step types for ticket numbers and SLAs");
  await writeDemoExtension(repo, "weather", "2.1.0", "Weather forecasts for workflows and the agent");
  await git(repo, "init", "-q", "-b", "main");
  await git(repo, "add", ".");
  await git(repo, "commit", "-q", "-m", "Add ticket-tools and weather");
  await git(repo, "tag", "ticket-tools@1.0.0");
  await git(repo, "tag", "weather@2.1.0");
  await writeDemoExtension(repo, "ticket-tools", "1.1.0", "Step types for ticket numbers and SLAs");
  await git(repo, "commit", "-q", "-am", "ticket-tools 1.1.0");
  await git(repo, "tag", "ticket-tools@1.1.0");

  const post = async <T>(url: string, body: object, what: string) =>
    json<T>(await demo.api(url, { method: "POST", body: JSON.stringify(body) }), what);
  const { source, error } = await post<{ source: { id: string }; error: string | null }>(
    "/ext/extension-hub/sources",
    { name: "Team extensions", url: repo },
    "Add hub source",
  );
  if (error) throw new Error(`Fetch hub source: ${error}`);
  await post(
    "/ext/extension-hub/install",
    { sourceId: source.id, name: "ticket-tools", version: "1.0.0" },
    "Install ticket-tools",
  );
  await json(
    await demo.api("/api/extensions/ticket-tools", { method: "PUT", body: JSON.stringify({ enabled: true }) }),
    "Enable ticket-tools",
  );
}

/**
 * Creates a custom role and three accounts beside the admin: one per role,
 * one of them disabled. The passwords are random and never used.
 *
 * @param demo - The demo instance
 * @throws When the API rejects a role or user
 */
async function seedUsers(demo: DemoInstance): Promise<void> {
  const send = async <T>(method: string, url: string, body: object, what: string) =>
    json<T>(await demo.api(url, { method, body: JSON.stringify(body) }), what);
  await send(
    "POST",
    "/api/roles",
    {
      name: "editor",
      description: "Edits workflows and variables, besides what a user may do",
      permissions: [
        "chat:write",
        "workflows:write",
        "workflows:manage",
        "jobs:write",
        "variables:write",
        "datatables:write",
      ],
    },
    "Create role editor",
  );
  const { roles } = await json<{ roles: Array<{ id: string; name: string }> }>(
    await demo.api("/api/roles"),
    "List roles",
  );
  const roleId = (name: string) => {
    const role = roles.find((r) => r.name === name);
    if (!role) throw new Error(`Role ${name} not found`);
    return role.id;
  };
  const accounts = [
    { username: "maria", displayName: "Maria Keller", locale: "de", role: "user" },
    { username: "sam", displayName: "Sam Okafor", locale: "en", role: "editor" },
    { username: "tom", displayName: "Tom Berger", locale: "en", role: "user" },
  ];
  for (const { role, ...account } of accounts) {
    const password = crypto.randomUUID();
    const { user } = await send<{ user: { id: string } }>(
      "POST",
      "/api/users",
      { ...account, password, roleIds: [roleId(role)] },
      `Create user ${account.username}`,
    );
    if (account.username === "tom") {
      await send("PATCH", `/api/users/${user.id}`, { disabled: true }, "Disable tom");
    }
  }
}

/**
 * Polls until `check` returns a value other than `undefined`.
 *
 * @param what - Description for the timeout error
 * @param check - Returns the result once ready
 * @returns The result
 * @throws When the deadline passes
 */
async function poll<T>(what: string, check: () => Promise<T | undefined>): Promise<T> {
  const deadline = Date.now() + LLM_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const result = await check();
    if (result !== undefined) return result;
    await Bun.sleep(1000);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

/**
 * Reads a JSON response, failing with the API's error text.
 *
 * @param res - The response
 * @param what - Description for the error
 * @returns The parsed body
 * @throws When the status is not 2xx
 */
async function json<T>(res: Response, what: string): Promise<T> {
  if (!res.ok) throw new Error(`${what}: HTTP ${res.status} ${await res.text()}`);
  return (await res.json()) as T;
}

/**
 * Approves the definition in a workflow's file, as the button on the workflow page does.
 *
 * @param demo - The demo instance
 * @param name - Workflow name
 * @param autoStart - Whether it may start on its own
 * @throws When the API rejects the approval
 */
async function approve(demo: DemoInstance, name: string, autoStart: boolean): Promise<void> {
  const { approval } = await json<{ approval: { hash: string } }>(
    await demo.api(`/ext/workflows/${name}`),
    `Read ${name}`,
  );
  await json(
    await demo.api(`/ext/workflows/${name}/approve`, {
      method: "POST",
      body: JSON.stringify({ hash: approval.hash, autoStart }),
    }),
    `Approve ${name}`,
  );
}

/**
 * Starts a workflow run and waits until it has finished.
 *
 * @param demo - The demo instance
 * @param name - Workflow name
 * @param payload - Run payload
 * @returns The run ID
 * @throws When the run fails or does not finish in time
 */
async function runWorkflow(demo: DemoInstance, name: string, payload: unknown): Promise<string> {
  const { workflowRunId } = await json<{ workflowRunId: string }>(
    await demo.api(`/ext/workflows/run/${name}`, { method: "POST", body: JSON.stringify(payload) }),
    `Start ${name}`,
  );
  const status = await poll(`run of ${name}`, async () => {
    const run = await json<{ status?: string; run?: { status?: string } }>(
      await demo.api(`/ext/workflows/runs/${workflowRunId}`),
      `Read run ${workflowRunId}`,
    );
    const s = run.status ?? run.run?.status;
    return s === "completed" || s === "failed" || s === "cancelled" ? s : undefined;
  });
  if (status !== "completed") throw new Error(`Run of ${name} ended as ${status}`);
  return workflowRunId;
}

/**
 * Sends a chat message and waits for the answer.
 *
 * @param demo - The demo instance
 * @param chatId - Conversation ID
 * @param message - The user message
 * @throws When the answer fails or does not arrive in time
 */
async function chat(demo: DemoInstance, chatId: string, message: string): Promise<void> {
  type Messages = { messages: { role: string; stopReason?: string }[] };
  const sessions = await json<{ sessions: { id: string; conversationId: string }[] }>(
    await demo.api("/api/sessions?source=chat"),
    "List chat sessions",
  );
  const existing = sessions.sessions.find((s) => s.conversationId === chatId);
  // The previous answer also ends the transcript: count only messages after this one.
  const before = existing
    ? (await json<Messages>(await demo.api(`/api/sessions/${existing.id}/messages`), "Read session")).messages.length
    : 0;
  const { sessionId } = await json<{ sessionId: string }>(
    await demo.api("/api/chat", { method: "POST", body: JSON.stringify({ chatId, conversationId: chatId, message }) }),
    "Send chat message",
  );
  // There is no job status route: the answer is complete once the transcript
  // ends in an assistant message that does not call a tool.
  const stopReason = await poll("chat answer", async () => {
    const { messages } = await json<Messages>(
      await demo.api(`/api/sessions/${sessionId}/messages`),
      `Read session ${sessionId}`,
    );
    const last = messages.at(-1);
    if (messages.length <= before + 1 || last?.role !== "assistant") return undefined;
    return last.stopReason !== "toolUse" ? (last.stopReason ?? "stop") : undefined;
  });
  if (stopReason === "error" || stopReason === "aborted") throw new Error(`Chat answer ended with ${stopReason}`);
}

/**
 * Reads the text of a chat's last assistant message, for error output.
 *
 * @param demo - The demo instance
 * @param chatId - Conversation ID
 * @returns The text, or an empty string when there is none
 */
async function lastAnswer(demo: DemoInstance, chatId: string): Promise<string> {
  type Content = string | { type: string; text?: string }[];
  const sessions = await json<{ sessions: { id: string; conversationId: string }[] }>(
    await demo.api("/api/sessions?source=chat"),
    "List chat sessions",
  );
  const session = sessions.sessions.find((x) => x.conversationId === chatId);
  if (!session) return "";
  const { messages } = await json<{ messages: { role: string; content: Content }[] }>(
    await demo.api(`/api/sessions/${session.id}/messages`),
    "Read session",
  );
  const content = messages.findLast((m) => m.role === "assistant")?.content ?? "";
  return typeof content === "string" ? content : content.map((c) => c.text ?? "").join("");
}

/**
 * Lists the files below the work directory, relative to it.
 *
 * @param workDir - The demo's work directory
 * @returns The relative paths
 */
function workFiles(workDir: string): Set<string> {
  return new Set(new Bun.Glob("**/*").scanSync({ cwd: workDir, onlyFiles: true }));
}

/**
 * Plays the chat part of the quickstart tutorial: enables Web Fetch and sends
 * its chat messages. The workflow the chat wrote stays unapproved, because the
 * tutorial shows it that way; {@link runQuickstart} approves and runs it.
 *
 * The model writes the workflow, so its name and steps can differ between
 * runs; the tutorial text describes the flow, not one exact result.
 *
 * @param demo - The running demo instance
 * @param log - Progress output
 * @returns What the flow created
 * @throws When the chat wrote no workflow
 */
async function seedQuickstart(demo: DemoInstance, log: (line: string) => void): Promise<QuickstartData> {
  log("Quickstart: enabling Web Fetch …");
  await json(
    await demo.api("/api/extensions/web-fetch", { method: "PUT", body: JSON.stringify({ enabled: true }) }),
    "Enable web-fetch",
  );
  const chatId = "docs-quickstart-chat";
  const workflowsBefore = workFiles(path.join(demo.workDir, "workflows"));
  for (const [i, message] of QUICKSTART_MESSAGES.entries()) {
    log(`Quickstart: chat message ${i + 1} of ${QUICKSTART_MESSAGES.length} …`);
    await chat(demo, chatId, message);
  }
  const created = [...workFiles(path.join(demo.workDir, "workflows"))].filter((f) => !workflowsBefore.has(f));
  const file = created.find((f) => f.endsWith(".json5"));
  if (!file) throw new Error("The quickstart chat wrote no workflow; read the chat in the demo (--keep) to see why");
  const workflow = path.basename(file, ".json5");
  return { chatId, workflow, runId: "", files: {} };
}

/**
 * Approves the quickstart workflow and runs it once by hand, as the tutorial
 * does after showing the workflow page. Fills in `runId` and `files`.
 *
 * @param demo - The running demo instance
 * @param data - What {@link seed} created; its quickstart part is updated
 * @param log - Progress output
 * @throws When the quickstart was not seeded or the run fails
 */
export async function runQuickstart(demo: DemoInstance, data: SeededData, log: (line: string) => void): Promise<void> {
  const quickstart = data.quickstart;
  if (!quickstart) throw new Error("The quickstart was not seeded");
  log(`Quickstart: approving and running ${quickstart.workflow} …`);
  await approve(demo, quickstart.workflow, false);
  const filesBefore = workFiles(demo.workDir);
  quickstart.runId = await runWorkflow(demo, quickstart.workflow, null);
  for (const f of workFiles(demo.workDir)) {
    if (!filesBefore.has(f)) quickstart.files[f] = await Bun.file(path.join(demo.workDir, f)).text();
  }
}

/**
 * Plays the error report recipe: enables error-workflow, lets the chat write
 * the error workflow, approves it, lets the chat write and run a workflow that
 * fails on purpose, and waits for the run the failure starts.
 *
 * @param demo - The running demo instance
 * @param log - Progress output
 * @returns What the flow created
 * @throws When the chat wrote no error workflow or no error run completes
 */
async function seedErrorReports(demo: DemoInstance, log: (line: string) => void): Promise<ErrorReportData> {
  log("Error reports: enabling error-workflow …");
  await json(
    await demo.api("/api/extensions/error-workflow", { method: "PUT", body: JSON.stringify({ enabled: true }) }),
    "Enable error-workflow",
  );
  const chatId = "docs-error-reports-chat";
  const workflowsDir = path.join(demo.workDir, "workflows");
  const workflowsBefore = workFiles(workflowsDir);
  const written = () =>
    [...workFiles(workflowsDir)].find(
      (f) => !workflowsBefore.has(f) && f.endsWith(".json5") && Bun.file(path.join(workflowsDir, f)).size > 0,
    );
  log("Error reports: chat message 1 of 2 …");
  await chat(demo, chatId, ERROR_REPORT_MESSAGES[0]);
  if (!written()) {
    // The model sometimes sums up its plan and asks back first.
    log("Error reports: the chat asked back, answering …");
    await chat(demo, chatId, ERROR_REPORT_GO_AHEAD);
  }
  const file = written();
  if (!file) {
    throw new Error(`The error report chat wrote no workflow. Its last answer:\n${await lastAnswer(demo, chatId)}`);
  }
  const workflow = path.basename(file, ".json5");
  // Models sometimes build a webhook instead: screenshots of that would
  // contradict the recipe.
  const definition = await Bun.file(path.join(workflowsDir, file)).text();
  if (!/type:\s*["']job-failed["']/.test(definition)) {
    throw new Error(`The error report chat wrote ${workflow} without the trigger Job failed:\n${definition}`);
  }
  // No trigger starts a workflow nobody approved: the recipe has the reader
  // click "Approve and activate" on the chat's workflow card.
  log(`Error reports: approving ${workflow} …`);
  await approve(demo, workflow, true);

  const runsBefore = new Set(
    (await json<{ runId: string }[]>(await demo.api("/ext/workflows/runs"), "List runs")).map((r) => r.runId),
  );
  const filesBefore = workFiles(demo.workDir);
  log("Error reports: chat message 2 of 2 …");
  await chat(demo, chatId, ERROR_REPORT_MESSAGES[1]);

  log(`Error reports: waiting for a run of ${workflow} …`);
  const runId = await poll(`a completed run of ${workflow}`, async () => {
    const runs = await json<{ runId: string; status: string }[]>(await demo.api("/ext/workflows/runs"), "List runs");
    for (const run of runs) {
      if (runsBefore.has(run.runId) || run.status !== "completed") continue;
      const detail = await json<{ workflowName?: string; run?: { workflowName?: string } }>(
        await demo.api(`/ext/workflows/runs/${run.runId}`),
        `Read run ${run.runId}`,
      );
      if ((detail.workflowName ?? detail.run?.workflowName) === workflow) return run.runId;
    }
    return undefined;
  });
  const files: Record<string, string> = {};
  for (const f of workFiles(demo.workDir)) {
    if (!filesBefore.has(f) && !f.startsWith("workflows/"))
      files[f] = await Bun.file(path.join(demo.workDir, f)).text();
  }
  return { chatId, workflow, runId, files };
}

/**
 * Creates the demo chat and workflow runs through the API.
 *
 * @param demo - The running demo instance
 * @param log - Progress output
 * @param options - `quickstart` also plays the quickstart tutorial, `errorReports` the error report recipe
 *   (several minutes each with a local model)
 * @returns IDs the screenshots link to
 * @throws When a run or chat answer fails
 */
export async function seed(
  demo: DemoInstance,
  log: (line: string) => void,
  options: { quickstart?: boolean; errorReports?: boolean } = {},
): Promise<SeededData> {
  // The files were there at the first start, so Palim took them over without a review.
  log("Approving the demo workflows …");
  for (const { name } of await json<{ name: string }[]>(await demo.api("/ext/workflows"), "List workflows")) {
    await approve(demo, name, true);
  }

  log("Running ticket-triage and feedback-digest …");
  const [triageRunId] = await Promise.all([
    runWorkflow(demo, "ticket-triage", {
      subject: "Checkout fails with error 502",
      body: "Since this morning none of our customers can finish checkout. The payment page shows 'Error 502' after clicking Pay. This is costing us orders every minute.",
    }),
    runWorkflow(demo, "feedback-digest", {
      items: [
        "The new dashboard is so much faster, love it!",
        "Exporting to CSV still drops the last column.",
        "Would be great to have a dark mode in the mobile app.",
      ],
    }),
  ]);

  log("Creating schedules, a file watcher and a webhook …");
  await seedTriggers(demo);

  log("Creating connections, secrets and variables …");
  await seedSettings(demo);

  log("Creating a data table and an extension source …");
  await seedDataTable(demo);
  await seedHub(demo);

  log("Creating users and a role …");
  await seedUsers(demo);

  log("Asking the chat …");
  const chatId = "docs-demo-chat";
  await chat(demo, chatId, "Which workflows do I have, and what does ticket-triage do? Keep it short.");
  const quickstart = options.quickstart ? await seedQuickstart(demo, log) : undefined;
  const errorReports = options.errorReports ? await seedErrorReports(demo, log) : undefined;
  return { chatId, triageRunId, quickstart, errorReports };
}
