"use client";

/**
 * Storefront shopping chat. Sends messages to the shopping agent, streams the
 * reply, and renders tool results as product components.
 *
 * Recovery: the run id from the server is kept in sessionStorage. After a
 * refresh, the transport reconnects to that run's stream and continues from the
 * last chunk it has, so nothing is duplicated and the work is not started again.
 */
import { useMemo, useRef, useState } from "react";
import { useChat } from "@ai-sdk/react";
import { WorkflowChatTransport } from "@ai-sdk/workflow/client";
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
import {
  CategoriesResult,
  ProductDetailResult,
  ProductGridSkeleton,
  SearchProductsResult,
  ToolProgress,
  ToolProblem,
} from "@/components/chat/product-results";
import { ReturnOrderResult } from "@/components/chat/return-status";
import { Button } from "@/components/ui/button";
import type { UIMessage } from "ai";

const RUN_KEY = "shop-chat-run-id";
const PENDING_KEY = "shop-chat-pending-question";
const SUGGESTIONS = [
  "Show me everything you sell",
  "What categories do you have?",
  "Find a hoodie under my budget",
];

type ToolPart = Extract<UIMessage["parts"][number], { type: `tool-${string}` }>;

function getRunId(): string | undefined {
  try {
    return window.sessionStorage.getItem(RUN_KEY) ?? undefined;
  } catch {
    return undefined; // storage can be blocked; recovery is then best-effort
  }
}

function setRunId(id: string | null) {
  try {
    if (id) window.sessionStorage.setItem(RUN_KEY, id);
    else window.sessionStorage.removeItem(RUN_KEY);
  } catch {
    // ignore: the chat still works without recovery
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
    // ignore: best-effort
  }
}

/** Renders one tool part: progress while it runs, then the component or an honest message. */
function ToolPartView({ part }: { part: ToolPart }) {
  const name = part.type.replace(/^tool-/, "");
  const label: Record<string, string> = {
    searchProducts: "Searching the catalog",
    getAllCategories: "Checking categories",
    getProductDetails: "Loading product details",
    returnOrder: "Starting your return",
  };

  if (part.state === "input-streaming" || part.state === "input-available") {
    return name === "searchProducts" ? (
      <div className="space-y-2">
        <ToolProgress label={label[name] ?? "Working"} />
        <ProductGridSkeleton />
      </div>
    ) : (
      <ToolProgress label={label[name] ?? "Working"} />
    );
  }

  if (part.state === "output-error") {
    return <ToolProblem message="The store could not complete that lookup. Try again in a moment." />;
  }

  if (part.state !== "output-available") return null;
  const output: unknown = part.output;

  switch (name) {
    case "searchProducts":
      return <SearchProductsResult output={output} />;
    case "getAllCategories":
      return <CategoriesResult output={output} />;
    case "getProductDetails":
      return <ProductDetailResult output={output} />;
    case "returnOrder":
      return <ReturnOrderResult output={output} />;
    default:
      return null;
  }
}

export function AgentChat() {
  const [input, setInput] = useState("");
  // Stable across renders so the transport is created once per mount.
  const transport = useRef<WorkflowChatTransport<UIMessage> | null>(null);
  if (transport.current === null) {
    transport.current = new WorkflowChatTransport<UIMessage>({
      api: "/api/chat",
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
        if (!runId) throw new Error("No chat run to reconnect to.");
        return { ...rest, api: `/api/chat/${encodeURIComponent(runId)}/stream` };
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

  const handleSubmit = (message: PromptInputMessage) => {
    send(message.text);
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <Conversation className="flex-1">
        <ConversationContent>
          {messages.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              Ask about products in the store, such as a hoodie, a mug, or a category.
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
            <ToolProblem message="The shopping assistant could not reply. Check your connection and try again." />
          ) : null}

          {/* The gateway can end a turn with no text and no tool output (for example
              when the model call fails). Say so instead of showing nothing. */}
          {!busy &&
          !error &&
          messages.length > 0 &&
          messages.at(-1)?.role === "user" ? (
            <ToolProblem message="The shopping assistant did not reply this time. Please send your question again." />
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
              placeholder="Ask about products…"
              aria-label="Message the shopping assistant"
              maxLength={2000}
            />
          </PromptInputBody>
          <PromptInputFooter>
            <PromptInputTools />
            <PromptInputSubmit
              status={status}
              onStop={stop}
              disabled={!busy && !input.trim()}
            />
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
