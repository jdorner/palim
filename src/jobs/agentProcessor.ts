/**
 * Reusable agent processor - extracts the shared "create agent, subscribe to
 * events, prompt, collect result" pattern from the queue factories.
 *
 * Queue factories no longer need to know about {@link Agent}, models,
 * skills, or tools - all of that is injected via {@link AgentProcessorConfig}.
 */

import type { AgentEvent, AgentMessage, AgentTool, ThinkingLevel } from "@earendil-works/pi-agent-core";
import { Agent } from "@earendil-works/pi-agent-core";
import type { Model, TextContent } from "@earendil-works/pi-ai";
import type { EventBus } from "@src/extensions/engine/eventBus";
import type {
  AgentEventContext,
  AgentProcessorResult,
  BeforeAgentStartEvent,
  CoreQueueName,
} from "@src/extensions/types";
import { convertToLlm } from "@src/present/notes";
import type { QueueJob } from "@src/queue";
import { getSessionStore } from "@src/session";
import { createSandboxTools, SANDBOX_TOOL_NAMES } from "@src/tools/file";
import type { Bash } from "just-bash";
import { streamLlm } from "./llmStream";

/** Dependencies injected into the agent processor at call time. */
export interface AgentProcessorConfig {
  /** LLM model to use. */
  model: Model<"openai-completions">;
  /**
   * Tool names to make available to the agent.
   * Sandbox tool names (e.g. `"exec"`, `"read_file"`) are created from the
   * shell instance. All other names are resolved via {@link toolResolver}.
   */
  tools: string[];
  /**
   * Resolves a non-sandbox tool name to its {@link AgentTool} instance.
   * Called for every name in {@link tools} that is not a sandbox tool.
   * Return `undefined` to silently skip an unresolvable name.
   */
  toolResolver?: (name: string) => AgentTool | undefined;
  /** API key for the LLM provider. */
  apiKey: string;
  /** System prompt (already assembled). */
  systemPrompt: string;
  /**
   * Thinking level passed to the agent. Take it from the same
   * resolved model as {@link model} (`getModelForIntent`): the two together decide what
   * pi-ai sends as `reasoning_effort`.
   */
  thinkingLevel: ThinkingLevel;
  /** Session ID for conversation context. */
  sessionId: string;
  /** Factory to create an isolated shell instance scoped to the given skills. */
  shellFactory?: (skills: string[]) => Promise<Bash>;
  /** Skill names to mount in the shell for this agent run. */
  skills?: string[];
  /** Event bus for dispatching the before_agent_start event. */
  eventBus?: EventBus;
  /** Which queue is running this agent (used in before_agent_start event payload). */
  queue?: CoreQueueName;
  /** Optional routing context (source, chat ID, etc.) passed to before_agent_start. */
  context?: AgentEventContext;
}

/**
 * Result returned by {@link runAgent}. Defined once in the public extension
 * types (it is also what `ctx.agent.run` returns) and re-exported here.
 */
export type { AgentProcessorResult };

/**
 * Runs an agent to completion, reporting logs to the
 * provided {@link QueueJob}.
 *
 * Messages are loaded from the session store (via `config.sessionId`).
 * Callers must append the user message to the session before invoking.
 *
 * Event dispatching: When `config.eventBus` is present, agent lifecycle events
 * are automatically dispatched to the bus enriched with `config.context` and
 * the job ID. Callers can override this behavior by providing an explicit
 * `onAgentEvent` callback (e.g. workflows that stamp extra routing metadata).
 *
 * @param job - The queue job (used for logging)
 * @param config - Injected dependencies (model, tools, API key, sessionId, etc.)
 * Cancellation: when `job.signal` aborts, the in-flight LLM request is
 * aborted and the run throws the signal's reason (logged to the job), so the
 * job ends `failed`. On the chat queue, what the agent produced until then is
 * kept in the session, since the user has seen it; elsewhere nothing is appended.
 *
 * @param onAgentEvent - Optional override callback. When provided, replaces the
 *   automatic EventBus dispatch for agent lifecycle events.
 * @returns The processing result
 * @throws The abort reason when the job is cancelled, or the agent's error
 */
export async function runAgent(
  job: QueueJob<unknown>,
  config: AgentProcessorConfig,
  onAgentEvent?: (event: AgentEvent) => void,
): Promise<AgentProcessorResult> {
  const signal = job.signal;
  let shell: Bash | null = null;

  try {
    // Resolve tool names to instances
    const requestedNames = new Set(config.tools);
    const resolvedTools: AgentTool[] = [];

    // Create sandbox tools from the shell (if available)
    if (config.shellFactory) {
      shell = await config.shellFactory(config.skills ?? []);
      for (const tool of createSandboxTools(shell)) {
        if (requestedNames.has(tool.name)) {
          resolvedTools.push(tool);
        }
      }
    }

    // Resolve remaining (non-sandbox) names via the resolver
    if (config.toolResolver) {
      for (const name of requestedNames) {
        if (SANDBOX_TOOL_NAMES.has(name)) continue; // already handled above
        const tool = config.toolResolver(name);
        if (tool) resolvedTools.push(tool);
      }
    }

    const tools = resolvedTools;

    // Build messages - load from session store
    const sessionStore = getSessionStore();
    const messages: AgentMessage[] = sessionStore.getMessages(config.sessionId);

    signal?.throwIfAborted();

    // Dispatch before_agent_start - let extensions mutate systemPrompt and messages
    let systemPrompt = config.systemPrompt;
    if (config.eventBus) {
      const beforeEvent: BeforeAgentStartEvent = {
        type: "before_agent_start",
        queue: config.queue ?? "agents",
        systemPrompt,
        messages,
        sessionId: config.sessionId,
        context: config.context,
      };
      await config.eventBus.dispatchAwait(beforeEvent);
      systemPrompt = beforeEvent.systemPrompt;
    }

    const agent = new Agent({
      initialState: {
        model: config.model,
        tools,
        thinkingLevel: config.thinkingLevel,
        systemPrompt: systemPrompt,
      },
      // Folds card notes (`uiNote`) into the user message they came with.
      convertToLlm,
      streamFn: streamLlm,
      getApiKey: () => config.apiKey,
      // No attribution headers: providers such as OpenRouter would list the requests as pi's.
      identity: { attribution: null },
    });
    // The agent starts with a system message (prompt and tools) of its own; it is
    // rebuilt for every run and must not end up in the session.
    const initialMessageCount = agent.state.messages.length;

    // Cancellation aborts the in-flight LLM request (and the tool loop).
    signal?.throwIfAborted();
    const onAbort = () => agent.abort();
    signal?.addEventListener("abort", onAbort, { once: true });

    // Log conversation context and prompt in chronological order.
    // Prior turns (everything before the last user message) are logged as context,
    // then the new user prompt follows in the correct position.
    if (messages.length > 0) {
      const priorMessages = messages.slice(0, -1);
      const lastMessage = messages.at(-1)!;

      for (const msg of priorMessages) {
        const text = extractMessageText(msg);
        if (text) {
          const label = msg.role === "user" ? "User" : msg.role === "assistant" ? "Assistant" : msg.role;
          await job.log(`**${label}:**\n\n${text}`);
        }
      }

      const promptText = extractMessageText(lastMessage);
      if (promptText) {
        await job.log(`**Prompt:**\n\n${promptText}`);
      }
    }

    // Track how many messages are replayed by the agent framework so we can
    // skip logging their message_end events (they are already logged above).
    const replayedMessageCount = messages.length;
    let replayedSeen = 0;

    let assistantMessage = "";
    let thinkingBuffer = "";

    // Resolve the event dispatch function: explicit callback takes precedence,
    // otherwise auto-dispatch to the EventBus with routing context.
    const dispatchEvent: ((event: AgentEvent) => void) | undefined = onAgentEvent
      ? onAgentEvent
      : config.eventBus
        ? (event) => {
            config.eventBus!.dispatch({
              ...event,
              context: config.context ? { ...config.context, jobId: job.id } : undefined,
            });
          }
        : undefined;

    agent.subscribe(async (event) => {
      dispatchEvent?.(event);

      // The agent framework replays message_start/message_end for all prompt
      // messages (the full session history). Skip logging those since we
      // already logged them as context above.
      if (event.type === "message_end" && replayedSeen < replayedMessageCount) {
        replayedSeen++;
        return;
      }
      if (event.type === "message_start" && replayedSeen < replayedMessageCount) {
        return;
      }

      if (event.type === "message_update") {
        const assistantEvent = event.assistantMessageEvent;
        if (assistantEvent?.type === "thinking_delta" && assistantEvent.delta) {
          thinkingBuffer += assistantEvent.delta;
        }
        if (assistantEvent?.type === "thinking_end" && thinkingBuffer) {
          await job.log(`***Thinking:***\n\n${thinkingBuffer}`);
          thinkingBuffer = "";
        }
      }

      if (event.type === "tool_execution_start") {
        await job.log(`**Executing tool:**\n\n${event.toolName} ${JSON.stringify(event.args)}`);
      }

      if (event.type === "tool_execution_end") {
        const toolResults: TextContent[] = event.result.content.filter((m: TextContent) => m.type === "text");
        if (toolResults?.[0]) {
          await job.log(`**Tool call result:**\n\n${toolResults[0].text}`);
        }
      }

      if (event.type === "message_end" && event.message.role === "assistant") {
        if (event.message.stopReason === "length") {
          throw new Error("Maximum response length exceeded.");
        }

        const textMessages = event.message.content.filter((m) => m.type === "text");
        if (textMessages.length > 0) {
          assistantMessage = textMessages[0]?.text || "";
          await job.log(assistantMessage);
        }
      }
    });

    try {
      await agent.prompt(messages);
    } finally {
      signal?.removeEventListener("abort", onAbort);
    }

    // What this run added after the session's messages.
    const newMessages = agent.state.messages.slice(initialMessageCount + replayedMessageCount);

    // A cancelled run fails the job: its partial answer is no result. The chat
    // user has seen that answer, though, so the conversation keeps it.
    if (signal?.aborted && config.queue === "chat") {
      for (const msg of cancelledMessages(newMessages)) sessionStore.append(config.sessionId, msg);
    }
    signal?.throwIfAborted();

    if (agent.state.errorMessage) {
      throw new Error(agent.state.errorMessage);
    }

    // Auto-append new messages to the session on successful completion
    for (const msg of newMessages) {
      sessionStore.append(config.sessionId, msg);
    }

    return { answer: assistantMessage, state: agent.state, timestamp: Date.now() };
  } catch (err: unknown) {
    // Once cancelled, whatever the abort surfaced as (an AbortError from the
    // LLM request, a tool failure) is reported as the cancellation itself.
    const error: unknown = signal?.aborted ? signal.reason : err;
    await job.log(`**Error:** ${error instanceof Error ? error.message : String(error)}`);
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Selects what a cancelled run leaves in the session: its finished messages,
 * and the text and thinking of the message that was cut off. Tool calls of
 * that message never ran, so they are dropped; a message with nothing left is
 * dropped as a whole. The cut-off message keeps `stopReason: "aborted"`
 * (`convertToLlm` prepares it for the model).
 *
 * @param messages - The messages the run added
 * @returns The messages to append to the session
 */
function cancelledMessages(messages: AgentMessage[]): AgentMessage[] {
  return messages.flatMap((msg) => {
    if (msg.role !== "assistant" || (msg.stopReason !== "aborted" && msg.stopReason !== "error")) return [msg];
    const content = msg.content.filter(
      (block) => (block.type === "text" && block.text) || (block.type === "thinking" && block.thinking),
    );
    return content.length > 0 ? [{ ...msg, content }] : [];
  });
}

/** Content block shape for text extraction. */
interface ContentBlock {
  type: string;
  text?: string;
}

/**
 * Extracts a plain-text representation from an {@link AgentMessage}.
 *
 * Handles both string content (user messages appended via session store) and
 * array content (assistant messages with content blocks).
 *
 * @param msg - The agent message to extract text from
 * @returns The text content, or undefined if no text could be extracted
 */
function extractMessageText(msg: AgentMessage): string | undefined {
  if (typeof msg.content === "string") {
    return msg.content;
  }
  if (Array.isArray(msg.content)) {
    const textBlock = (msg.content as ContentBlock[]).find((c) => c.type === "text");
    return textBlock?.text;
  }
  return undefined;
}
