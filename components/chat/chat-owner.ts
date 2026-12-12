/**
 * Owns one agent's AI SDK `Chat` OUTSIDE React, so closing the panel (the
 * mobile sheet unmounts its content) or resizing the window does not abort a
 * running answer. One owner per agent; the shopping and admin owners share this
 * code but never share a Chat, storage key or run id.
 *
 * Recovery rules (kept deliberately small, and tested):
 *  1. Only SETTLED messages are stored. A partly streamed answer is never saved:
 *     a resume replays the run's durable stream from the start and rebuilds it.
 *  2. The finished answer and the cleared run id are saved in ONE write, in
 *     onFinish. Clearing the run id earlier could lose the answer if the tab died.
 *  3. If the turn may still be running (connection lost, an abort the user did
 *     not cause), keep the run id and save nothing, so a later resume works.
 *  4. The user's own Stop is final: save what is there and forget the run.
 *  5. Before a replay, the unfinished copy of the answer on screen is dropped,
 *     so a retry never shows the answer twice.
 */
import { Chat } from "@ai-sdk/react";
import { WorkflowChatTransport } from "@ai-sdk/workflow/client";
import type { ChatTransport, UIMessage } from "ai";
import { isValidRunId, sanitizeMessages, type ArchivedChat, type ChatStorage } from "@/lib/chat-storage/core";

export type ChatSession = {
  chatId: string;
  chat: Chat<UIMessage>;
  /** Run id of the turn in flight, if any. */
  runId: string | null;
  /** True while a Stop the user asked for is being handled. */
  userStopped: boolean;
  /** True when the last error was a lost connection rather than a failed answer. */
  connectionLost: boolean;
  /** True once, right after the chat is opened from storage with an unfinished run. */
  pendingResume: boolean;
};

export type ChatOwnerOptions = {
  storage: ChatStorage;
  /** Chat route, for example /api/chat. Reconnect uses `${api}/${runId}/stream`. */
  api: string;
  /** Tool name whose call must never be repeated by a retry (shopping: returnOrder). */
  sideEffectTool?: string;
};

function isConnectionError(error: unknown): boolean {
  return (
    error instanceof TypeError ||
    (error instanceof Error && error.message.startsWith("Failed to reconnect after"))
  );
}

/** Messages up to and including the last user message (drops an unfinished answer after it). */
function endAtLastUser(messages: UIMessage[]): UIMessage[] {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "user") return messages.slice(0, i + 1);
  }
  return messages;
}

export function createChatOwner({ storage, api, sideEffectTool }: ChatOwnerOptions) {
  let current: ChatSession | null = null;

  function createSession(chatId: string, messages: UIMessage[], runId: string | null): ChatSession {
    const session: ChatSession = {
      chatId,
      // assigned just below; the transport callbacks only run later
      chat: undefined as unknown as Chat<UIMessage>,
      runId,
      userStopped: false,
      connectionLost: false,
      pendingResume: runId !== null,
    };

    const inner = new WorkflowChatTransport<UIMessage>({
      api,
      // Always replay from the first chunk; the server transform skips what the client has.
      initialStartIndex: 0,
      maxConsecutiveErrors: 4,
      prepareSendMessagesRequest: ({ messages: outgoing }) => ({
        body: { messages: storage.prepare(outgoing) },
      }),
      onChatSendMessage: (response, options) => {
        const id = response.headers.get("x-workflow-run-id");
        if (!isValidRunId(id)) return;
        session.runId = id;
        storage.saveTurnStarted(session.chatId, options.messages, id);
      },
      prepareReconnectToStreamRequest: ({ api: _api, ...rest }) => {
        const id = storage.readActiveRunId() ?? session.runId;
        if (!isValidRunId(id)) throw new Error("No chat run to reconnect to.");
        return { ...rest, api: `${api}/${encodeURIComponent(id)}/stream` };
      },
      // No onChatEnd: clearing the run id there can race the save in onFinish.
    });

    const transport: ChatTransport<UIMessage> = {
      resumeStreamIsReplay: true,
      sendMessages: (options) => {
        session.userStopped = false;
        session.connectionLost = false;
        return inner.sendMessages(options);
      },
      reconnectToStream: async (options) => {
        const id = storage.readActiveRunId() ?? session.runId;
        if (!isValidRunId(id)) return null; // nothing in flight: not an error
        session.userStopped = false;
        session.connectionLost = false;
        // The replay rebuilds the whole answer, so remove any partial copy first.
        const visible = session.chat.messages;
        const trimmed = endAtLastUser(visible);
        if (trimmed.length !== visible.length) session.chat.messages = trimmed;
        return inner.reconnectToStream({ ...options, startIndex: 0 });
      },
    };

    session.chat = new Chat<UIMessage>({
      id: chatId,
      messages,
      transport,
      onError: (error) => {
        session.connectionLost = isConnectionError(error);
      },
      onFinish: ({ messages: finished, isAbort, isDisconnect, isError }) => {
        if (current !== session) return; // a newer chat replaced this one
        const interruptedByUs = isAbort && !session.userStopped;
        const mayStillBeRunning = isDisconnect || (isError && session.connectionLost) || interruptedByUs;
        session.userStopped = false;
        if (mayStillBeRunning) return; // keep the run id; save nothing
        session.runId = null;
        storage.saveMessages(session.chatId, finished, { clearRun: true });
      },
    });
    return session;
  }

  /** Open the stored chat (or a new empty one). Safe to call twice in a row. */
  function openChat(): ChatSession {
    const stored = storage.loadOrCreateChat();
    if (current && current.chatId === stored.chatId) return current;
    let runId = storage.getResumableRunId(stored);
    if (stored.activeRunId && !runId) storage.clearActiveRun(stored.chatId); // too old: do not loop on it
    if (runId && !isValidRunId(runId)) runId = null;
    current = createSession(stored.chatId, stored.messages, runId);
    return current;
  }

  async function leaveCurrentChat() {
    const leaving = current;
    current = null;
    if (!leaving) return;
    leaving.userStopped = true;
    try {
      await leaving.chat.stop();
    } catch {
      // stopping an idle chat can throw; nothing to do
    }
    const finished = leaving.chat.status === "ready" ? leaving.chat.messages : endAtLastUser(leaving.chat.messages);
    storage.archiveChat(leaving.chatId, finished);
    storage.clearChat();
  }

  async function startNewChat(): Promise<ChatSession> {
    await leaveCurrentChat();
    return openChat();
  }

  async function openArchivedChat(chatId: string): Promise<ChatSession> {
    await leaveCurrentChat();
    storage.restoreArchivedChat(chatId);
    return openChat();
  }

  async function stopChat(session: ChatSession) {
    session.userStopped = true;
    try {
      await session.chat.stop();
    } catch {
      // ignore
    }
  }

  function hasResumableRun(session: ChatSession): boolean {
    return Boolean(storage.readActiveRunId() ?? session.runId);
  }

  /** Did the last turn already run the side-effect tool (shopping: returnOrder)? */
  function lastTurnHadSideEffect(session: ChatSession): boolean {
    if (!sideEffectTool) return false;
    const messages = session.chat.messages;
    let lastUser = -1;
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === "user") {
        lastUser = i;
        break;
      }
    }
    return messages.slice(lastUser + 1).some((m) => m.parts.some((p) => p.type === `tool-${sideEffectTool}`));
  }

  /** Try again: resume a run that may still be going, else ask again. Never repeats a side effect. */
  async function retryChat(session: ChatSession) {
    session.chat.clearError();
    if (hasResumableRun(session)) {
      await session.chat.resumeStream();
      return;
    }
    if (lastTurnHadSideEffect(session)) return; // the component shows the "check first" message
    await session.chat.regenerate();
  }

  function listPreviousChats(): ArchivedChat[] {
    return storage.listArchivedChats();
  }

  return {
    openChat,
    startNewChat,
    openArchivedChat,
    stopChat,
    retryChat,
    hasResumableRun,
    lastTurnHadSideEffect,
    listPreviousChats,
    sanitize: sanitizeMessages,
  };
}

export type ChatOwner = ReturnType<typeof createChatOwner>;
