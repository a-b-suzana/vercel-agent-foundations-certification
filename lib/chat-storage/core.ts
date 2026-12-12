/**
 * Browser storage for chat history. Shared by the shopping and admin chats; each
 * agent gets its own keys and limits (see shop.ts and admin.ts).
 *
 * What is stored: settled messages the user already saw, and the run id of a
 * turn that is still running. Never partial answers, never secrets.
 * Everything read back is validated; a corrupted value reads as "no chat".
 * Every storage access is wrapped, so a blocked or full storage never breaks the chat.
 */
import type { UIMessage } from "ai";

export const RUN_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
/** A run id older than this is no longer offered for resume. */
export const RESUMABLE_MS = 30 * 60 * 1000;
export const ARCHIVE_LIMIT = 10;
const TITLE_CHARS = 60;

export type StorageArea = "session" | "local";

export type ChatStorageOptions = {
  /** Key of the current chat (one per agent). */
  storageKey: string;
  /** Key of the archive of previous chats. */
  archiveKey: string;
  /** Prefix of generated chat ids, so a shopping id can never be an admin id. */
  idPrefix: string;
  /** Most messages kept (and sent) per chat. */
  maxMessages: number;
  /** Where the current chat lives. */
  area: StorageArea;
  /** Where previous chats live. */
  archiveArea: StorageArea;
  /** Shrink large tool results when saving or sending. null keeps everything. */
  compact: CompactLimits | null;
};

export type StoredChat = {
  version: 1;
  chatId: string;
  messages: UIMessage[];
  activeRunId: string | null;
  activeRunStartedAt: number | null;
  updatedAt: number;
};

export type ArchivedChat = {
  chatId: string;
  title: string;
  updatedAt: number;
  messages: UIMessage[];
};

const ROLES = new Set(["user", "assistant", "system"]);
const FINISHED_TOOL_STATES = new Set(["output-available", "output-error", "output-denied"]);

function getArea(area: StorageArea): Storage | null {
  try {
    if (typeof window === "undefined") return null;
    return area === "session" ? window.sessionStorage : window.localStorage;
  } catch {
    return null; // blocked by the browser: the chat still works without history
  }
}

function readJson(area: StorageArea, key: string): unknown {
  try {
    const raw = getArea(area)?.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function writeJson(area: StorageArea, key: string, value: unknown): boolean {
  const store = getArea(area);
  if (!store) return false;
  try {
    store.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false; // quota or blocked: the caller may retry with less
  }
}

function removeKey(area: StorageArea, key: string) {
  try {
    getArea(area)?.removeItem(key);
  } catch {
    // ignore
  }
}

export function isValidRunId(value: unknown): value is string {
  return typeof value === "string" && RUN_ID_PATTERN.test(value);
}

/** Shape check only: a message from storage is trusted to render, never to be executed. */
export function isStoredMessage(value: unknown): value is UIMessage {
  if (typeof value !== "object" || value === null) return false;
  const m = value as Record<string, unknown>;
  return (
    typeof m.id === "string" &&
    typeof m.role === "string" &&
    ROLES.has(m.role) &&
    Array.isArray(m.parts) &&
    m.parts.every((p) => typeof p === "object" && p !== null && typeof (p as { type?: unknown }).type === "string")
  );
}

/**
 * Remove assistant tool parts that never finished, and assistant messages left
 * empty by that. A dangling tool call makes the next model request invalid.
 */
export function sanitizeMessages(messages: UIMessage[]): UIMessage[] {
  const out: UIMessage[] = [];
  for (const message of messages) {
    if (message.role !== "assistant") {
      out.push(message);
      continue;
    }
    const parts = message.parts.filter((part) => {
      if (!part.type.startsWith("tool-")) return true;
      const state = (part as { state?: unknown }).state;
      return typeof state === "string" && FINISHED_TOOL_STATES.has(state);
    });
    if (parts.length > 0) out.push({ ...message, parts });
  }
  return out;
}

export type CompactLimits = {
  /** A tool result larger than this (as JSON) is shrunk. */
  maxTotal: number;
  /** When shrinking, any single field larger than this is dropped. */
  maxField: number;
};

/**
 * Shrink very large tool results before they are saved or sent again. A 500-row
 * back-office result would fill browser storage and every later request, and the
 * assistant's written answer already carries what mattered. Small fields (the ok
 * flag, the sandbox file name, command output) are kept, so the chat still
 * renders and the agent knows where the full data was saved.
 */
export function compactToolOutputs(messages: UIMessage[], limits: CompactLimits): UIMessage[] {
  const size = (value: unknown): number => {
    try {
      return JSON.stringify(value)?.length ?? 0;
    } catch {
      return Number.MAX_SAFE_INTEGER;
    }
  };
  return messages.map((message) => {
    if (message.role !== "assistant") return message;
    let changed = false;
    const parts = message.parts.map((part) => {
      if (!part.type.startsWith("tool-")) return part;
      const tool = part as { state?: unknown; output?: unknown };
      if (tool.state !== "output-available" || size(tool.output) <= limits.maxTotal) return part;
      const out = (typeof tool.output === "object" && tool.output !== null ? tool.output : {}) as Record<string, unknown>;
      const kept: Record<string, unknown> = {};
      const dropped: string[] = [];
      for (const [key, value] of Object.entries(out)) {
        if (size(value) > limits.maxField) dropped.push(key);
        else kept[key] = value;
      }
      changed = true;
      return {
        ...part,
        output: {
          ...kept,
          ok: out.ok === false ? false : true,
          note: `Large fields (${dropped.join(", ") || "result"}) were left out of the saved conversation. Fetch the data again if you need it.`,
        },
      } as typeof part;
    });
    return changed ? { ...message, parts } : message;
  });
}

/** Keep the newest messages, starting on a user message so the model never sees an answer with no question. */
export function trimMessages(messages: UIMessage[], max: number): UIMessage[] {
  if (messages.length <= max) return messages;
  let start = messages.length - max;
  while (start < messages.length && messages[start].role !== "user") start++;
  return messages.slice(start);
}

export function createChatId(idPrefix: string): string {
  try {
    return `${idPrefix}${crypto.randomUUID()}`;
  } catch {
    return `${idPrefix}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  }
}

function titleOf(messages: UIMessage[]): string | null {
  const first = messages.find((m) => m.role === "user");
  const text = first?.parts.find((p) => p.type === "text") as { text?: string } | undefined;
  const collapsed = (text?.text ?? "").replace(/\s+/g, " ").trim();
  if (!collapsed) return null;
  return collapsed.length > TITLE_CHARS ? `${collapsed.slice(0, TITLE_CHARS - 1)}…` : collapsed;
}

export function createChatStorage(options: ChatStorageOptions) {
  const { storageKey, archiveKey, idPrefix, maxMessages, area, archiveArea, compact } = options;

  /** What may be saved or sent: finished tool calls only, large results shrunk, newest messages. */
  function prepare(messages: UIMessage[]): UIMessage[] {
    const clean = sanitizeMessages(messages);
    return trimMessages(compact ? compactToolOutputs(clean, compact) : clean, maxMessages);
  }

  function readRaw(): StoredChat | null {
    const value = readJson(area, storageKey) as Partial<StoredChat> | null;
    if (!value || typeof value !== "object" || value.version !== 1) return null;
    if (typeof value.chatId !== "string" || !value.chatId.startsWith(idPrefix)) return null;
    if (!Array.isArray(value.messages) || !value.messages.every(isStoredMessage)) return null;
    const runId = value.activeRunId ?? null;
    if (runId !== null && !isValidRunId(runId)) return null;
    return {
      version: 1,
      chatId: value.chatId,
      messages: value.messages,
      activeRunId: runId,
      activeRunStartedAt: runId ? (typeof value.activeRunStartedAt === "number" ? value.activeRunStartedAt : null) : null,
      updatedAt: typeof value.updatedAt === "number" ? value.updatedAt : 0,
    };
  }

  function writeRaw(chat: StoredChat) {
    const stamped: StoredChat = { ...chat, messages: trimMessages(chat.messages, maxMessages), updatedAt: Date.now() };
    if (writeJson(area, storageKey, stamped)) return;
    // Quota: keep only the newest few messages rather than losing the chat.
    writeJson(area, storageKey, { ...stamped, messages: trimMessages(stamped.messages, 10) });
  }

  function loadOrCreateChat(): StoredChat {
    const existing = readRaw();
    if (existing) return existing;
    const fresh: StoredChat = {
      version: 1,
      chatId: createChatId(idPrefix),
      messages: [],
      activeRunId: null,
      activeRunStartedAt: null,
      updatedAt: Date.now(),
    };
    writeRaw(fresh);
    return fresh;
  }

  function getResumableRunId(chat: StoredChat): string | null {
    if (!chat.activeRunId || chat.activeRunStartedAt === null) return null;
    return Date.now() - chat.activeRunStartedAt <= RESUMABLE_MS ? chat.activeRunId : null;
  }

  function readActiveRunId(): string | null {
    const chat = readRaw();
    return chat ? getResumableRunId(chat) : null;
  }

  function saveTurnStarted(chatId: string, messages: UIMessage[], runId: string) {
    const chat = readRaw();
    if (!chat || chat.chatId !== chatId) return;
    writeRaw({
      ...chat,
      messages: prepare(messages),
      activeRunId: runId,
      activeRunStartedAt: Date.now(),
    });
  }

  /** Save settled messages. With clearRun, also forget the run id in the same write. */
  function saveMessages(chatId: string, messages: UIMessage[], opts: { clearRun: boolean }) {
    const chat = readRaw();
    if (!chat || chat.chatId !== chatId) return;
    writeRaw({
      ...chat,
      messages: prepare(messages),
      activeRunId: opts.clearRun ? null : chat.activeRunId,
      activeRunStartedAt: opts.clearRun ? null : chat.activeRunStartedAt,
    });
  }

  function clearActiveRun(chatId: string) {
    const chat = readRaw();
    if (!chat || chat.chatId !== chatId) return;
    writeRaw({ ...chat, activeRunId: null, activeRunStartedAt: null });
  }

  function clearChat() {
    removeKey(area, storageKey);
  }

  function readArchive(): ArchivedChat[] {
    const value = readJson(archiveArea, archiveKey);
    if (!Array.isArray(value)) return [];
    return value.filter(
      (c): c is ArchivedChat =>
        typeof c === "object" &&
        c !== null &&
        typeof (c as ArchivedChat).chatId === "string" &&
        typeof (c as ArchivedChat).title === "string" &&
        Array.isArray((c as ArchivedChat).messages) &&
        (c as ArchivedChat).messages.every(isStoredMessage),
    );
  }

  function archiveChat(chatId: string, messages: UIMessage[]) {
    const clean = prepare(messages);
    const title = titleOf(clean);
    if (!title) return; // nothing the shopper or employee asked: nothing to keep
    const entry: ArchivedChat = { chatId, title, updatedAt: Date.now(), messages: clean };
    const others = readArchive().filter((c) => c.chatId !== chatId);
    const next = [entry, ...others].slice(0, ARCHIVE_LIMIT);
    if (!writeJson(archiveArea, archiveKey, next)) {
      writeJson(archiveArea, archiveKey, next.slice(0, 3)); // quota: keep the newest few
    }
  }

  function listArchivedChats(): ArchivedChat[] {
    return readArchive().sort((a, b) => b.updatedAt - a.updatedAt);
  }

  /** Move an archived chat back into the current-chat slot. False if it no longer exists. */
  function restoreArchivedChat(chatId: string): boolean {
    const archived = readArchive().find((c) => c.chatId === chatId);
    if (!archived) return false;
    writeArchiveWithout(chatId);
    writeRaw({
      version: 1,
      chatId: archived.chatId,
      messages: archived.messages,
      activeRunId: null,
      activeRunStartedAt: null,
      updatedAt: Date.now(),
    });
    return true;
  }

  function writeArchiveWithout(chatId: string) {
    const next = readArchive().filter((c) => c.chatId !== chatId);
    writeJson(archiveArea, archiveKey, next);
  }

  return {
    prepare,
    loadOrCreateChat,
    getResumableRunId,
    readActiveRunId,
    saveTurnStarted,
    saveMessages,
    clearActiveRun,
    clearChat,
    archiveChat,
    listArchivedChats,
    restoreArchivedChat,
  };
}

export type ChatStorage = ReturnType<typeof createChatStorage>;
