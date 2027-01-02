/**
 * Lookup of connection types: the core types plus those registered by active
 * extensions, and their serialization for the frontend.
 *
 * @module
 */

import {
  CONNECTION_TYPE_PATTERN,
  type ConnectionTypeInfo,
  HTTP_CAPABILITY,
  MAIL_CAPABILITIES,
  sensitiveFieldKeys,
} from "@shared/connections";
import type { TObject } from "@sinclair/typebox";
import { HTTP_CONNECTION_TYPE, httpConnectionType } from "./httpType";
import { MAIL_CONNECTION_TYPE, mailConnectionType } from "./mailType";
import { OAUTH_KEY_PREFIX } from "./oauth/tokens";
import { OAUTH_CONNECTION_TYPES } from "./oauthTypes";
import type { ConnectionCapabilityInput, ConnectionTypeDefinition } from "./types";

/** A connection type with where it comes from. */
export interface RegisteredConnectionType {
  /** Type identifier (e.g. "http"). */
  type: string;
  /** The type's definition. */
  definition: ConnectionTypeDefinition;
  /** Extension that registered the type, or null for a core type. */
  extensionName: string | null;
}

/** The connection types built into the core, keyed by type. */
const CORE_CONNECTION_TYPES: Readonly<Record<string, ConnectionTypeDefinition>> = {
  [HTTP_CONNECTION_TYPE]: httpConnectionType,
  [MAIL_CONNECTION_TYPE]: mailConnectionType,
  ...OAUTH_CONNECTION_TYPES,
};

/** The grants an OAuth2 sign-in method may use. */
const OAUTH_GRANTS: readonly string[] = ["authorizationCode", "deviceCode", "clientCredentials"];

/**
 * Whether a connection type is built into the core (and so cannot be
 * registered by an extension).
 *
 * @param type - Type identifier
 * @returns True for a core type
 */
export function isCoreConnectionType(type: string): boolean {
  return Object.hasOwn(CORE_CONNECTION_TYPES, type);
}

/**
 * Checks a connection type's name and definition before registration.
 *
 * @param type - Type identifier
 * @param definition - The definition to check
 * @returns The reason it is invalid, or null when valid
 */
export function connectionTypeProblem(type: string, definition: ConnectionTypeDefinition | undefined): string | null {
  if (!new RegExp(CONNECTION_TYPE_PATTERN).test(type)) {
    return "is not a valid name (lowercase letters, digits, and dashes, starting with a letter)";
  }
  if (isCoreConnectionType(type)) return "is a core type and cannot be overridden";
  if (typeof definition?.label !== "string" || definition.label.trim() === "") return "needs a label";
  if (!Array.isArray(definition.capabilities) || definition.capabilities.some((c) => typeof c !== "string")) {
    return "needs a list of capabilities";
  }
  if (definition.capabilities.includes(HTTP_CAPABILITY) && typeof definition.httpAccess !== "function") {
    return `has the capability "${HTTP_CAPABILITY}" but no httpAccess()`;
  }
  const mail = definition.capabilities.filter((c) => MAIL_CAPABILITIES.includes(c));
  if (mail.length > 0 && typeof definition.mailAccess !== "function") {
    return `has the capability "${mail[0]}" but no mailAccess()`;
  }
  if (definition.capabilitiesOf !== undefined && typeof definition.capabilitiesOf !== "function") {
    return "has a capabilitiesOf that is not a function";
  }
  const modes = Object.keys(definition.authModes ?? {});
  if (modes.length === 0) return "needs at least one sign-in method (authModes)";
  const shared = new Set(Object.keys(definition.fields?.properties ?? {}));
  for (const key of shared) {
    if (key.startsWith(OAUTH_KEY_PREFIX)) return `uses the reserved field name "${key}"`;
  }
  for (const mode of modes) {
    const modeDefinition = definition.authModes[mode];
    for (const key of Object.keys(modeDefinition?.fields?.properties ?? {})) {
      if (shared.has(key)) return `repeats the field "${key}" in sign-in method "${mode}"`;
      if (key.startsWith(OAUTH_KEY_PREFIX)) return `uses the reserved field name "${key}"`;
    }
    const oauth = modeDefinition?.oauth;
    if (oauth && (!OAUTH_GRANTS.includes(oauth.grant) || typeof oauth.settings !== "function")) {
      return `has an invalid OAuth2 sign-in method "${mode}" (needs a grant and settings())`;
    }
  }
  return fieldGroupProblem(definition);
}

/**
 * Checks the field groups of a connection type.
 *
 * @param definition - The definition to check
 * @returns The reason they are invalid, or null when valid (or absent)
 */
function fieldGroupProblem({ fields, fieldGroups }: ConnectionTypeDefinition): string | null {
  if (fieldGroups === undefined) return null;
  if (!Array.isArray(fieldGroups)) return "has fieldGroups that are not a list";
  const plain = new Set(Object.keys(fields?.properties ?? {}));
  for (const key of sensitiveFieldKeys(fields as Record<string, unknown> | undefined)) plain.delete(key);
  const ids = new Set<string>();
  const grouped = new Set<string>();
  for (const { id, label, key, fields: keys } of fieldGroups) {
    if (!id || !label || ids.has(id)) return "needs an own id and a label for each field group";
    ids.add(id);
    if (!Array.isArray(keys) || !keys.includes(key)) return `needs the key field of group "${id}" among its fields`;
    for (const field of keys) {
      if (!plain.has(field)) return `has "${field}" in group "${id}", which is no shared plain field`;
      if (grouped.has(field)) return `has the field "${field}" in more than one group`;
      grouped.add(field);
    }
  }
  return null;
}

/**
 * The capabilities of one connection: its type's capabilities, narrowed by the
 * type's {@link ConnectionTypeDefinition.capabilitiesOf} when it has one.
 *
 * @param definition - The connection's type
 * @param connection - The connection's sign-in method and plain settings
 * @returns The capabilities, in the type's order (empty when `capabilitiesOf` throws)
 */
export function connectionCapabilities(
  definition: ConnectionTypeDefinition,
  connection: ConnectionCapabilityInput,
): string[] {
  if (!definition.capabilitiesOf) return [...definition.capabilities];
  let own: string[];
  try {
    own = definition.capabilitiesOf(connection);
  } catch {
    return [];
  }
  return definition.capabilities.filter((capability) => Array.isArray(own) && own.includes(capability));
}

/**
 * Resolves connection types: the core types first, then the types of active
 * extensions (read lazily, so types appear and disappear with their extension).
 */
export class ConnectionTypeRegistry {
  private extensionTypes: () => readonly RegisteredConnectionType[];

  /**
   * @param extensionTypes - Returns the connection types of the active extensions
   */
  constructor(extensionTypes: () => readonly RegisteredConnectionType[] = () => []) {
    this.extensionTypes = extensionTypes;
  }

  /**
   * Sets where the extension types come from (the extension registry is
   * created after the connection service).
   *
   * @param extensionTypes - Returns the connection types of the active extensions
   */
  setExtensionTypes(extensionTypes: () => readonly RegisteredConnectionType[]): void {
    this.extensionTypes = extensionTypes;
  }

  /**
   * Looks up a connection type.
   *
   * @param type - Type identifier
   * @returns The type, or undefined when neither the core nor an active extension provides it
   */
  get(type: string): RegisteredConnectionType | undefined {
    const core = CORE_CONNECTION_TYPES[type];
    if (core && isCoreConnectionType(type)) return { type, definition: core, extensionName: null };
    return this.extensionTypes().find((t) => t.type === type);
  }

  /**
   * Lists every available connection type: core types first, then extension types.
   *
   * @returns The registered types
   */
  list(): RegisteredConnectionType[] {
    const core = Object.entries(CORE_CONNECTION_TYPES).map(([type, definition]) => ({
      type,
      definition,
      extensionName: null,
    }));
    return [...core, ...this.extensionTypes()];
  }
}

/**
 * Deep-clones a TypeBox schema to plain JSON Schema.
 *
 * @param schema - The schema, or undefined
 * @returns The plain JSON Schema, or undefined
 */
function plainSchema(schema: TObject | undefined): Record<string, unknown> | undefined {
  return schema ? (JSON.parse(JSON.stringify(schema)) as Record<string, unknown>) : undefined;
}

/**
 * Serializes a connection type for the frontend and for extensions: the
 * TypeBox schemas become plain JSON Schema, and the test function a flag.
 *
 * @param registered - The registered type
 * @returns A plain, serializable {@link ConnectionTypeInfo}
 */
export function serializeConnectionType(registered: RegisteredConnectionType): ConnectionTypeInfo {
  const { label, description, icon, capabilities, fields, fieldGroups, authModes, test } = registered.definition;
  return {
    type: registered.type,
    label,
    description,
    icon,
    capabilities: [...capabilities],
    fields: plainSchema(fields),
    ...(fieldGroups ? { fieldGroups: structuredClone(fieldGroups) } : {}),
    authModes: Object.entries(authModes).map(([id, mode]) => ({
      id,
      label: mode.label,
      description: mode.description,
      fields: plainSchema(mode.fields),
      ...(mode.oauth ? { oauth: { grant: mode.oauth.grant } } : {}),
    })),
    testable: typeof test === "function",
    extensionName: registered.extensionName,
  };
}
