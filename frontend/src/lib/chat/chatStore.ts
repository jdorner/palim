/**
 * IndexedDB persistence layer for chat conversations and messages.
 * Database: "chat-store:<userId>" (one per user, see `setChatStoreUser`), version 1.
 * Object stores: "conversations" (idx_updatedAt), "messages" (idx_conversationId).
 */

import type { CardNote, PresentEntry } from "$shared/present";
import { appendCardNote, withoutSentNotes } from "../present/cardNotes";
import { uuid } from "../utils";

/** A chat conversation. */
export interface Conversation {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  /** Server-side session ID, persisted so edits/deletes can sync after reload. */
  sessionId?: string;
  /** The server session's `updatedAt` when the messages were last replaced from it (resync). */
  syncedAt?: number;
  /** Card actions not yet sent to the agent; they go with the next chat message (see `cardNotes.ts`). */
  pendingCardNotes?: CardNote[];
}

/** A persisted segment of an assistant response: text, thinking, a group of tool calls, actions, or a chat card. */
export type MessageSegment =
  | { type: "text"; content: string }
  | { type: "thinking"; content: string }
  | { type: "tools"; tools: { name: string; summary: string }[] }
  | {
      type: "actions";
      actions: {
        label: string;
        endpoint: string;
        method: string;
        variant: "default" | "destructive";
        body?: Record<string, unknown>;
      }[];
    }
  | { type: "present"; entry: PresentEntry };

/** A single message within a conversation. */
export interface Message {
  id: string;
  conversationId: string;
  role: "user" | "assistant" | "system";
  content: string;
  createdAt: number;
  /** Queue job ID that produced this response (assistant messages only). */
  jobId?: string;
  /** Interleaved text/tool segments preserving the order they arrived (assistant messages only). */
  segments?: MessageSegment[];
  /** Token usage data for this response turn (assistant messages only). */
  usage?: { input: number; output: number; cacheRead: number; cacheWrite: number; totalTokens: number };
}

const DB_NAME_PREFIX = "chat-store";
const DB_VERSION = 1;

/** The user whose database all operations target, or null when logged out. */
let scopeUserId: string | null = null;
/** Callers waiting for a user scope to be set (e.g. during page load before identity resolves). */
let scopeWaiters: ((userId: string) => void)[] = [];
/** The open (or opening) database for the current user scope. */
let dbEntry: { userId: string; db: Promise<IDBDatabase> } | null = null;

/**
 * Scopes the chat store to a user. Each user gets a separate IndexedDB
 * database, so conversations never leak between accounts sharing a browser.
 * Passing null (logout) closes the current database; subsequent operations
 * wait until a user is set again.
 * @param userId - The authenticated user's id, or null when logged out.
 */
export function setChatStoreUser(userId: string | null): void {
  if (userId === scopeUserId) return;
  if (dbEntry) {
    dbEntry.db.then((db) => db.close()).catch(() => {});
    dbEntry = null;
  }
  scopeUserId = userId;
  if (userId) {
    const waiters = scopeWaiters;
    scopeWaiters = [];
    for (const resolve of waiters) resolve(userId);
  }
}

/**
 * Resolves with the current user scope, waiting until one is set.
 * @returns The scoped user id.
 */
function waitForUser(): Promise<string> {
  if (scopeUserId) return Promise.resolve(scopeUserId);
  return new Promise((resolve) => scopeWaiters.push(resolve));
}

/**
 * Returns the database for the current user scope, opening it if needed.
 * @returns The opened IDBDatabase instance.
 */
async function initDB(): Promise<IDBDatabase> {
  const userId = await waitForUser();
  if (dbEntry?.userId !== userId) {
    dbEntry = { userId, db: openDB(`${DB_NAME_PREFIX}:${userId}`) };
  }
  return dbEntry.db;
}

/**
 * Opens or upgrades an IndexedDB database.
 * Creates "conversations" and "messages" object stores on first run.
 * @param name - The database name.
 * @returns The opened IDBDatabase instance.
 */
function openDB(name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;

      if (!db.objectStoreNames.contains("conversations")) {
        const convStore = db.createObjectStore("conversations", { keyPath: "id" });
        convStore.createIndex("idx_updatedAt", "updatedAt", { unique: false });
      }

      if (!db.objectStoreNames.contains("messages")) {
        const msgStore = db.createObjectStore("messages", { keyPath: "id" });
        msgStore.createIndex("idx_conversationId", "conversationId", { unique: false });
      }
    };

    request.onsuccess = () => {
      const db = request.result;
      // Another tab deletes or upgrades the database: let go, so it is not
      // blocked; the next operation opens it again.
      db.onversionchange = () => {
        db.close();
        if (dbEntry?.userId && name === `${DB_NAME_PREFIX}:${dbEntry.userId}`) dbEntry = null;
      };
      resolve(db);
    };

    request.onerror = () => reject(request.error);
  });
}

/**
 * Generates a conversation title from message content, truncated to 50 characters.
 * @param content - The raw message content to derive a title from.
 * @returns A title string of at most 50 characters.
 */
export function generateTitle(content: string): string {
  const trimmed = content.trim();
  if (trimmed.length <= 50) return trimmed;
  return `${trimmed.slice(0, 47)}...`;
}

/**
 * Makes sure a conversation mirrors a server session, under the ID every
 * client gives it. Idempotent, also across tabs sharing the database: an
 * existing conversation with that ID only gets the session ID set.
 * @param mirror - The conversation ID, the session, its title and timestamps.
 * @returns The conversation, and whether it was created.
 */
export async function ensureMirrorConversation(mirror: {
  id: string;
  sessionId: string;
  title: string;
  createdAt: number;
  updatedAt: number;
}): Promise<{ conversation: Conversation; created: boolean }> {
  const db = await initDB();

  return new Promise((resolve, reject) => {
    const tx = db.transaction("conversations", "readwrite");
    const store = tx.objectStore("conversations");
    let result: { conversation: Conversation; created: boolean };
    const getReq = store.get(mirror.id);
    getReq.onsuccess = () => {
      const existing = getReq.result as Conversation | undefined;
      if (existing) {
        const conversation = { ...existing, sessionId: mirror.sessionId };
        store.put(conversation);
        result = { conversation, created: false };
      } else {
        const conversation: Conversation = { ...mirror };
        store.add(conversation);
        result = { conversation, created: true };
      }
    };
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(tx.error);
  });
}

/**
 * Creates a new conversation in the store.
 * @param title - The conversation title.
 * @returns The newly created Conversation.
 */
export async function createConversation(title: string): Promise<Conversation> {
  const db = await initDB();
  const now = Date.now();
  const conversation: Conversation = {
    id: uuid(),
    title,
    createdAt: now,
    updatedAt: now,
  };

  return new Promise((resolve, reject) => {
    const tx = db.transaction("conversations", "readwrite");
    tx.objectStore("conversations").add(conversation);
    tx.oncomplete = () => resolve(conversation);
    tx.onerror = () => reject(tx.error);
  });
}

/**
 * Retrieves all conversations, sorted by updatedAt descending (most recent first).
 * @returns Array of all stored Conversations.
 */
export async function getConversations(): Promise<Conversation[]> {
  const db = await initDB();

  return new Promise((resolve, reject) => {
    const tx = db.transaction("conversations", "readonly");
    const index = tx.objectStore("conversations").index("idx_updatedAt");
    const request = index.getAll();
    request.onsuccess = () => {
      const results = request.result as Conversation[];
      results.reverse();
      resolve(results);
    };
    request.onerror = () => reject(request.error);
  });
}

/**
 * Updates the title of an existing conversation.
 * @param id - The conversation ID.
 * @param title - The new title.
 */
export async function updateConversationTitle(id: string, title: string): Promise<void> {
  const db = await initDB();

  return new Promise((resolve, reject) => {
    const tx = db.transaction("conversations", "readwrite");
    const store = tx.objectStore("conversations");
    const getReq = store.get(id);

    getReq.onsuccess = () => {
      const conv = getReq.result as Conversation | undefined;
      if (!conv) {
        reject(new Error(`Conversation ${id} not found`));
        return;
      }
      conv.title = title;
      conv.updatedAt = Date.now();
      store.put(conv);
    };

    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/**
 * Changes fields of a conversation without bumping its `updatedAt`, so the
 * change does not mark it unread.
 * @param id - The conversation ID.
 * @param patch - The fields to change.
 */
export async function patchConversation(id: string, patch: Partial<Pick<Conversation, "title">>): Promise<void> {
  const db = await initDB();

  return new Promise((resolve, reject) => {
    const tx = db.transaction("conversations", "readwrite");
    const store = tx.objectStore("conversations");
    const getReq = store.get(id);
    getReq.onsuccess = () => {
      const conv = getReq.result as Conversation | undefined;
      if (conv) store.put({ ...conv, ...patch });
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/**
 * Deletes a conversation and all its associated messages.
 * @param id - The conversation ID to delete.
 */
export async function deleteConversation(id: string): Promise<void> {
  const db = await initDB();

  return new Promise((resolve, reject) => {
    const tx = db.transaction(["conversations", "messages"], "readwrite");

    tx.objectStore("conversations").delete(id);

    const msgIndex = tx.objectStore("messages").index("idx_conversationId");
    const cursorReq = msgIndex.openCursor(IDBKeyRange.only(id));
    cursorReq.onsuccess = () => {
      const cursor = cursorReq.result;
      if (cursor) {
        cursor.delete();
        cursor.continue();
      }
    };

    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/**
 * Adds a message to a conversation. Also updates the conversation's updatedAt timestamp.
 * @param msg - The message data; without an `id`, one is generated. A stored message with the same ID is replaced.
 * @returns The persisted message.
 */
export async function addMessage(msg: Omit<Message, "id"> & { id?: string }): Promise<Message> {
  const db = await initDB();
  const message: Message = { ...msg, id: msg.id ?? uuid() };

  return new Promise((resolve, reject) => {
    const tx = db.transaction(["messages", "conversations"], "readwrite");

    // put, not add: a new answer to the same user message takes the old one's ID.
    tx.objectStore("messages").put(message);

    // Update conversation's updatedAt
    const convStore = tx.objectStore("conversations");
    const getReq = convStore.get(msg.conversationId);
    getReq.onsuccess = () => {
      const conv = getReq.result as Conversation | undefined;
      if (conv) {
        conv.updatedAt = Date.now();
        convStore.put(conv);
      }
    };

    tx.oncomplete = () => resolve(message);
    tx.onerror = () => reject(tx.error);
  });
}

/**
 * Retrieves all messages for a conversation, sorted by createdAt ascending.
 * @param conversationId - The conversation ID to fetch messages for.
 * @returns Array of Messages in chronological order.
 */
export async function getMessages(conversationId: string): Promise<Message[]> {
  const db = await initDB();

  return new Promise((resolve, reject) => {
    const tx = db.transaction("messages", "readonly");
    const index = tx.objectStore("messages").index("idx_conversationId");
    const request = index.getAll(IDBKeyRange.only(conversationId));
    request.onsuccess = () => {
      const results = request.result as Message[];
      results.sort((a, b) => a.createdAt - b.createdAt);
      resolve(results);
    };
    request.onerror = () => reject(request.error);
  });
}

/**
 * Deletes a message and all messages created after it within the same conversation.
 * @param conversationId - The conversation the messages belong to.
 * @param fromCreatedAt - The createdAt timestamp of the message to delete from (inclusive).
 */
export async function deleteMessagesFrom(conversationId: string, fromCreatedAt: number): Promise<void> {
  const db = await initDB();

  return new Promise((resolve, reject) => {
    const tx = db.transaction("messages", "readwrite");
    const index = tx.objectStore("messages").index("idx_conversationId");
    const cursorReq = index.openCursor(IDBKeyRange.only(conversationId));

    cursorReq.onsuccess = () => {
      const cursor = cursorReq.result;
      if (cursor) {
        const msg = cursor.value as Message;
        if (msg.createdAt >= fromCreatedAt) {
          cursor.delete();
        }
        cursor.continue();
      }
    };

    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/**
 * Replaces all messages of a conversation in one transaction (resync from the
 * server session). The conversation takes the session's `updatedAt` (as
 * `updatedAt` and `syncedAt`), so its place in the list and its unread state
 * follow the server's last change, not the moment of the resync.
 * @param conversationId - The conversation whose messages to replace.
 * @param messages - The new messages, oldest first.
 * @param sessionUpdatedAt - The server session's `updatedAt`.
 * @returns The stored messages, oldest first.
 */
export async function replaceMessages(
  conversationId: string,
  messages: Omit<Message, "conversationId">[],
  sessionUpdatedAt: number,
): Promise<Message[]> {
  const db = await initDB();
  const stored: Message[] = messages.map((m) => ({ ...m, conversationId }));

  return new Promise((resolve, reject) => {
    const tx = db.transaction(["messages", "conversations"], "readwrite");
    const msgStore = tx.objectStore("messages");
    const cursorReq = msgStore.index("idx_conversationId").openCursor(IDBKeyRange.only(conversationId));
    cursorReq.onsuccess = () => {
      const cursor = cursorReq.result;
      if (cursor) {
        cursor.delete();
        cursor.continue();
        return;
      }
      // put, not add: user messages keep their IDs, which a stray copy of the
      // same session elsewhere must not turn into a failed resync.
      for (const m of stored) msgStore.put(m);
    };

    const convStore = tx.objectStore("conversations");
    const getReq = convStore.get(conversationId);
    getReq.onsuccess = () => {
      const conv = getReq.result as Conversation | undefined;
      if (conv) convStore.put({ ...conv, updatedAt: sessionUpdatedAt, syncedAt: sessionUpdatedAt });
    };

    tx.oncomplete = () => resolve(stored);
    tx.onerror = () => reject(tx.error);
  });
}

/**
 * Deletes a single message by ID.
 * @param id - The message ID to delete.
 */
export async function deleteMessage(id: string): Promise<void> {
  const db = await initDB();

  return new Promise((resolve, reject) => {
    const tx = db.transaction("messages", "readwrite");
    tx.objectStore("messages").delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/**
 * Updates the server-side session ID on a conversation.
 * @param conversationId - The conversation ID.
 * @param sessionId - The server session ID to persist.
 */
export async function updateConversationSessionId(conversationId: string, sessionId: string): Promise<void> {
  const db = await initDB();

  return new Promise((resolve, reject) => {
    const tx = db.transaction("conversations", "readwrite");
    const store = tx.objectStore("conversations");
    const getReq = store.get(conversationId);

    getReq.onsuccess = () => {
      const conv = getReq.result as Conversation | undefined;
      if (!conv) {
        reject(new Error(`Conversation ${conversationId} not found`));
        return;
      }
      conv.sessionId = sessionId;
      store.put(conv);
    };

    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/**
 * Updates the content (and optionally segments) of an existing message.
 * @param id - The message ID.
 * @param content - The new content.
 * @param segments - Optional updated segments array.
 */
export async function updateMessageContent(id: string, content: string, segments?: MessageSegment[]): Promise<void> {
  const db = await initDB();

  return new Promise((resolve, reject) => {
    const tx = db.transaction("messages", "readwrite");
    const store = tx.objectStore("messages");
    const getReq = store.get(id);

    getReq.onsuccess = () => {
      const msg = getReq.result as Message | undefined;
      if (!msg) {
        reject(new Error(`Message ${id} not found`));
        return;
      }
      msg.content = content;
      if (segments !== undefined) {
        // Deep-clone to strip Svelte 5 reactive proxies which are not
        // compatible with IndexedDB's structured clone algorithm.
        msg.segments = JSON.parse(JSON.stringify(segments));
      }
      store.put(msg);
    };

    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/**
 * Records a card action for a conversation, to be sent with its next
 * message. Does not bump `updatedAt`. A missing conversation is ignored.
 * @param conversationId - The conversation ID.
 * @param note - What the user did on the card.
 */
export async function addPendingCardNote(conversationId: string, note: CardNote): Promise<void> {
  const db = await initDB();

  return new Promise((resolve, reject) => {
    const tx = db.transaction("conversations", "readwrite");
    const store = tx.objectStore("conversations");
    const getReq = store.get(conversationId);
    getReq.onsuccess = () => {
      const conv = getReq.result as Conversation | undefined;
      if (conv) store.put({ ...conv, pendingCardNotes: appendCardNote(conv.pendingCardNotes ?? [], note) });
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/**
 * Reads the card notes a conversation has not sent yet.
 * @param conversationId - The conversation ID.
 * @returns The notes, oldest first.
 */
export async function getPendingCardNotes(conversationId: string): Promise<CardNote[]> {
  const db = await initDB();

  return new Promise((resolve, reject) => {
    const tx = db.transaction("conversations", "readonly");
    const getReq = tx.objectStore("conversations").get(conversationId);
    getReq.onsuccess = () => resolve((getReq.result as Conversation | undefined)?.pendingCardNotes ?? []);
    getReq.onerror = () => reject(getReq.error);
  });
}

/**
 * Removes card notes once the server has them. Only the given notes go, so
 * notes recorded while the request was in flight stay for the next message.
 * @param conversationId - The conversation ID.
 * @param sent - The notes that were sent (as read by `getPendingCardNotes`).
 */
export async function dropPendingCardNotes(conversationId: string, sent: CardNote[]): Promise<void> {
  if (sent.length === 0) return;
  const db = await initDB();

  return new Promise((resolve, reject) => {
    const tx = db.transaction("conversations", "readwrite");
    const store = tx.objectStore("conversations");
    const getReq = store.get(conversationId);
    getReq.onsuccess = () => {
      const conv = getReq.result as Conversation | undefined;
      if (!conv?.pendingCardNotes) return;
      const rest = withoutSentNotes(conv.pendingCardNotes, sent);
      store.put({ ...conv, pendingCardNotes: rest.length > 0 ? rest : undefined });
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
