/**
 * Backend registry of chat card types for the sandbox program `present`.
 *
 * A type says what its `ref` names, which `data` it accepts (a proposal for an
 * object that does not exist yet, or a view of one that does), how to
 * check that the object exists, and how to summarize it in one line. The
 * frontend registers how to render each type (`frontend/src/lib/present/presenters.ts`).
 *
 * @module
 */

import type { TSchema } from "@sinclair/typebox";
import { PRESENT_TYPE_PATTERN } from "../../shared/present";

/** Where a `present` call runs. */
export interface PresentCallContext {
  /** The shell's working directory, as the sandbox sees it (e.g. `/home/user/work/reports`). */
  cwd: string;
}

/** A chat card type, as the backend knows it. */
export interface PresentTypeDefinition {
  /** One line for `present --help`: what the card shows and offers. */
  description: string;
  /** What `ref` names, for `present --help` (e.g. `<workflow-name>`). */
  refHint: string;
  /** Schema of the `data` (a proposal or a view). A type without one takes no `--data`. */
  dataSchema?: TSchema;
  /**
   * Checks that the referenced object exists (or that a proposal makes sense).
   *
   * @param ref - The referenced object
   * @param data - The proposal, already checked against {@link dataSchema}
   * @param context - Where the call runs
   * @returns An error message for the agent, or `undefined` when the call is fine
   */
  validate?: (
    ref: string,
    data: Record<string, unknown> | undefined,
    context: PresentCallContext,
  ) => string | undefined | Promise<string | undefined>;
  /**
   * Turns a valid ref into the form stored in the entry, e.g. a run ID into
   * `<workflow>/<runId>`, so the frontend can link the object and its parent
   * without loading it. Called after {@link validate}; without it the ref is
   * stored as given.
   *
   * @param ref - The referenced object, as the agent gave it
   * @param context - Where the call runs
   * @returns The ref to store
   */
  canonicalRef?: (ref: string, context: PresentCallContext) => string | Promise<string>;
  /**
   * Describes the object in one line. The agent gets it as the command's
   * output, and the card shows it when it cannot load the object.
   *
   * @param ref - The referenced object
   * @param data - The proposal, if any
   * @param context - Where the call runs
   * @returns The summary
   */
  summarize: (
    ref: string,
    data: Record<string, unknown> | undefined,
    context: PresentCallContext,
  ) => string | Promise<string>;
  /**
   * What the agent is told after the user acted on the card, one sentence per
   * action the card offers, with `{ref}` for the card's ref (e.g.
   * `{ activate: "The user activated workflow {ref}." }`). A note for an
   * action without a template is dropped. See `src/present/notes.ts`.
   */
  notes?: Record<string, string>;
}

/** Registered types, in registration order. */
const types = new Map<string, PresentTypeDefinition>();

/**
 * Registers a chat card type.
 *
 * @param type - The type name (see `PRESENT_TYPE_PATTERN`)
 * @param definition - How the type is checked and summarized
 * @returns A function that unregisters the type again
 * @throws {Error} If the name is invalid or already registered
 */
export function registerPresentType(type: string, definition: PresentTypeDefinition): () => void {
  if (!PRESENT_TYPE_PATTERN.test(type)) throw new Error(`Invalid card type name: "${type}"`);
  if (types.has(type)) throw new Error(`Card type "${type}" is already registered`);
  types.set(type, definition);
  return () => {
    if (types.get(type) === definition) types.delete(type);
  };
}

/**
 * Looks up a registered chat card type.
 *
 * @param type - The type name
 * @returns The definition, or `undefined` when the type is not registered
 */
export function getPresentType(type: string): PresentTypeDefinition | undefined {
  return types.get(type);
}

/**
 * Lists the registered chat card types.
 *
 * @returns `[name, definition]` pairs, in registration order
 */
export function listPresentTypes(): [string, PresentTypeDefinition][] {
  return [...types.entries()];
}
