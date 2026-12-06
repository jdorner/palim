/**
 * LLM model types shared between backend and frontend.
 *
 * @module
 */

/** Well-known task categories that can each be assigned a different model. */
export type ModelIntent = "chat" | "vision" | "embedding";

/** All valid model intent values. */
export const MODEL_INTENTS: readonly ModelIntent[] = ["chat", "vision", "embedding"] as const;

/**
 * How much the model reasons before answering. `default` sends nothing and lets
 * the server (or the model's chat template) decide; `off` asks the server to
 * skip reasoning; the rest are sent as the OpenAI-style `reasoning_effort`.
 */
export type ReasoningLevel = "default" | "off" | "minimal" | "low" | "medium" | "high" | "xhigh";

/** All reasoning levels, in the order the settings dropdown lists them. */
export const REASONING_LEVELS: readonly ReasoningLevel[] = [
  "default",
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
] as const;

/** Intents that carry their own reasoning level (embedding models do not reason). */
export type ReasoningIntent = "chat" | "vision";

/** All intents with a configurable reasoning level. */
export const REASONING_INTENTS: readonly ReasoningIntent[] = ["chat", "vision"] as const;

/**
 * Checks whether a value is a known {@link ReasoningLevel}.
 *
 * @param value - The value to check
 * @returns True if the value is one of {@link REASONING_LEVELS}
 */
export function isReasoningLevel(value: unknown): value is ReasoningLevel {
  return typeof value === "string" && (REASONING_LEVELS as readonly string[]).includes(value);
}

/**
 * Checks whether a value is an intent with a configurable reasoning level.
 *
 * @param value - The value to check
 * @returns True if the value is one of {@link REASONING_INTENTS}
 */
export function isReasoningIntent(value: unknown): value is ReasoningIntent {
  return typeof value === "string" && (REASONING_INTENTS as readonly string[]).includes(value);
}

/** An available LLM model from the OpenAI-compatible endpoint. */
export interface AvailableModel {
  /** Model identifier (e.g. "Meta-Llama-3.1-8B-Instruct-Q4_K_M"). */
  id: string;
  /** Owner or provider string from the API. */
  owned_by?: string;
  /** Context window size in tokens. */
  contextWindow: number;
  /** Whether the server supports image/vision input. */
  vision: boolean;
}

/** Response shape for the selected model endpoint. */
export interface SelectedModelResponse {
  /** The currently selected model ID, or null if none is set. */
  modelId: string | null;
  /** Reasoning level per intent (`default` = the server decides). */
  reasoningLevels: Record<ReasoningIntent, ReasoningLevel>;
  /** Context window size of the selected model (in tokens), or null if unknown. */
  contextWindow: number | null;
  /** Per-intent model assignments (null = inherits from default). */
  intents?: Record<ModelIntent, string | null>;
}
