/**
 * Choices for naming users and roles in a workflow: the assignees of a
 * `humanTask` step and the allowed roles of a portal trigger. Also says what is
 * wrong with a name that is already there, which the pickers mark but keep.
 */
import type { AssignableRole, Assignables, AssignableUser } from "$shared/portal";
import { translateCore as t } from "../i18nCore";
import { parseTagList } from "../schema/schemaForm";

/** The `assignees` of a `humanTask` step as authored. */
export interface TaskAssignees {
  users?: string[];
  roles?: string[];
}

/** Whether users or roles are named. */
export type AssigneeKind = "users" | "roles";

/** What the named people have to be able to do. */
export type AssigneeAbility = "canAnswer" | "canStart";

/** The options of one picker. */
export interface AssigneeOptions {
  /** Names to offer: able ones first, each part in the order of the list. */
  names: string[];
  /** Display label of a name (undefined when the name itself is shown). */
  labelFor(name: string): string | undefined;
  /** Explanation of a name (undefined for none). */
  descriptionFor(name: string): string | undefined;
  /** What is wrong with an entry (undefined for nothing, or when it cannot be told). */
  warningFor(entry: string): string | undefined;
}

/**
 * Whether a text contains a `{{template}}` whose braces are all closed.
 *
 * @param text - The text
 * @returns True for a finished template
 */
export function hasCompleteTemplate(text: string): boolean {
  return text.includes("{{") && !hasOpenTemplate(text);
}

/**
 * Whether a text has a `{{` that is not closed yet.
 *
 * @param text - The text
 * @returns True while a template is being typed
 */
export function hasOpenTemplate(text: string): boolean {
  return text.lastIndexOf("{{") > text.lastIndexOf("}}");
}

/** What keeps a known user or role from doing what is asked. */
function inability(entry: AssignableUser | AssignableRole, ability: AssigneeAbility): string | undefined {
  if (entry[ability]) return undefined;
  if ("name" in entry && entry.users === 0) return t("assigneePicker.noMembers");
  return t(ability === "canAnswer" ? "assigneePicker.cannotAnswer" : "assigneePicker.cannotStart");
}

/**
 * Builds the options of a picker.
 *
 * @param people - All users and roles; null while they are loading or not
 *   readable, which offers nothing and warns about nothing
 * @param kind - Whether users or roles are named
 * @param ability - What the named people have to be able to do
 * @returns The options
 */
export function assigneeOptions(
  people: Assignables | null,
  kind: AssigneeKind,
  ability: AssigneeAbility,
): AssigneeOptions {
  const known = new Map<string, AssignableUser | AssignableRole>(
    kind === "users"
      ? (people?.users ?? []).map((user) => [user.username, user])
      : (people?.roles ?? []).map((role) => [role.name, role]),
  );
  const names = [...known.keys()];
  const able = (name: string) => known.get(name)?.[ability] === true;

  /** What is wrong with a single name. */
  function problem(name: string): string | undefined {
    const entry = known.get(name);
    if (entry) return inability(entry, ability);
    return t(kind === "users" ? "assigneePicker.unknownUser" : "assigneePicker.unknownRole");
  }

  return {
    names: [...names.filter(able), ...names.filter((name) => !able(name))],
    labelFor(name) {
      const entry = known.get(name);
      return entry && "username" in entry && entry.displayName ? `${entry.displayName} (${name})` : undefined;
    },
    descriptionFor(name) {
      const entry = known.get(name);
      if (!entry || !("name" in entry) || !entry.description) return undefined;
      // Some descriptions only repeat the name.
      return entry.description.toLowerCase() === name.toLowerCase() ? undefined : entry.description;
    },
    warningFor(entry) {
      // Templates are only known at run time.
      if (!people || entry.includes("{{")) return undefined;
      // A human task splits an entry at commas; the portal compares it as it is.
      const parts = ability === "canAnswer" ? parseTagList(entry) : [entry];
      if (parts.length <= 1) return problem(parts[0] ?? entry);
      const found = parts.flatMap((name) => {
        const text = problem(name);
        return text ? [`${name}: ${text}`] : [];
      });
      return found.length > 0 ? found.join("; ") : undefined;
    },
  };
}
