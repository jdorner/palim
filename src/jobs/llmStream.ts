/**
 * The stream function agent runs use to call the LLM.
 *
 * @module
 */

import type { StreamFn } from "@earendil-works/pi-agent-core";
import type { Model } from "@earendil-works/pi-ai";
import { streamSimple } from "@earendil-works/pi-ai/api/openai-completions";

/** How often a request is repeated after a connection error or a 408, 409, 429 or 5xx response. */
const MAX_RETRIES = 2;

/**
 * Streams an answer from the OpenAI-compatible endpoint every Palim model uses.
 *
 * Sets two things pi-ai decides differently on its own:
 * - It does not repeat failed requests unless told to.
 * - It caps the answer to what its own token estimate leaves of the context
 *   window, down to a single token. The window is only a guess when the
 *   endpoint does not report it, and the safety margin alone fills half of an
 *   8k window, so the cap is switched off (a window of 0) and the server decides.
 *
 * @param model - The model to call, always an `openai-completions` one
 * @param context - The conversation, prepared by the agent loop
 * @param options - Request options from the agent loop
 * @returns The event stream of the answer
 */
export const streamLlm: StreamFn = (model, context, options) =>
  streamSimple({ ...(model as Model<"openai-completions">), contextWindow: 0 }, context, {
    ...options,
    maxRetries: MAX_RETRIES,
  });
