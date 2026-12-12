"use client";

/**
 * Admin chat. Streams replies from the admin agent, keeps conversation
 * context, offers starting prompts, and shows each tool call (including
 * sandbox commands and their output) with running and failed states.
 *
 * Recovery: the conversation is owned outside React (components/chat/chat-owner.ts)
 * and kept in this tab's session storage only (back-office data must not outlive
 * the tab or a sign-out). A refresh brings the whole conversation back and
 * finishes an answer that was still running exactly once.
 */
import { useEffect, useState } from "react";
import { useChat } from "@ai-sdk/react";
import type { UIMessage } from "ai";
import {
  Conversation,
  ConversationContent,
  ConversationScrollButton,
} from "@/components/ai-elements/conversation";
import {
  Message,
  MessageContent,
  MessageResponse,
} from "@/components/ai-elements/message";
import {
  PromptInput,
  PromptInputBody,
  PromptInputFooter,
  type PromptInputMessage,
  PromptInputSubmit,
  PromptInputTextarea,
  PromptInputTools,
} from "@/components/ai-elements/prompt-input";
import { Suggestion, Suggestions } from "@/components/ai-elements/suggestion";
import { ToolActivity, type ToolStatus } from "@/components/chat/tool-activity";
import { ToolProblem, ToolProgress } from "@/components/chat/product-results";
import { adminChat } from "@/components/chat/admin-chat";
import type { ChatSession } from "@/components/chat/chat-owner";
import { PreviousChats } from "@/components/chat/previous-chats";
import { Button } from "@/components/ui/button";

const SUGGESTIONS = [
  "Which products have the highest return rate?",
  "Which low-stock items are also top sellers?",
  "Summarize this month's revenue and best sellers",
  "How many support tickets are open or urgent?",
];

type ToolPart = Extract<UIMessage["parts"][number], { type: `tool-${string}` }> & {
  input?: unknown;
  output?: unknown;
  errorText?: string;
  state: string;
};

function asRecord(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null ? (v as Record<string, unknown>) : null;
}

function ToolPartView({ part }: { part: ToolPart }) {
  const name = part.type.replace(/^tool-/, "");
  const input = asRecord(part.input);
  const out = asRecord(part.output);

  let status: ToolStatus = "running";
  if (part.state === "output-error") status = "failed";
  else if (part.state === "output-available") {
    status = out && out.ok === false ? "failed" : "done";
  }

  if (name === "bash") {
    const code = typeof input?.code === "string" ? input.code : undefined;
    const command = code === undefined ? undefined : input?.language === "node" ? `node <script>\n${code}` : code;
    const purpose = typeof input?.purpose === "string" ? input.purpose : undefined;
    const stdout = typeof out?.stdout === "string" ? out.stdout : "";
    const stderr = typeof out?.stderr === "string" ? out.stderr : "";
    const exit = typeof out?.exitCode === "number" ? out.exitCode : undefined;
    const warning = typeof out?.warning === "string" ? out.warning : undefined;
    const failedRun = status === "done" && ((exit !== undefined && exit !== 0) || Boolean(warning));
    return (
      <ToolActivity
        name={name}
        purpose={purpose}
        status={failedRun ? "failed" : status}
        command={command}
        output={[stdout, stderr && `[stderr]\n${stderr}`, exit !== undefined ? `[exit ${exit}]` : ""]
          .filter(Boolean)
          .join("\n")}
        error={
          warning
            ? "The output looked invalid (NaN, undefined or Infinity), so the assistant was told not to use it."
            : status === "failed" && typeof out?.error === "string"
              ? out.error
              : part.state === "output-error"
                ? "The command could not be run."
                : undefined
        }
      />
    );
  }

  const error =
    status === "failed"
      ? typeof out?.error === "string"
        ? out.error
        : "This lookup failed."
      : undefined;
  return <ToolActivity name={name} status={status} error={error} />;
}

export function AdminAgentChat() {
  const [session, setSession] = useState<ChatSession | null>(null);

  // Storage is read in an effect, not during render, so the server render and
  // the first client render match.
  useEffect(() => {
    setSession(adminChat.openChat());
  }, []);

  if (!session) {
    return (
      <div role="status" aria-live="polite" className="p-4 text-sm text-muted-foreground">
        Loading chat…
      </div>
    );
  }
  return <ChatBody key={session.chatId} session={session} onSession={setSession} />;
}

function ChatBody({ session, onSession }: { session: ChatSession; onSession: (s: ChatSession) => void }) {
  const [input, setInput] = useState("");
  // resume: true reconnects after a refresh. With nothing in flight it does nothing.
  const { messages, status, error } = useChat({ chat: session.chat, resume: true });

  const busy = status === "submitted" || status === "streaming";
  const resumable = adminChat.hasResumableRun(session);

  const send = (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || busy) return;
    void session.chat.sendMessage({ text: trimmed });
    setInput("");
  };
  const handleSubmit = (message: PromptInputMessage) => send(message.text);

  const lastMessage = messages.at(-1);
  const lastPart = lastMessage?.parts.at(-1);
  const working =
    status === "streaming" &&
    lastMessage?.role === "assistant" &&
    lastPart !== undefined &&
    lastPart.type.startsWith("tool-") &&
    (lastPart as { state?: string }).state === "output-available";
  const endedWithoutReply = !busy && !error && !resumable && lastMessage?.role === "user";

  return (
    <div className="flex h-full min-h-0 flex-col">
      <Conversation className="flex-1">
        <ConversationContent>
          {messages.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              Ask about support tickets, returns, inventory or sales. Calculations run in a secure sandbox.
            </p>
          ) : null}

          {messages.map((message) => (
            <Message key={message.id} from={message.role}>
              <MessageContent>
                {message.parts.map((part, i) => {
                  if (part.type === "text") {
                    return message.role === "user" ? (
                      <p key={i} className="whitespace-pre-wrap">
                        {part.text}
                      </p>
                    ) : (
                      <MessageResponse key={i}>{part.text}</MessageResponse>
                    );
                  }
                  if (part.type.startsWith("tool-")) {
                    return <ToolPartView key={i} part={part as ToolPart} />;
                  }
                  return null;
                })}
              </MessageContent>
            </Message>
          ))}

          {status === "submitted" && lastMessage?.role === "user" ? <ToolProgress label="Thinking" /> : null}
          {working ? <ToolProgress label="Working on it" /> : null}
          {error ? (
            <div className="space-y-2">
              <ToolProblem message="The admin assistant could not reply. If you were signed out, sign in again and retry." />
              <Button type="button" size="sm" variant="outline" onClick={() => void adminChat.retryChat(session)}>
                Try again
              </Button>
            </div>
          ) : null}
          {endedWithoutReply ? (
            <div className="space-y-2">
              <ToolProblem message="The admin assistant did not reply this time. Please try again." />
              <Button type="button" size="sm" variant="outline" onClick={() => void adminChat.retryChat(session)}>
                Try again
              </Button>
            </div>
          ) : null}
        </ConversationContent>
        <ConversationScrollButton />
      </Conversation>

      <div className="flex flex-col gap-3 border-t p-3">
        {messages.length === 0 ? (
          <Suggestions>
            {SUGGESTIONS.map((s) => (
              <Suggestion key={s} suggestion={s} onClick={send} />
            ))}
          </Suggestions>
        ) : null}
        <PromptInput onSubmit={handleSubmit}>
          <PromptInputBody>
            <PromptInputTextarea
              value={input}
              onChange={(e) => setInput(e.currentTarget.value)}
              placeholder="Ask the admin agent…"
              aria-label="Message the admin assistant"
              maxLength={2000}
            />
          </PromptInputBody>
          <PromptInputFooter>
            <PromptInputTools />
            <PromptInputSubmit
              status={status}
              onStop={() => void adminChat.stopChat(session)}
              disabled={!busy && !input.trim()}
            />
          </PromptInputFooter>
        </PromptInput>
        <div className="flex items-center justify-between gap-2">
          <PreviousChats
            list={adminChat.listPreviousChats}
            onOpen={(id) => void adminChat.openArchivedChat(id).then(onSession)}
            note="Figures in old chats are not live. They are from the time each question was asked."
          />
          {messages.length > 0 ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => void adminChat.startNewChat().then(onSession)}
            >
              New chat
            </Button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
