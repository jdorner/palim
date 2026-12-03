/**
 * Schema helper for step config fields that name a connection.
 *
 * @module
 */

import { type TString, Type } from "@sinclair/typebox";
// Relative import: this module is exported by the extension SDK, which must
// resolve without path aliases.
import { CONNECTION_NAME_PATTERN } from "../../shared/connections";

/** Options for {@link connectionField}. */
export interface ConnectionFieldOptions {
  /** Capabilities the connection must have, all of them (e.g. `["http"]`). */
  capabilities: string[];
  /** Field title shown in the editor. Default `Connection`. */
  title?: string;
  /** Field description shown in the editor and the agent's step docs. */
  description?: string;
}

/**
 * Builds the schema of a step config field that names a connection. The
 * editor offers the connections that have every capability as a dropdown, the
 * agent's step docs list them, and the workflow validator warns about a name
 * that does not exist or lacks a capability. The value is a plain connection
 * name, not a template.
 *
 * @param options - Required capabilities, title, and description
 * @returns A TypeBox string schema with the `connection` annotation
 * @example
 * ```ts
 * const schema = Type.Object({
 *   connection: Type.Optional(connectionField({ capabilities: ["http"] })),
 * });
 * ```
 */
export function connectionField(options: ConnectionFieldOptions): TString {
  return Type.String({
    title: options.title ?? "Connection",
    description:
      options.description ??
      `Name of a connection set up on the Connections page (needs: ${options.capabilities.join(", ")}).`,
    pattern: CONNECTION_NAME_PATTERN,
    template: false,
    connection: { capabilities: [...options.capabilities] },
  });
}
