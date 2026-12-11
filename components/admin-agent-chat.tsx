"use client";

/**
 * Admin chat. Streams replies from the admin agent, keeps conversation
 * context, offers starting prompts, and shows each tool call (including
 * sandbox commands and their output) with running and failed states.
 * Reconnects to a run after a refresh, like the storefront chat.
 */
import { useMemo, useRef, useState } from "react";
import { useChat } from "@ai-sdk/react";
import { WorkflowChatTransport } from "@ai-sdk/workflow/client";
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
import { Button } from "@/components/ui/button";

const RUN_KEY = "admin-chat-run-id";
const PENDING_KEY = "admin-chat-pending-question";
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

function getRunId(): string | undefined {
  try {
    return window.sessionStorage.getItem(RUN_KEY) ?? undefined;
  } catch {
    return undefined;
  }
}
function setRunId(id: string | null) {
  try {
    if (id) window.sessionStorage.setItem(RUN_KEY, id);
    else window.sessionStorage.removeItem(RUN_KEY);
  } catch {
    // storage blocked: the chat works, recovery is best-effort
  }
}

/** The question a run is answering, kept so a refresh shows it next to the reply. */
function getPendingQuestion(): string | undefined {
  try {
    return window.sessionStorage.getItem(PENDING_KEY) ?? undefined;
  } catch {
    return undefined;
  }
}
function setPendingQuestion(text: string | null) {
  try {
    if (text) window.sessionStorage.setItem(PENDING_KEY, text);
    else window.sessionStorage.removeItem(PENDING_KEY);
  } catch {
    // storage blocked: best-effort
  }
}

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
  const [input, setInput] = useState("");
  const transport = useRef<WorkflowChatTransport<UIMessage> | null>(null);
  if (transport.current === null) {
    transport.current = new WorkflowChatTransport<UIMessage>({
      api: "/api/admin/chat",
      onChatSendMessage: (response) => {
        const id = response.headers.get("x-workflow-run-id");
        if (id) setRunId(id);
      },
      onChatEnd: () => {
        setRunId(null);
        setPendingQuestion(null);
      },
      prepareReconnectToStreamRequest: ({ api: _api, ...rest }) => {
        const runId = getRunId();
        if (!runId) throw new Error("No admin run to reconnect to.");
        return { ...rest, api: `/api/admin/chat/${encodeURIComponent(runId)}/stream` };
      },
    });
  }
  const resumeOnMount = useMemo(() => Boolean(getRunId()), []);
  // After a refresh the stream replays only the reply, so show the question that
  // started it first. Taken once at mount.
  const restoredQuestion = useMemo(() => (resumeOnMount ? getPendingQuestion() : undefined), [resumeOnMount]);

  const { messages: liveMessages, setMessages, sendMessage, status, stop, error } = useChat({
    transport: transport.current,
    resume: resumeOnMount,
  });
  const messages: UIMessage[] = restoredQuestion
    ? [
        { id: "restored-question", role: "user", parts: [{ type: "text", text: restoredQuestion }] },
        ...liveMessages,
      ]
    : liveMessages;
  const busy = status === "submitted" || status === "streaming";

  const send = (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || busy) return;
    setPendingQuestion(trimmed);
    sendMessage({ text: trimmed });
    setInput("");
  };
  const handleSubmit = (message: PromptInputMessage) => send(message.text);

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

          {status === "submitted" && messages.at(-1)?.role === "user" ? (
            <ToolProgress label="Thinking" />
          ) : null}
          {error ? (
            <ToolProblem message="The admin assistant could not reply. If you were signed out, sign in again and retry." />
          ) : null}
          {!busy && !error && messages.at(-1)?.role === "user" ? (
            <ToolProblem message="The admin assistant did not reply this time. Please send your question again." />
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
            <PromptInputSubmit status={status} onStop={stop} disabled={!busy && !input.trim()} />
          </PromptInputFooter>
        </PromptInput>
        {!busy && messages.length > 0 ? (
          <div className="flex justify-end">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                setRunId(null);
                setPendingQuestion(null);
                setMessages([]);
                window.location.reload();
              }}
            >
              Start a new chat
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
