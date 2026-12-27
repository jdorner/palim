/**
 * SQLite-backed session store.
 *
 * Provides CRUD operations for conversation sessions and their messages.
 * Messages are stored as opaque JSON blobs matching pi-agent-core's
 * {@link AgentMessage} format, with a lightweight `type` tag for
 * filtering without parsing.
 *
 * @module
 */

import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { TranscriptSourceMessage } from "@shared/chatTranscript";
import { type PresentEntry, readPresentEntries } from "@shared/present";
import * as schema from "@src/db/schema";
import { and, asc, desc, eq, gte, inArray, lt, notInArray, sql } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import createLogger from "logging";
import { nanoid } from "nanoid";
import type {
  CreateSessionOptions,
  GetMessagesOptions,
  GetOrCreateSessionOptions,
  ListSessionsOptions,
  Session,
  SessionData,
  SessionStorePort,
  SessionSummary,
  UserMessageMarker,
} from "./types";

const logger = createLogger("SessionStore");

/**
 * Derives a lightweight type tag from an {@link AgentMessage}'s content.
 *
 * - `"text"` - plain string content or a single text block
 * - `"mixed"` - content array containing tool_use blocks alongside text
 * - `"tool_result"` - role is "tool" or content contains tool_result blocks
 * - `"thinking"` - content contains thinking blocks
 *
 * @param msg - The agent message to classify
 * @returns The type tag string
 */
function deriveTypeTag(msg: AgentMessage): string {
  if (msg.role === "toolResult") return "tool_result";

  const content = msg.content;
  if (typeof content === "string") return "text";
  if (!Array.isArray(content)) return "text";

  const hasToolUse = content.some((b: { type: string }) => b.type === "tool_use");
  const hasToolResult = content.some((b: { type: string }) => b.type === "tool_result");
  const hasThinking = content.some((b: { type: string }) => b.type === "thinking");

  if (hasToolResult) return "tool_result";
  if (hasThinking) return "thinking";
  if (hasToolUse) return "mixed";
  return "text";
}

/**
 * Converts a database row from the sessions table into a {@link SessionData} object.
 *
 * @param row - Raw row from the sessions table
 * @returns Parsed SessionData object
 */
function rowToSession(row: typeof schema.sessions.$inferSelect): SessionData {
  let metadata: Record<string, unknown> | null = null;
  if (row.metadata) {
    try {
      metadata = JSON.parse(row.metadata) as Record<string, unknown>;
    } catch {
      logger.warn(`Failed to parse metadata for session ${row.id}`);
    }
  }
  return {
    id: row.id,
    source: row.source,
    sourceId: row.sourceId,
    userId: row.userId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    metadata,
    title: row.title,
    totalInputTokens: row.totalInputTokens,
    totalOutputTokens: row.totalOutputTokens,
    totalCacheReadTokens: row.totalCacheReadTokens,
    totalCacheWriteTokens: row.totalCacheWriteTokens,
    totalTokens: row.totalTokens,
    lastInputTokens: row.lastInputTokens,
  };
}

/**
 * Converts a database row from the session_messages table back into
 * an {@link AgentMessage}.
 *
 * For toolResult messages, restores `toolCallId` and `toolName` from
 * their dedicated columns so that the LLM message transformer can
 * correctly match tool results to their originating tool calls.
 *
 * @param row - Raw row from the session_messages table
 * @returns Reconstructed AgentMessage
 */
function rowToAgentMessage(row: typeof schema.sessionMessages.$inferSelect): AgentMessage {
  let content: AgentMessage["content"];
  try {
    content = JSON.parse(row.content);
  } catch {
    content = row.content;
  }

  // Restore toolResult-specific fields from dedicated columns
  if (row.role === "toolResult" && row.toolCallId) {
    const present = parsePresent(row.present);
    return {
      role: row.role,
      toolCallId: row.toolCallId,
      toolName: row.toolName ?? "",
      content,
      timestamp: row.timestamp,
      ...(present.length > 0 ? { details: { present } } : {}),
    } as unknown as AgentMessage;
  }

  // Restore assistant-specific fields (api, provider, model) from the usage JSON
  if (row.role === "assistant" && row.usage) {
    try {
      const meta = JSON.parse(row.usage) as Record<string, unknown>;
      return {
        role: row.role,
        content,
        timestamp: row.timestamp,
        api: meta._api,
        provider: meta._provider,
        model: meta._model,
        stopReason: meta._stopReason,
        usage: meta._api ? omitMetaFields(meta) : meta,
      } as unknown as AgentMessage;
    } catch {
      // Fall through to default
    }
  }

  return {
    role: row.role,
    content,
    timestamp: row.timestamp,
  } as unknown as AgentMessage;
}

/**
 * Reads the stored chat cards of a tool result row.
 *
 * @param json - The `present` column
 * @returns The well-formed entries (`[]` for null or malformed JSON)
 */
function parsePresent(json: string | null): PresentEntry[] {
  if (!json) return [];
  try {
    return readPresentEntries({ present: JSON.parse(json) });
  } catch {
    return [];
  }
}

/** Strips internal `_`-prefixed metadata fields from the usage object. */
function omitMetaFields(meta: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(meta)) {
    if (!key.startsWith("_")) {
      result[key] = value;
    }
  }
  return result;
}

/**
 * Serializes an assistant message's usage plus the model identity fields
 * (`api`, `provider`, `model`, `stopReason`) needed to replay it to the LLM.
 *
 * @param msg - The message to serialize
 * @returns The JSON for the `usage` column, or `null` for non-assistant messages
 */
function serializeAssistantMeta(msg: AgentMessage): string | null {
  if (msg.role !== "assistant") return null;
  const m = msg as unknown as { usage?: object; api?: string; provider?: string; model?: string; stopReason?: string };
  return JSON.stringify({
    ...m.usage,
    _api: m.api,
    _provider: m.provider,
    _model: m.model,
    _stopReason: m.stopReason,
  });
}

/** Token counters stored on a session row, as summed from its assistant messages. */
interface TokenTotals {
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCacheReadTokens: number;
  totalCacheWriteTokens: number;
  totalTokens: number;
  lastInputTokens: number;
}

/**
 * Sums the token usage of assistant messages, in order.
 *
 * @param usages - Usage objects of the assistant messages, oldest first
 * @returns The session's token counters for exactly these messages
 */
function sumTokenUsage(usages: unknown[]): TokenTotals {
  const totals: TokenTotals = {
    totalInputTokens: 0,
    totalOutputTokens: 0,
    totalCacheReadTokens: 0,
    totalCacheWriteTokens: 0,
    totalTokens: 0,
    lastInputTokens: 0,
  };
  for (const usage of usages) {
    const u = usage as {
      input?: number;
      output?: number;
      cacheRead?: number;
      cacheWrite?: number;
      totalTokens?: number;
    };
    totals.totalInputTokens += u.input ?? 0;
    totals.totalOutputTokens += u.output ?? 0;
    totals.totalCacheReadTokens += u.cacheRead ?? 0;
    totals.totalCacheWriteTokens += u.cacheWrite ?? 0;
    totals.totalTokens += u.totalTokens ?? 0;
    totals.lastInputTokens = u.input ?? 0;
  }
  return totals;
}

/**
 * Accumulates token usage counters on a session row within a transaction.
 *
 * Increments the running totals for input, output, cache read, cache write,
 * and total tokens, and updates `lastInputTokens` with the current value.
 *
 * @param tx - The active database transaction
 * @param sessionId - The session to update
 * @param usage - The raw usage object from the assistant message
 */
function updateTokenTotals(
  tx: Parameters<Parameters<BunSQLiteDatabase<typeof schema>["transaction"]>[0]>[0],
  sessionId: string,
  usage: unknown,
): void {
  const u = usage as {
    input?: number;
    output?: number;
    cacheRead?: number;
    cacheWrite?: number;
    totalTokens?: number;
  };
  tx.update(schema.sessions)
    .set({
      updatedAt: Date.now(),
      totalInputTokens: sql`${schema.sessions.totalInputTokens} + ${u.input ?? 0}`,
      totalOutputTokens: sql`${schema.sessions.totalOutputTokens} + ${u.output ?? 0}`,
      totalCacheReadTokens: sql`${schema.sessions.totalCacheReadTokens} + ${u.cacheRead ?? 0}`,
      totalCacheWriteTokens: sql`${schema.sessions.totalCacheWriteTokens} + ${u.cacheWrite ?? 0}`,
      totalTokens: sql`${schema.sessions.totalTokens} + ${u.totalTokens ?? 0}`,
      lastInputTokens: u.input ?? 0,
    })
    .where(eq(schema.sessions.id, sessionId))
    .run();
}

/**
 * SQLite-backed implementation of {@link SessionStorePort}.
 *
 * All operations are synchronous (Bun's SQLite driver is sync) and
 * use the shared Drizzle database instance.
 */
export class SessionStore implements SessionStorePort {
  private readonly db: BunSQLiteDatabase<typeof schema>;

  /**
   * @param db - The shared Drizzle database instance
   */
  constructor(db: BunSQLiteDatabase<typeof schema>) {
    this.db = db;
  }

  /**
   * Wraps a plain {@link SessionData} object into a {@link Session}
   * with bound operations that delegate back to this store.
   *
   * @param data - The plain session data
   * @returns A session with bound `append`, `getMessages`, `replaceMessages`, `delete`
   */
  private toHandle(data: SessionData): Session {
    return Object.assign({}, data, {
      append: (msg: AgentMessage) => this.append(data.id, msg),
      getMessages: (opts?: GetMessagesOptions) => this.getMessages(data.id, opts),
      replaceMessages: (msgs: AgentMessage[]) => this.replaceMessages(data.id, msgs),
      delete: () => this.delete(data.id),
    });
  }

  /**
   * Create a new session with a server-generated nanoid.
   *
   * @param opts - Session creation options
   * @returns The created session handle
   */
  create(opts: CreateSessionOptions): Session {
    const now = Date.now();
    const id = nanoid();
    const metadataJson = opts.metadata ? JSON.stringify(opts.metadata) : null;

    this.db
      .insert(schema.sessions)
      .values({
        id,
        source: opts.source,
        sourceId: opts.sourceId ?? null,
        userId: opts.userId ?? null,
        createdAt: now,
        updatedAt: now,
        metadata: metadataJson,
      })
      .run();

    logger.debug(`Created session ${id} (source: ${opts.source}, sourceId: ${opts.sourceId ?? "none"})`);

    return this.toHandle({
      id,
      source: opts.source,
      sourceId: opts.sourceId ?? null,
      userId: opts.userId ?? null,
      createdAt: now,
      updatedAt: now,
      metadata: opts.metadata ?? null,
      title: null,
      totalInputTokens: 0,
      totalOutputTokens: 0,
      totalCacheReadTokens: 0,
      totalCacheWriteTokens: 0,
      totalTokens: 0,
      lastInputTokens: 0,
    });
  }

  /**
   * Retrieve a session by its opaque ID.
   *
   * @param sessionId - The session ID
   * @returns The session handle, or `undefined` if not found
   */
  get(sessionId: string): Session | undefined {
    const row = this.db.select().from(schema.sessions).where(eq(schema.sessions.id, sessionId)).get();
    return row ? this.toHandle(rowToSession(row)) : undefined;
  }

  /**
   * Find a session by source + source-specific ID.
   *
   * @param source - The origin identifier
   * @param sourceId - The caller's own identifier
   * @returns The session handle, or `undefined` if not found
   */
  findBySource(source: string, sourceId: string): Session | undefined {
    const row = this.db
      .select()
      .from(schema.sessions)
      .where(and(eq(schema.sessions.source, source), eq(schema.sessions.sourceId, sourceId)))
      .get();
    return row ? this.toHandle(rowToSession(row)) : undefined;
  }

  /**
   * Atomically find an existing session by (source, sourceId) or create one.
   *
   * Uses INSERT OR IGNORE + SELECT to avoid race conditions.
   *
   * @param opts - Lookup/creation options
   * @returns The existing or newly created session handle
   */
  getOrCreate(opts: GetOrCreateSessionOptions): Session {
    const existing = this.findBySource(opts.source, opts.sourceId);
    if (existing) return existing;

    try {
      return this.create({
        source: opts.source,
        sourceId: opts.sourceId,
        ...(opts.userId !== undefined ? { userId: opts.userId } : {}),
        metadata: opts.metadata,
      });
    } catch (err) {
      // Handle race condition: another caller created it between our check and insert
      const raced = this.findBySource(opts.source, opts.sourceId);
      if (raced) return raced;
      throw err;
    }
  }

  /**
   * Delete a session and all its messages.
   *
   * @param sessionId - The session ID to delete
   */
  delete(sessionId: string): void {
    this.db.transaction((tx) => {
      tx.delete(schema.sessionMessages).where(eq(schema.sessionMessages.sessionId, sessionId)).run();
      tx.delete(schema.sessions).where(eq(schema.sessions.id, sessionId)).run();
    });
    logger.debug(`Deleted session ${sessionId}`);
  }

  /**
   * Delete every session (and its messages) owned by a user, regardless of source.
   *
   * Used when the user account itself is deleted.
   *
   * @param userId - The owning user id
   * @returns The number of sessions deleted
   */
  deleteByUser(userId: string): number {
    const ids = this.db
      .select({ id: schema.sessions.id })
      .from(schema.sessions)
      .where(eq(schema.sessions.userId, userId))
      .all()
      .map((row) => row.id);

    if (ids.length === 0) return 0;

    this.db.transaction((tx) => {
      tx.delete(schema.sessionMessages).where(inArray(schema.sessionMessages.sessionId, ids)).run();
      tx.delete(schema.sessions).where(inArray(schema.sessions.id, ids)).run();
    });

    logger.debug(`Deleted ${ids.length} session(s) of user ${userId}`);
    return ids.length;
  }

  /**
   * Delete stale sessions (and their messages) that have not been updated
   * within the given age, excluding the listed sources.
   *
   * Intended for periodic housekeeping of one-shot, non-interactive sessions
   * (e.g. scheduler, telegram, workflow-triggered agent runs). Interactive
   * sources such as `"chat"` should be excluded, because the server cannot know
   * whether the corresponding conversation still exists in the browser; those
   * are removed only when the user explicitly deletes the conversation.
   *
   * @param opts.olderThanMs - Minimum idle age in ms (based on `updatedAt`) before a session is eligible
   * @param opts.excludeSources - Session sources that must never be purged (defaults to `["chat"]`)
   * @returns The number of sessions deleted
   */
  purgeStaleSessions(opts: { olderThanMs: number; excludeSources?: string[] }): number {
    const excludeSources = opts.excludeSources ?? ["chat"];
    const cutoff = Date.now() - opts.olderThanMs;

    const conditions = [lt(schema.sessions.updatedAt, cutoff)];
    if (excludeSources.length > 0) {
      conditions.push(notInArray(schema.sessions.source, excludeSources));
    }

    const staleIds = this.db
      .select({ id: schema.sessions.id })
      .from(schema.sessions)
      .where(and(...conditions))
      .all()
      .map((row) => row.id);

    if (staleIds.length === 0) return 0;

    this.db.transaction((tx) => {
      tx.delete(schema.sessionMessages).where(inArray(schema.sessionMessages.sessionId, staleIds)).run();
      tx.delete(schema.sessions).where(inArray(schema.sessions.id, staleIds)).run();
    });

    logger.debug(`Purged ${staleIds.length} stale session(s)`);
    return staleIds.length;
  }

  /**
   * List sessions, optionally filtered by source.
   *
   * @param opts - Filter and pagination options
   * @returns Array of session handles ordered by updatedAt descending
   */
  list(opts?: ListSessionsOptions): Session[] {
    let query = this.db.select().from(schema.sessions).orderBy(desc(schema.sessions.updatedAt)).$dynamic();

    const conditions = [];
    if (opts?.source) {
      conditions.push(eq(schema.sessions.source, opts.source));
    }
    if (opts?.userId) {
      conditions.push(eq(schema.sessions.userId, opts.userId));
    }
    if (conditions.length > 0) {
      query = query.where(and(...conditions));
    }
    if (opts?.limit) {
      query = query.limit(opts.limit);
    }
    if (opts?.offset) {
      query = query.offset(opts.offset);
    }

    return query.all().map((row) => this.toHandle(rowToSession(row)));
  }

  /**
   * Append a message to a session.
   *
   * Automatically assigns the next `seq` value and derives the `type`
   * tag from the message content. Updates the session's `updated_at`.
   * For toolResult messages, persists `toolCallId`, `toolName`, and the chat
   * cards of `details.present` in dedicated columns.
   * For assistant messages, persists `usage` as JSON and updates the
   * session's running token totals.
   *
   * @param sessionId - The session to append to
   * @param msg - The agent message to append
   * @param opts - Optional client-generated message ID (chat user messages), used to sync with the UI
   */
  append(sessionId: string, msg: AgentMessage, opts?: { clientId?: string }): void {
    this.db.transaction((tx) => {
      const result = tx
        .select({ maxSeq: sql<number>`COALESCE(MAX(${schema.sessionMessages.seq}), 0)` })
        .from(schema.sessionMessages)
        .where(eq(schema.sessionMessages.sessionId, sessionId))
        .get();
      const nextSeq = (result?.maxSeq ?? 0) + 1;

      const contentJson = JSON.stringify(msg.content);
      const typeTag = deriveTypeTag(msg);

      // Extract toolCallId and toolName for toolResult messages
      const toolCallId = msg.role === "toolResult" ? (msg as unknown as { toolCallId: string }).toolCallId : null;
      const toolName = msg.role === "toolResult" ? (msg as unknown as { toolName: string }).toolName : null;
      // Keep only the chat cards of a tool result's details (see ARCHITECTURE.md, "Chat cards")
      const present = msg.role === "toolResult" ? readPresentEntries((msg as { details?: unknown }).details) : [];

      // Extract usage for assistant messages
      const usage = msg.role === "assistant" ? ((msg as unknown as { usage?: unknown }).usage ?? null) : null;
      // Also persist model identity fields needed for correct LLM serialization (thinking blocks, tool signatures)
      const usageJson = serializeAssistantMeta(msg);

      tx.insert(schema.sessionMessages)
        .values({
          sessionId,
          role: msg.role,
          content: contentJson,
          type: typeTag,
          timestamp: msg.timestamp ?? Date.now(),
          seq: nextSeq,
          toolCallId,
          toolName,
          usage: usageJson,
          clientId: opts?.clientId ?? null,
          present: present.length > 0 ? JSON.stringify(present) : null,
        })
        .run();

      // Update session timestamp and token totals for assistant messages
      if (msg.role === "assistant" && usage) {
        updateTokenTotals(tx, sessionId, usage);
      } else {
        tx.update(schema.sessions).set({ updatedAt: Date.now() }).where(eq(schema.sessions.id, sessionId)).run();
      }
    });
  }

  /**
   * Retrieve messages for a session, ordered by seq ascending.
   *
   * When `limit` is provided without `offset`, returns the most recent
   * N messages (still ordered ascending).
   *
   * @param sessionId - The session to read from
   * @param opts - Pagination options
   * @returns Array of AgentMessages in sequence order
   */
  getMessages(sessionId: string, opts?: GetMessagesOptions): AgentMessage[] {
    if (opts?.limit && !opts.offset) {
      // Get the N most recent messages, but return them in ascending order
      const rows = this.db
        .select()
        .from(schema.sessionMessages)
        .where(eq(schema.sessionMessages.sessionId, sessionId))
        .orderBy(desc(schema.sessionMessages.seq))
        .limit(opts.limit)
        .all();
      return rows.reverse().map(rowToAgentMessage);
    }

    let query = this.db
      .select()
      .from(schema.sessionMessages)
      .where(eq(schema.sessionMessages.sessionId, sessionId))
      .orderBy(asc(schema.sessionMessages.seq))
      .$dynamic();

    if (opts?.limit) {
      query = query.limit(opts.limit);
    }
    if (opts?.offset) {
      query = query.offset(opts.offset);
    }

    return query.all().map(rowToAgentMessage);
  }

  /**
   * Atomically replace all messages in a session.
   *
   * Deletes existing messages and inserts the provided ones with
   * fresh sequential `seq` values. Updates `updated_at` and recomputes
   * running token totals from the new message set.
   *
   * @param sessionId - The session to replace messages in
   * @param msgs - The new message array
   */
  replaceMessages(sessionId: string, msgs: AgentMessage[]): void {
    this.db.transaction((tx) => {
      tx.delete(schema.sessionMessages).where(eq(schema.sessionMessages.sessionId, sessionId)).run();

      if (msgs.length > 0) {
        const rows = msgs.map((msg, i) => ({
          sessionId,
          role: msg.role,
          content: JSON.stringify(msg.content),
          type: deriveTypeTag(msg),
          timestamp: msg.timestamp ?? Date.now(),
          seq: i + 1,
          toolCallId: msg.role === "toolResult" ? (msg as unknown as { toolCallId: string }).toolCallId : null,
          toolName: msg.role === "toolResult" ? (msg as unknown as { toolName: string }).toolName : null,
          usage: serializeAssistantMeta(msg),
        }));
        tx.insert(schema.sessionMessages).values(rows).run();
      }

      const usages = msgs
        .filter((msg) => msg.role === "assistant")
        .map((msg) => (msg as unknown as { usage?: unknown }).usage)
        .filter((usage) => usage != null);
      tx.update(schema.sessions)
        .set({ updatedAt: Date.now(), ...sumTokenUsage(usages) })
        .where(eq(schema.sessions.id, sessionId))
        .run();
    });

    logger.debug(`Replaced messages in session ${sessionId} (${msgs.length} messages)`);
  }

  /**
   * Lists the user messages of a session as sync markers, oldest first.
   *
   * The chat UI identifies its messages by client-generated IDs; these markers
   * let the server locate a UI message in the session without counting.
   *
   * @param sessionId - The session to read from
   * @returns Each user message's `seq` and client ID (`null` for messages stored without one)
   */
  getUserMessageMarkers(sessionId: string): UserMessageMarker[] {
    return this.db
      .select({ seq: schema.sessionMessages.seq, clientId: schema.sessionMessages.clientId })
      .from(schema.sessionMessages)
      .where(and(eq(schema.sessionMessages.sessionId, sessionId), eq(schema.sessionMessages.role, "user")))
      .orderBy(asc(schema.sessionMessages.seq))
      .all();
  }

  /**
   * Reads a session's messages together with their `seq` and client IDs, for
   * converting the session into chat UI messages (see `shared/chatTranscript.ts`).
   *
   * @param sessionId - The session to read from
   * @returns The messages, ordered by `seq`
   */
  getTranscriptRows(sessionId: string): TranscriptSourceMessage[] {
    return this.db
      .select()
      .from(schema.sessionMessages)
      .where(eq(schema.sessionMessages.sessionId, sessionId))
      .orderBy(asc(schema.sessionMessages.seq))
      .all()
      .map((row) => {
        const msg = rowToAgentMessage(row) as unknown as { content: unknown; usage?: unknown };
        const present = parsePresent(row.present);
        return {
          seq: row.seq,
          clientId: row.clientId,
          role: row.role,
          content: msg.content,
          timestamp: row.timestamp,
          ...(msg.usage !== undefined ? { usage: msg.usage } : {}),
          ...(present.length > 0 ? { present } : {}),
        };
      });
  }

  /**
   * Summarizes a user's sessions of one source for listing them: the stored
   * title, the first user message (to derive a title), and the last user
   * message's client ID. Sessions without user messages are included.
   *
   * @param userId - The owning user
   * @param source - The session source to list (e.g. "chat")
   * @returns One summary per session, most recently updated first
   */
  listSessionSummaries(userId: string, source: string): SessionSummary[] {
    return this.list({ userId, source }).map((session) => this.summarize(session));
  }

  /**
   * Summarizes one session like {@link listSessionSummaries}.
   *
   * @param sessionId - The session
   * @returns The summary
   * @throws Error when the session does not exist
   */
  getSessionSummary(sessionId: string): SessionSummary {
    const session = this.get(sessionId);
    if (!session) throw new Error(`Session not found: ${sessionId}`);
    return this.summarize(session);
  }

  /**
   * Sets or clears the title of a session.
   *
   * @param sessionId - The session
   * @param title - The new title, or `null` to derive it from the first user message again
   */
  setTitle(sessionId: string, title: string | null): void {
    this.db
      .update(schema.sessions)
      .set({ title, updatedAt: Date.now() })
      .where(eq(schema.sessions.id, sessionId))
      .run();
  }

  /**
   * Reads a session's first user message and the client ID of its last one.
   *
   * @param session - The session
   * @returns The summary (`firstUserContent` is `""` and `lastUserSeq` 0 without user messages)
   */
  private summarize(session: SessionData): SessionSummary {
    const userMessage = and(eq(schema.sessionMessages.sessionId, session.id), eq(schema.sessionMessages.role, "user"));
    const first = this.db
      .select({ content: schema.sessionMessages.content })
      .from(schema.sessionMessages)
      .where(userMessage)
      .orderBy(asc(schema.sessionMessages.seq))
      .limit(1)
      .get();
    const last = this.db
      .select({ clientId: schema.sessionMessages.clientId, seq: schema.sessionMessages.seq })
      .from(schema.sessionMessages)
      .where(userMessage)
      .orderBy(desc(schema.sessionMessages.seq))
      .limit(1)
      .get();
    let firstUserContent: unknown = "";
    if (first) {
      try {
        firstUserContent = JSON.parse(first.content);
      } catch {
        firstUserContent = first.content;
      }
    }
    return {
      id: session.id,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
      sourceId: session.sourceId,
      title: session.title,
      firstUserContent,
      lastUserClientId: last?.clientId ?? null,
      lastUserSeq: last?.seq ?? 0,
    };
  }

  /**
   * Deletes every message whose `seq` is at least `fromSeq`, keeping the rows
   * before it untouched, and recomputes the session's token totals.
   *
   * @param sessionId - The session to truncate
   * @param fromSeq - The first `seq` to delete
   * @returns The number of messages deleted
   */
  truncateFrom(sessionId: string, fromSeq: number): number {
    const deleted = this.db.transaction((tx) => {
      const removed = tx
        .delete(schema.sessionMessages)
        .where(and(eq(schema.sessionMessages.sessionId, sessionId), gte(schema.sessionMessages.seq, fromSeq)))
        .returning({ id: schema.sessionMessages.id })
        .all();

      const usages = tx
        .select({ usage: schema.sessionMessages.usage })
        .from(schema.sessionMessages)
        .where(and(eq(schema.sessionMessages.sessionId, sessionId), eq(schema.sessionMessages.role, "assistant")))
        .orderBy(asc(schema.sessionMessages.seq))
        .all()
        .flatMap((row) => {
          if (!row.usage) return [];
          try {
            return [JSON.parse(row.usage) as unknown];
          } catch {
            return [];
          }
        });

      tx.update(schema.sessions)
        .set({ updatedAt: Date.now(), ...sumTokenUsage(usages) })
        .where(eq(schema.sessions.id, sessionId))
        .run();
      return removed.length;
    });

    logger.debug(`Truncated session ${sessionId} from seq ${fromSeq} (${deleted} messages)`);
    return deleted;
  }
}
