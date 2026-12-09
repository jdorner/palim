/**
 * Chat card types for setting things up: `connection`, `secret` and
 * `variable`. Each card shows the object when it exists, or a form prefilled
 * from the agent's proposal when it does not (see ARCHITECTURE.md, "Chat
 * cards"). Secret values never pass through here: the secret type has no field
 * for one, and secret fields of a connection proposal are refused.
 *
 * @module
 */

import { type Static, Type } from "@sinclair/typebox";
import {
  CONNECTION_NAME_PATTERN,
  type ConnectionInfo,
  type ConnectionTypeInfo,
  sensitiveFieldKeys,
} from "../../shared/connections";
import { isValidConsumerPattern, missingConsumerPatterns } from "../../shared/consumers";
import { registerPresentType } from "./registry";

/** Valid key of a global secret or variable (same rule as their routes). */
const SETUP_KEY_RE = /^[A-Z][A-Z0-9_]{0,63}$/;

/** Longest proposed description. */
const DESCRIPTION_MAX = 500;

/** Most consumer patterns in a proposal. */
const CONSUMERS_MAX = 20;

const ConsumersField = Type.Optional(
  Type.Array(Type.String({ minLength: 1, maxLength: 128 }), {
    maxItems: CONSUMERS_MAX,
    description: "Consumer patterns that should be allowed, e.g. workflow:<name>",
  }),
);

/** Proposal of a `connection` card. */
export const ConnectionProposal = Type.Object(
  {
    type: Type.Optional(Type.String({ minLength: 1, maxLength: 64, description: "Connection type, e.g. http" })),
    authMode: Type.Optional(Type.String({ minLength: 1, maxLength: 64, description: "Sign-in method of the type" })),
    description: Type.Optional(Type.String({ maxLength: DESCRIPTION_MAX })),
    config: Type.Optional(Type.Record(Type.String(), Type.Unknown(), { description: "Plain (non-secret) settings" })),
    consumers: ConsumersField,
  },
  { additionalProperties: false },
);

/** Proposal of a `secret` card. There is deliberately no field for the value. */
export const SecretProposal = Type.Object(
  { description: Type.Optional(Type.String({ maxLength: DESCRIPTION_MAX })), consumers: ConsumersField },
  { additionalProperties: false },
);

/** Proposal of a `variable` card. */
export const VariableProposal = Type.Object(
  {
    value: Type.Optional(Type.String({ minLength: 1, description: "Proposed value (plain text, not secret)" })),
    description: Type.Optional(Type.String({ maxLength: DESCRIPTION_MAX })),
  },
  { additionalProperties: false },
);

/** What the setup card types read. */
export interface SetupPresentDeps {
  /** A connection by name, or null. */
  getConnection: (name: string) => ConnectionInfo | null;
  /** The available connection types. */
  connectionTypes: () => ConnectionTypeInfo[];
  /** Key and consumers of every global secret, or undefined while the vault is unavailable. */
  globalSecrets: () => { key: string; consumers: string[] }[] | undefined;
  /** Whether a global variable is set. */
  hasVariable: (key: string) => boolean;
}

/**
 * Checks proposed consumer patterns.
 *
 * @param consumers - The proposed patterns, if any
 * @returns An error message, or undefined when all are valid
 */
function consumersProblem(consumers: string[] | undefined): string | undefined {
  const bad = consumers?.find((pattern) => !isValidConsumerPattern(pattern));
  return bad === undefined
    ? undefined
    : `invalid consumer pattern "${bad}" (use workflow:<name>, workflow:*, agent:sandbox, ext:<name> or *)`;
}

/**
 * Notes the proposed consumers an existing object does not grant yet.
 *
 * @param granted - The object's consumer patterns
 * @param proposed - The proposed patterns
 * @returns A summary suffix, or an empty string
 */
function missingAccessNote(granted: string[], proposed: string[] | undefined): string {
  const missing = missingConsumerPatterns(granted, proposed ?? []);
  return missing.length > 0 ? `; not yet allowed for ${missing.join(", ")} (the user can allow it in the card)` : "";
}

/**
 * Checks a proposal for a connection that does not exist yet.
 *
 * @param name - The proposed connection name
 * @param data - The proposal
 * @param types - The available connection types
 * @returns An error message, or undefined when the proposal is usable
 */
export function connectionProposalProblem(
  name: string,
  data: Static<typeof ConnectionProposal> | undefined,
  types: ConnectionTypeInfo[],
): string | undefined {
  const typeList = types.map((t) => t.type).join(", ") || "none";
  if (!data?.type) {
    return `Connection not found: ${name}. To propose a new one, pass --data with at least its type (${typeList}).`;
  }
  const type = types.find((t) => t.type === data.type);
  if (!type) return `unknown connection type "${data.type}". Types: ${typeList}`;
  const mode = data.authMode ? type.authModes.find((m) => m.id === data.authMode) : undefined;
  if (data.authMode && !mode) {
    return `unknown sign-in method "${data.authMode}" for type ${type.type}. Methods: ${type.authModes.map((m) => m.id).join(", ")}`;
  }
  const schemas = [type.fields, ...(mode ? [mode.fields] : type.authModes.map((m) => m.fields))];
  const known = new Set(schemas.flatMap((schema) => Object.keys((schema?.properties as object | undefined) ?? {})));
  const secret = new Set(schemas.flatMap((schema) => sensitiveFieldKeys(schema)));
  for (const key of Object.keys(data.config ?? {})) {
    if (secret.has(key)) {
      return `config.${key} is secret: never pass it in --data. Leave it out; the user enters it in the card.`;
    }
    if (!known.has(key)) return `unknown setting config.${key} for connection type ${type.type}`;
  }
  return undefined;
}

/**
 * Registers the `connection`, `secret` and `variable` card types.
 *
 * @param deps - Lookups of connections, secrets and variables
 * @returns A function that unregisters the types again
 * @throws {Error} If a type of the same name is already registered
 */
export function registerSetupPresentTypes(deps: SetupPresentDeps): () => void {
  const offConnection = registerPresentType("connection", {
    description:
      "A connection with its status; the user can edit it or sign in. If it does not exist, pass a proposal " +
      '(--data \'{"type":"http","authMode":"bearer","config":{"baseUrl":"https://..."},"consumers":["workflow:<name>"]}\'; ' +
      "no secret fields): the user fills in the secrets and creates it in the card.",
    refHint: "<connection-name>",
    dataSchema: ConnectionProposal,
    validate: (ref, data) => {
      if (!new RegExp(CONNECTION_NAME_PATTERN).test(ref)) {
        return `invalid connection name "${ref}" (lowercase letters, digits and dashes, starting with a letter)`;
      }
      const proposal = data as Static<typeof ConnectionProposal> | undefined;
      const problem = consumersProblem(proposal?.consumers);
      if (problem) return problem;
      const existing = deps.getConnection(ref);
      if (existing) {
        return proposal?.type && proposal.type !== existing.type
          ? `connection ${ref} already exists with type ${existing.type}`
          : undefined;
      }
      return connectionProposalProblem(ref, proposal, deps.connectionTypes());
    },
    summarize: (ref, data) => {
      const proposal = data as Static<typeof ConnectionProposal> | undefined;
      const existing = deps.getConnection(ref);
      if (!existing) {
        return `Proposed connection ${ref} (${proposal?.type ?? "unknown type"}): the user can fill in the secrets and create it in the card`;
      }
      const status = existing.status.replace("_", " ");
      return `Connection ${ref} (${existing.type}, ${existing.authMode}): ${status}${missingAccessNote(existing.consumers, proposal?.consumers)}`;
    },
    notes: {
      create: "The user created connection {ref}.",
      update: "The user changed connection {ref}.",
      "sign-in": "The user signed in to connection {ref}.",
      allow: "The user allowed the proposed consumers to use connection {ref}.",
    },
  });

  const offSecret = registerPresentType("secret", {
    description:
      "A global secret, set or not, never its value. The user types the value into the card, so never ask for it in the chat. " +
      'Optional --data \'{"description":"...","consumers":["workflow:<name>"]}\'.',
    refHint: "<SECRET_KEY>",
    dataSchema: SecretProposal,
    validate: (ref, data) => {
      if (!SETUP_KEY_RE.test(ref)) return `invalid secret key "${ref}" (uppercase letters, digits and underscores)`;
      if (!deps.globalSecrets()) return "the secret vault is not available (no master key configured)";
      return consumersProblem((data as Static<typeof SecretProposal> | undefined)?.consumers);
    },
    summarize: (ref, data) => {
      const proposal = data as Static<typeof SecretProposal> | undefined;
      const existing = deps.globalSecrets()?.find((entry) => entry.key === ref);
      if (!existing) return `Secret ${ref}: not set; the user can enter its value in the card`;
      return `Secret ${ref}: set${missingAccessNote(existing.consumers, proposal?.consumers)}`;
    },
    notes: {
      create: "The user set secret {ref}.",
      update: "The user changed secret {ref}.",
      allow: "The user allowed the proposed consumers to use secret {ref}.",
    },
  });

  const offVariable = registerPresentType("variable", {
    description:
      "A global variable (plain text, not secret); the user can set or change it in the card. " +
      'Optional --data \'{"value":"...","description":"..."}\' as a proposal.',
    refHint: "<VARIABLE_KEY>",
    dataSchema: VariableProposal,
    validate: (ref) =>
      SETUP_KEY_RE.test(ref) ? undefined : `invalid variable key "${ref}" (uppercase letters, digits and underscores)`,
    summarize: (ref) =>
      deps.hasVariable(ref)
        ? `Variable ${ref}: set; the user can change it in the card`
        : `Variable ${ref}: not set; the user can set it in the card`,
    notes: {
      create: "The user set variable {ref}.",
      update: "The user changed variable {ref}.",
    },
  });

  return () => {
    offConnection();
    offSecret();
    offVariable();
  };
}
