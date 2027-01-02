/**
 * Translated texts of connection types: label, description, and sign-in
 * method labels. Core types use the core catalog, extension types their
 * extension's catalog, both under `connectionTypes.<type>.…`, falling back to
 * the English text the type was registered with.
 *
 * @module
 */

import type { ConnectionAuthModeInfo, ConnectionFieldGroup, ConnectionTypeInfo } from "$shared/connections";
import { tx } from "../i18n.svelte";
import { type CoreKey, translateCore } from "../i18nCore";

/**
 * Looks up a text of a connection type.
 *
 * @param type - The connection type
 * @param path - Key below `connectionTypes.<type>.` (e.g. `label`)
 * @param fallback - The registered English text
 * @returns The translation, or the fallback
 */
function typeText(type: ConnectionTypeInfo, path: string, fallback: string): string {
  const key = `connectionTypes.${type.type}.${path}`;
  return type.extensionName
    ? tx(type.extensionName, key, fallback)
    : translateCore(key as CoreKey, { default: fallback });
}

/**
 * The translated label of a connection type.
 *
 * @param type - The connection type
 * @returns The label
 */
export function connectionTypeLabel(type: ConnectionTypeInfo): string {
  return typeText(type, "label", type.label);
}

/**
 * The translated description of a connection type.
 *
 * @param type - The connection type
 * @returns The description, or an empty string when the type has none
 */
export function connectionTypeDescription(type: ConnectionTypeInfo): string {
  return type.description ? typeText(type, "description", type.description) : "";
}

/**
 * The translated label of a sign-in method.
 *
 * @param type - The connection type
 * @param mode - The sign-in method
 * @returns The label
 */
export function authModeLabel(type: ConnectionTypeInfo, mode: ConnectionAuthModeInfo): string {
  return typeText(type, `authModes.${mode.id}.label`, mode.label);
}

/**
 * The translated description of a sign-in method.
 *
 * @param type - The connection type
 * @param mode - The sign-in method
 * @returns The description, or an empty string when the method has none
 */
export function authModeDescription(type: ConnectionTypeInfo, mode: ConnectionAuthModeInfo): string {
  return mode.description ? typeText(type, `authModes.${mode.id}.description`, mode.description) : "";
}

/**
 * The translated label of an optional part of a connection's settings.
 *
 * @param type - The connection type
 * @param group - The field group
 * @returns The label
 */
export function fieldGroupLabel(type: ConnectionTypeInfo, group: ConnectionFieldGroup): string {
  return typeText(type, `groups.${group.id}`, group.label);
}

/**
 * The translated title of a field shared by all sign-in methods.
 *
 * @param type - The connection type
 * @param key - The field's key
 * @returns The title
 */
export function connectionFieldTitle(type: ConnectionTypeInfo, key: string): string {
  const properties = type.fields?.properties as Record<string, { title?: string }> | undefined;
  return typeText(type, `fields.${key}.title`, properties?.[key]?.title ?? key);
}

/**
 * Where the field texts of a connection type are translated, for `StepConfigForm`'s `i18nScope`.
 *
 * @param type - The connection type
 * @returns The scope
 */
export function connectionFieldScope(type: ConnectionTypeInfo): { extension?: string; prefix: string } {
  return { extension: type.extensionName ?? undefined, prefix: `connectionTypes.${type.type}.fields` };
}
