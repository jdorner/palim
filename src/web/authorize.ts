/**
 * Central authorization table for HTTP routes.
 *
 * Maps request method + path patterns to a required CASL ability check. This
 * keeps coarse, feature-level authorization (who may hit which endpoint) in one
 * auditable place, layered on top of authentication. Fine-grained ownership
 * checks (does this user own this specific session?) live in the individual
 * route handlers using the resolved principal's ability.
 *
 * Reads are open: every authenticated principal may read everything, so `GET`
 * and `HEAD` requests are allowed without a rule, except for the user/role
 * administration surface (and other users' chat sessions, which the session
 * handlers guard by ownership). Rules exist to deny writes and management to
 * principals lacking the relevant permission.
 *
 * Writes fail closed. An `/api/*` write matching no rule is allowed only when it
 * is on the {@link SELF_SERVICE_WRITES} list (a caller acting on their own
 * account or sessions, with ownership checked by the handler); any other
 * requires `manage all` (admin). Extensions can register arbitrary handlers
 * (some of which spawn host processes), so an `/ext/*` write without an
 * explicit rule requires `manage Extension` (admin by default). New write
 * routes meant for non-admins must be added to the table.
 *
 * Paths are matched without trailing slashes: the router serves `/api/x/` with
 * the handler of `/api/x`, so the rules must see the same path.
 *
 * @module
 */

import type { AppAction, AppSubject } from "@shared/auth";
import type { AppAbility } from "@src/auth";

/** HTTP methods an authorization rule can match. */
type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/** A single authorization rule: match method+path, require an ability. */
interface AuthorizationRule {
  /** HTTP methods this rule applies to. */
  methods: Method[];
  /** Regex tested against the request pathname. */
  pattern: RegExp;
  /** The CASL action required. */
  action: AppAction;
  /** The CASL subject required. */
  subject: AppSubject;
  /** Another ability that is enough as well. */
  or?: { action: AppAction; subject: AppSubject };
  /**
   * Whether a person has to be signed in: tokens Palim mints for its own work
   * (agent jobs, workflow steps) are refused, whatever their user may do.
   */
  login?: true;
}

/** Mutating HTTP methods. */
const WRITE_METHODS: Method[] = ["POST", "PUT", "PATCH", "DELETE"];

/**
 * The authorization rules, evaluated in order. The first matching rule decides
 * the required ability. Reads matching no rule are allowed; writes matching no
 * rule are allowed only when listed in {@link SELF_SERVICE_WRITES}, and
 * otherwise fall through to {@link EXT_FALLBACK_RULE} under `/ext/*` and to
 * {@link API_FALLBACK_RULE} everywhere else.
 */
const RULES: readonly AuthorizationRule[] = [
  // User/role administration - admin only.
  {
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
    pattern: /^\/api\/users(\/|$)/,
    action: "manage",
    subject: "User",
  },
  {
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
    pattern: /^\/api\/roles(\/|$)/,
    action: "manage",
    subject: "User",
  },
  // Global secrets.
  { methods: WRITE_METHODS, pattern: /^\/api\/secrets(\/|$)/, action: "manage", subject: "Secret" },
  // Extension secrets.
  {
    methods: ["PUT", "DELETE"],
    pattern: /^\/api\/extensions\/[^/]+\/secrets(\/|$)/,
    action: "manage",
    subject: "Secret",
  },
  // Connections: their access data lives in the secret vault, so changing or
  // testing one needs secrets:write.
  { methods: WRITE_METHODS, pattern: /^\/api\/connections(\/|$)/, action: "manage", subject: "Secret" },
  // Connection sign-in stores tokens in the vault. (The provider callback is
  // public and never reaches this table.)
  { methods: WRITE_METHODS, pattern: /^\/api\/connection-oauth(\/|$)/, action: "manage", subject: "Secret" },
  // Global variables.
  { methods: WRITE_METHODS, pattern: /^\/api\/variables(\/|$)/, action: "manage", subject: "Variable" },
  // Model selection.
  { methods: ["PUT", "POST", "DELETE"], pattern: /^\/api\/models(\/|$)/, action: "update", subject: "Model" },
  // Job control. Whoever may chat may also stop their own reply: without
  // jobs:write, the cancel handler allows only the caller's own chat jobs.
  {
    methods: ["POST"],
    pattern: /^\/api\/jobs\/[^/]+\/cancel$/,
    action: "update",
    subject: "Job",
    or: { action: "create", subject: "Session" },
  },
  { methods: ["POST"], pattern: /^\/api\/jobs\/[^/]+\/retry$/, action: "update", subject: "Job" },
  { methods: ["DELETE"], pattern: /^\/api\/jobs\/[^/]+$/, action: "delete", subject: "Job" },
  { methods: ["POST"], pattern: /^\/api\/queues\/clean$/, action: "delete", subject: "Job" },
  // Extension enable/disable + settings mutations.
  {
    methods: ["PUT", "POST", "PATCH", "DELETE"],
    pattern: /^\/api\/extensions(\/|$)/,
    action: "manage",
    subject: "Extension",
  },

  // Portal human tasks: cancelling and reassigning need hitl:manage; every
  // other portal call (reads included) needs hitl:respond. Which tasks a caller
  // may see is decided by the HITL service. Acting on a task is a person's
  // decision, never the agent's, so it also needs a login.
  {
    methods: ["POST"],
    pattern: /^\/api\/portal\/tasks\/[^/]+\/cancel$/,
    action: "manage",
    subject: "HumanTask",
    login: true,
  },
  {
    methods: ["PATCH"],
    pattern: /^\/api\/portal\/tasks\/[^/]+\/assignees$/,
    action: "manage",
    subject: "HumanTask",
    login: true,
  },
  {
    methods: WRITE_METHODS,
    pattern: /^\/api\/portal\/tasks\//,
    action: "update",
    subject: "HumanTask",
    login: true,
  },
  // Portal submissions: what the caller started. The handlers return only the caller's own.
  {
    methods: ["GET"],
    pattern: /^\/api\/portal\/submissions(\/|$)/,
    action: "create",
    subject: "PortalWorkflow",
  },
  // The portal's event stream serves both tasks and submissions; it sends each caller only what they may see.
  {
    methods: ["GET"],
    pattern: /^\/api\/portal\/events$/,
    action: "update",
    subject: "HumanTask",
    or: { action: "create", subject: "PortalWorkflow" },
  },
  // Portal workflow launchers: listing, starting, and uploading files for a start need portal:start. Which
  // launchers a caller sees is decided by the launcher registry (roles).
  {
    methods: ["GET", "POST", "DELETE"],
    pattern: /^\/api\/portal\/workflows(\/|$)/,
    action: "create",
    subject: "PortalWorkflow",
  },
  {
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
    pattern: /^\/api\/portal(\/|$)/,
    action: "update",
    subject: "HumanTask",
  },

  // --- Extension routes (/ext/*). Anything unlisted hits EXT_FALLBACK_RULE. ---

  // Workflows: running needs workflows:write; definitions are shared, so
  // editing them needs workflows:manage.
  { methods: ["POST"], pattern: /^\/ext\/workflows\/run\/[^/]+$/, action: "create", subject: "WorkflowRun" },
  { methods: ["POST"], pattern: /^\/ext\/workflows\/runs\/[^/]+\/rerun$/, action: "create", subject: "WorkflowRun" },
  { methods: ["POST"], pattern: /^\/ext\/workflows\/runs\/[^/]+\/cancel$/, action: "update", subject: "WorkflowRun" },
  // Signal delivery: by run + event, by run + step, or by signal ID.
  {
    methods: ["POST"],
    pattern: /^\/ext\/workflows\/runs\/[^/]+\/(signal\/[^/]+|steps\/[^/]+\/signal)$/,
    action: "update",
    subject: "WorkflowRun",
  },
  { methods: ["POST"], pattern: /^\/ext\/workflows\/signals\/[^/]+$/, action: "update", subject: "WorkflowRun" },
  { methods: ["DELETE"], pattern: /^\/ext\/workflows\/runs\/[^/]+$/, action: "delete", subject: "WorkflowRun" },
  { methods: ["POST"], pattern: /^\/ext\/workflows\/meta\/(validate|analyze)$/, action: "read", subject: "Workflow" },
  // What a workflow may do on its own is a person's decision, never the agent's:
  // saving (which approves), approving, discarding, restoring, automatic starts, deleting.
  {
    methods: ["PUT", "DELETE"],
    pattern: /^\/ext\/workflows\/[^/]+$/,
    action: "manage",
    subject: "Workflow",
    login: true,
  },
  {
    methods: ["POST", "PATCH"],
    pattern: /^\/ext\/workflows\/[^/]+\/(approve|discard|restore|auto-start)$/,
    action: "manage",
    subject: "Workflow",
    login: true,
  },
  { methods: WRITE_METHODS, pattern: /^\/ext\/workflows(\/|$)/, action: "manage", subject: "Workflow" },
  // The one read that is not open: it names users and roles, for whoever writes workflows.
  { methods: ["GET"], pattern: /^\/ext\/workflows\/meta\/assignees$/, action: "manage", subject: "Workflow" },

  // Triggers: any principal with triggers:write may change any trigger; the
  // handlers record who edited it last.
  // (Webhook receive routes are registered public and never reach this table.)
  { methods: ["POST"], pattern: /^\/ext\/scheduler\/schedules\/[^/]+\/trigger$/, action: "update", subject: "Trigger" },
  {
    methods: ["POST"],
    pattern: /^\/ext\/(scheduler|webhooks|filewatcher)(\/|$)/,
    action: "create",
    subject: "Trigger",
  },
  {
    methods: ["PUT", "PATCH"],
    pattern: /^\/ext\/(scheduler|webhooks|filewatcher)(\/|$)/,
    action: "update",
    subject: "Trigger",
  },
  {
    methods: ["DELETE"],
    pattern: /^\/ext\/(scheduler|webhooks|filewatcher)(\/|$)/,
    action: "delete",
    subject: "Trigger",
  },

  // MCP: adding/editing servers spawns host processes and calling a tool
  // executes it directly, so every mutation is admin-level.
  { methods: WRITE_METHODS, pattern: /^\/ext\/mcp(\/|$)/, action: "manage", subject: "Extension" },

  // Wiki: search/read only.
  { methods: ["GET", "POST"], pattern: /^\/ext\/wiki\/(search|docs|stats)$/, action: "read", subject: "Extension" },

  // Converter: enqueues an agent job, equivalent to sending a chat prompt.
  { methods: ["POST"], pattern: /^\/ext\/converter\/convert$/, action: "create", subject: "Session" },

  // Web fetch: `curl --connection` from the agent's sandbox, which runs as the
  // initiating user (or the system principal). Allowed to whoever may run the
  // agent; which connections it may use is decided by their `agent` consumer.
  { methods: ["POST"], pattern: /^\/ext\/web-fetch\/connection-request$/, action: "create", subject: "Session" },

  // Extension hub: sources, installs, and removals put code into the server process.
  { methods: WRITE_METHODS, pattern: /^\/ext\/extension-hub(\/|$)/, action: "manage", subject: "Extension" },

  // Data tables: schema edits, imports, and row writes need datatables:write.
  { methods: WRITE_METHODS, pattern: /^\/ext\/datatables(\/|$)/, action: "manage", subject: "DataTable" },
];

/**
 * Writes any authenticated principal may make without a rule, because they act
 * only on the caller's own account or on sessions whose ownership the handler
 * checks. `/api/auth/login` is public and never reaches this table.
 */
const SELF_SERVICE_WRITES: readonly Pick<AuthorizationRule, "methods" | "pattern">[] = [
  // The caller's own token and settings.
  { methods: ["POST"], pattern: /^\/api\/auth\/logout$/ },
  { methods: ["PUT"], pattern: /^\/api\/auth\/me\/locale$/ },
  // Chat sessions: the handlers allow only the owner (or admins).
  { methods: ["POST"], pattern: /^\/api\/chat$/ },
  { methods: ["PATCH", "DELETE"], pattern: /^\/api\/sessions\/[^/]+$/ },
  { methods: ["DELETE"], pattern: /^\/api\/sessions\/[^/]+\/messages$/ },
];

/**
 * Applied to any `/ext/*` write no rule in {@link RULES} matched, so an
 * extension route is admin-only until it is explicitly classified.
 */
const EXT_FALLBACK_RULE: Pick<AuthorizationRule, "action" | "subject"> = { action: "manage", subject: "Extension" };

/**
 * Applied to any other write that neither {@link RULES} nor
 * {@link SELF_SERVICE_WRITES} matched, so an unclassified route is admin-only.
 */
const API_FALLBACK_RULE: Pick<AuthorizationRule, "action" | "subject"> = { action: "manage", subject: "all" };

/**
 * The result of an authorization decision.
 */
export interface AuthorizationDecision {
  /** Whether the request is allowed. */
  allowed: boolean;
  /** The matched rule's required action, when a rule matched (for diagnostics). */
  requiredAction?: AppAction;
  /** The matched rule's required subject, when a rule matched (for diagnostics). */
  requiredSubject?: AppSubject;
  /** Whether the request also needs a person's login, not an internal token (the caller checks the session). */
  requiresLogin?: true;
  /**
   * What decided the request: a table rule, a read without a rule, a
   * self-service write, or a fallback rule for an unclassified write.
   */
  source: "rule" | "read" | "selfService" | "fallback";
}

/**
 * Removes trailing slashes, which the router ignores, so that `/api/x/` is
 * matched like `/api/x`. The root path stays `/`.
 *
 * @param pathname - The request pathname.
 * @returns The pathname without trailing slashes.
 */
function stripTrailingSlashes(pathname: string): string {
  const stripped = pathname.replace(/\/+$/, "");
  return stripped === "" ? "/" : stripped;
}

/**
 * Decides whether a principal's ability permits a request to the given
 * method+path, using the central rule table.
 *
 * @param method - The HTTP method (case-insensitive).
 * @param rawPathname - The request pathname; trailing slashes are ignored.
 * @param ability - The authenticated principal's CASL ability.
 * @returns An {@link AuthorizationDecision}. Reads matching no rule and
 *   self-service writes are allowed; other writes matching no rule require
 *   {@link EXT_FALLBACK_RULE} under `/ext/*` and {@link API_FALLBACK_RULE} elsewhere.
 */
export function authorizeRequest(method: string, rawPathname: string, ability: AppAbility): AuthorizationDecision {
  const pathname = stripTrailingSlashes(rawPathname);
  // HEAD is served by GET handlers, so it is authorized like GET.
  const normalized = method.toUpperCase();
  const upper = (normalized === "HEAD" ? "GET" : normalized) as Method;
  for (const rule of RULES) {
    if (!rule.methods.includes(upper)) continue;
    if (!rule.pattern.test(pathname)) continue;
    const allowed =
      ability.can(rule.action, rule.subject) || (rule.or !== undefined && ability.can(rule.or.action, rule.or.subject));
    return {
      allowed,
      requiredAction: rule.action,
      requiredSubject: rule.subject,
      ...(rule.login ? { requiresLogin: true as const } : {}),
      source: "rule",
    };
  }
  // Only the mutating methods fail closed; GET (and OPTIONS) matching no rule is a read.
  if (!WRITE_METHODS.includes(upper)) return { allowed: true, source: "read" };
  if (SELF_SERVICE_WRITES.some((entry) => entry.methods.includes(upper) && entry.pattern.test(pathname))) {
    return { allowed: true, source: "selfService" };
  }
  const { action, subject } = pathname.startsWith("/ext/") ? EXT_FALLBACK_RULE : API_FALLBACK_RULE;
  return {
    allowed: ability.can(action, subject),
    requiredAction: action,
    requiredSubject: subject,
    source: "fallback",
  };
}
