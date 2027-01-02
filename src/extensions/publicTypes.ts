/**
 * Public type surface for the extension API.
 *
 * This module is the single place where `@ext/types` reaches for the core and
 * shared types it exposes to extension authors. It re-exports those types via
 * RELATIVE paths into self-contained terminal type modules, deliberately
 * avoiding the `@src/*` and `@shared/*` path aliases.
 *
 * Why: `@ext/types` maps to the real `src/extensions/types.ts`. When an
 * external extension is type-checked, TypeScript follows that import into the
 * core tree and must resolve every transitive import. If those imports used
 * `@src/*`/`@shared/*`, the extension's own tsconfig would need to map those
 * aliases too - leaking core internals into every extension and, when the
 * aliases are absent, silently degrading exposed types (e.g. `StepIconName`)
 * to `any`, which breaks editor autocomplete.
 *
 * Relative imports resolve against the real filesystem regardless of the
 * consumer's tsconfig, so routing the public type surface through this barrel
 * keeps `@ext/types` self-contained: extensions need only the `@ext/*` aliases.
 *
 * INVARIANT: every module referenced here MUST be free of `@src`/`@shared`
 * imports (transitively, for the types actually used), so the relative chain
 * always resolves without aliases. The push and skill-entry types were
 * extracted into dedicated self-contained modules for exactly this reason.
 *
 * @module
 */

export type {
  ConnectionFieldGroup,
  ConnectionInfo,
  ConnectionTestResult,
  ConnectionTypeInfo,
  ConnectionUsageItem,
} from "../../shared/connections";
// Shared (backend + frontend) types.
export type {
  SelfReferenceOrder,
  StepIconName,
  StepTypeCategory,
  StepTypeInfo,
  TriggerTypeInfo,
} from "../../shared/extensions";
export type { ModelIntent } from "../../shared/models";
export type { WebSocketMessage } from "../../shared/websocket";
// Identity contract for acting as a configured operator account (self-contained module).
export type { IdentityApi } from "../auth/identityTypes";
// Connection type definitions and resolved access data (self-contained module).
export type {
  ConnectionAuthModeDefinition,
  ConnectionCapabilityInput,
  ConnectionHttpAccess,
  ConnectionMailAccess,
  ConnectionOAuthAccess,
  ConnectionOAuthDiscoverContext,
  ConnectionOAuthDiscovery,
  ConnectionOAuthMode,
  ConnectionOAuthSettings,
  ConnectionResolveOptions,
  ConnectionTestOptions,
  ConnectionTypeDefinition,
  MailSecurity,
  MailServerAccess,
  ResolvedConnection,
} from "../connections/types";
// Human task (HITL) contract for core task sources (self-contained module).
export type {
  CreateTaskInput as HitlCreateTaskInput,
  HitlApi,
  HitlChange,
  HitlChannel,
  HitlNotification,
  HitlPeople,
  HitlPerson,
  HitlRecipient,
  HitlRole,
  HitlSourceHandler,
  TaskRecord as HitlTaskRecord,
} from "../hitl/types";
// Portal workflow launcher contract for the workflows extension (self-contained module).
export type {
  PortalApi,
  PortalLauncherDef,
  PortalLauncherProvider,
  PortalMessageInput,
  PortalRunState,
} from "../portal/types";
// Chat card type contract (self-contained module).
export type { PresentCallContext, PresentTypeDefinition } from "../present/registry";
// Core queue contract.
export type {
  JobInfo,
  JobProcessor,
  ManagedQueueOptions,
  ManagedQueuePort,
  QueueJob,
  QueueJobLogs,
  SchedulerInfo,
} from "../queue/types";
// Secrets ACL options.
export type { SetSecretOptions } from "../secrets/types";
// Session store contract.
export type { SessionStorePort } from "../session/types";
// Skill entry (extracted from the value-heavy sandbox module).
export type { SkillEntry } from "../tools/skillEntry";
