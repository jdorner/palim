/**
 * Users and roles that DAG workflow definitions name: the assignees of
 * `humanTask` steps and the roles of a portal trigger.
 *
 * Unknown assignees fail the run only when it reaches the step, and assignees
 * who cannot act leave a task nobody answers. This module reports both while
 * the workflow is written, and lists who can be named instead.
 *
 * @module
 */

import type { HitlPeople, HitlPerson } from "@ext/types";
import type { TemplateWarning } from "./dagTemplateValidation";
import type { DagHumanTaskStep, DagWorkflowDefinition } from "./schemas";

/** A user offered by `workflow assignees`. */
export interface AssignableUser {
  /** Username. */
  username: string;
  /** Display name (null when none is set). */
  displayName: string | null;
  /** Names of the roles the user holds. */
  roles: string[];
  /** Whether the user may answer tasks assigned to them. */
  canAnswer: boolean;
  /** Whether the user may start portal workflows. */
  canStart: boolean;
}

/** A role offered by `workflow assignees`. */
export interface AssignableRole {
  /** Role name. */
  name: string;
  /** Description (null when none is set). */
  description: string | null;
  /** How many enabled users hold the role. */
  users: number;
  /** Whether at least one of them may answer tasks. */
  canAnswer: boolean;
  /** Whether at least one of them may start portal workflows. */
  canStart: boolean;
}

/** The enabled users who hold a role. */
function holdersOf(people: HitlPeople, role: string): HitlPerson[] {
  return people.users.filter((user) => !user.disabled && user.roles.includes(role));
}

/**
 * Lists who a workflow can name, sorted by name. Disabled users are left out.
 *
 * @param people - All users and roles
 * @returns The users and roles to choose from
 */
export function listAssignable(people: HitlPeople): { users: AssignableUser[]; roles: AssignableRole[] } {
  return {
    users: people.users
      .filter((user) => !user.disabled)
      .map(({ username, displayName, roles, canAnswer, canStart }) => ({
        username,
        displayName,
        roles,
        canAnswer,
        canStart,
      }))
      .sort((a, b) => a.username.localeCompare(b.username)),
    roles: people.roles
      .map(({ name, description }) => {
        const holders = holdersOf(people, name);
        return {
          name,
          description,
          users: holders.length,
          canAnswer: holders.some((user) => user.canAnswer),
          canStart: holders.some((user) => user.canStart),
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
}

/**
 * The names an assignee list holds as written: an entry may be a
 * comma-separated list. Entries with a template are only known at run time.
 *
 * @param entries - The authored entries
 * @returns The distinct fixed names
 */
function fixedNames(entries: readonly string[] | undefined): string[] {
  const names = (entries ?? [])
    .filter((entry) => !entry.includes("{{"))
    .flatMap((entry) => entry.split(","))
    .map((name) => name.trim())
    .filter((name) => name !== "");
  return [...new Set(names)];
}

/**
 * Explains why a role cannot do what a workflow asks of it.
 *
 * @param people - All users and roles
 * @param role - The role name
 * @param can - Whether a user is able to do it
 * @param missing - What to say when users hold the role but none is able to
 * @returns The problem, or null when somebody can
 */
function roleProblem(
  people: HitlPeople,
  role: string,
  can: (user: HitlPerson) => boolean,
  missing: string,
): string | null {
  if (!people.roles.some((known) => known.name === role)) return `Role "${role}" does not exist`;
  const holders = holdersOf(people, role);
  if (holders.length === 0) return `Nobody has the role "${role}" (assign it on the Users page)`;
  return holders.some(can) ? null : `Nobody with the role "${role}" ${missing}`;
}

/**
 * Warns about users and roles that do not exist or cannot act: assignees who
 * cannot answer a human task, and portal trigger roles that cannot start the
 * workflow.
 *
 * @param definition - The workflow definition
 * @param listPeople - Lists all users and roles; only called when the workflow names some
 * @returns One warning per name with a problem
 */
export function getAssigneeWarnings(
  definition: DagWorkflowDefinition,
  listPeople: () => HitlPeople,
): TemplateWarning[] {
  let loaded: HitlPeople | undefined;
  const people = () => {
    loaded ??= listPeople();
    return loaded;
  };
  const warnings: TemplateWarning[] = [];

  if (definition.trigger.type === "portal") {
    // Not split at commas: the portal compares these entries as they are.
    for (const role of new Set(definition.trigger.portal?.roles ?? [])) {
      const message = roleProblem(
        people(),
        role,
        (user) => user.canStart,
        "may start portal workflows (permission portal:start)",
      );
      if (message) warnings.push({ stepSlug: "__trigger__", field: "portal.roles", message });
    }
  }

  for (const [slug, step] of Object.entries(definition.steps)) {
    if (step.type !== "humanTask") continue;
    const { assignees } = step as DagHumanTaskStep;
    const warn = (field: string, message: string) => warnings.push({ stepSlug: slug, field, message });
    for (const username of fixedNames(assignees.users)) {
      const user = people().users.find((known) => known.username === username);
      if (!user) warn("assignees.users", `User "${username}" does not exist`);
      else if (user.disabled) warn("assignees.users", `User "${username}" is disabled and cannot answer the task`);
      else if (!user.canAnswer) {
        warn("assignees.users", `User "${username}" may not answer tasks (permission hitl:respond)`);
      }
    }
    for (const role of fixedNames(assignees.roles)) {
      const message = roleProblem(
        people(),
        role,
        (user) => user.canAnswer,
        "may answer tasks (permission hitl:respond)",
      );
      if (message) warn("assignees.roles", message);
    }
  }
  return warnings;
}
