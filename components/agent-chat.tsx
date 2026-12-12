"use client";

/**
 * Storefront shopping chat. Sends messages to the shopping agent, streams the
 * reply, and renders tool results as product components.
 *
 * Recovery: the conversation is owned outside React (components/chat/chat-owner.ts)
 * and kept in browser storage, so a refresh, a closed panel or a dropped
 * connection brings back the whole conversation, finishes an answer that was
 * still running exactly once, and keeps context for the next question.
 */
import { useEffect, useState } from "react";
import { useChat } from "@ai-sdk/react";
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
import { PreviousChats } from "@/components/chat/previous-chats";
import { ReturnOrderResult } from "@/components/chat/return-status";
import { shopChat } from "@/components/chat/shop-chat";
import type { ChatSession } from "@/components/chat/chat-owner";
import { Button } from "@/components/ui/button";
import type { UIMessage } from "ai";

const SUGGESTIONS = [
  "Show me everything you sell",
  "What categories do you have?",
  "Find a hoodie under my budget",
];

type ToolPart = Extract<UIMessage["parts"][number], { type: `tool-${string}` }>;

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
  const [session, setSession] = useState<ChatSession | null>(null);

  // Storage is read in an effect, not during render, so the server render and
  // the first client render match.
  useEffect(() => {
    setSession(shopChat.openChat());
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
  const resumable = shopChat.hasResumableRun(session);

  const send = (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || busy) return;
    void session.chat.sendMessage({ text: trimmed });
    setInput("");
  };

  const handleSubmit = (message: PromptInputMessage) => {
    send(message.text);
  };

  const lastMessage = messages.at(-1);
  const lastPart = lastMessage?.parts.at(-1);
  // The model is deciding what to do next after a finished tool call.
  const working =
    status === "streaming" &&
    lastMessage?.role === "assistant" &&
    lastPart !== undefined &&
    lastPart.type.startsWith("tool-") &&
    (lastPart as { state?: string }).state === "output-available";

  const checkOrderFirst = Boolean(error) && shopChat.lastTurnHadSideEffect(session) && !resumable;
  const endedWithoutReply = !busy && !error && !resumable && lastMessage?.role === "user";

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

          {status === "submitted" && lastMessage?.role === "user" ? <ToolProgress label="Thinking" /> : null}
          {working ? <ToolProgress label="Working on it" /> : null}

          {error && checkOrderFirst ? (
            <ToolProblem message="Something went wrong. Check your order before trying again, so a return isn't filed twice." />
          ) : error ? (
            <div className="space-y-2">
              <ToolProblem message="The shopping assistant could not reply. Check your connection and try again." />
              <Button type="button" size="sm" variant="outline" onClick={() => void shopChat.retryChat(session)}>
                Try again
              </Button>
            </div>
          ) : null}

          {/* The gateway can end a turn with no text and no tool output (for example
              when the model call fails). Say so instead of showing nothing. */}
          {endedWithoutReply ? (
            <div className="space-y-2">
              <ToolProblem message="The shopping assistant did not reply this time. Please try again." />
              {shopChat.lastTurnHadSideEffect(session) ? null : (
                <Button type="button" size="sm" variant="outline" onClick={() => void shopChat.retryChat(session)}>
                  Try again
                </Button>
              )}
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
              placeholder="Ask about products…"
              aria-label="Message the shopping assistant"
              maxLength={2000}
            />
          </PromptInputBody>
          <PromptInputFooter>
            <PromptInputTools />
            <PromptInputSubmit
              status={status}
              onStop={() => void shopChat.stopChat(session)}
              disabled={!busy && !input.trim()}
            />
          </PromptInputFooter>
        </PromptInput>
        <div className="flex items-center justify-between gap-2">
          <PreviousChats
            list={shopChat.listPreviousChats}
            onOpen={(id) => void shopChat.openArchivedChat(id).then(onSession)}
            note="Product details and stock in old chats may be out of date."
          />
          {messages.length > 0 ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => void shopChat.startNewChat().then(onSession)}
            >
              New chat
            </Button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
