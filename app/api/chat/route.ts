/**
 * Shopping chat endpoint. Starts a durable workflow run for one assistant turn
 * and streams its output back to the chat UI.
 *
 * The run id is returned in a response header so the client can reconnect to
 * the same stream after a refresh (see app/api/chat/[id]/stream/route.ts).
 */
import { createModelCallToUIChunkTransform } from "@ai-sdk/workflow";
import {
  createUIMessageStreamResponse,
  safeValidateUIMessages,
  type UIMessage,
} from "ai";
import { start } from "workflow/api";
import { shoppingTools } from "@/lib/tools";
import { shoppingChat } from "@/lib/workflows/chat-flow";

export const maxDuration = 300;

const MAX_MESSAGES = 40;
const MAX_TEXT_CHARS = 2000;

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json(
      { success: false, error: { code: "BAD_REQUEST", message: "Request body must be JSON." } },
      { status: 400 },
    );
  }

  const messages = (body as { messages?: unknown } | null)?.messages;
  if (!Array.isArray(messages) || messages.length === 0 || messages.length > MAX_MESSAGES) {
    return Response.json(
      {
        success: false,
        error: { code: "BAD_REQUEST", message: `Send 1 to ${MAX_MESSAGES} chat messages.` },
      },
      { status: 400 },
    );
  }

  // Validate shape and tool parts before anything reaches the model.
  // Client-supplied text is data: it is never trusted as instructions about the
  // system prompt, and the system prompt is set only on the server.
  const validated = await safeValidateUIMessages({ messages, tools: shoppingTools });
  if (!validated.success) {
    return Response.json(
      { success: false, error: { code: "BAD_REQUEST", message: "Chat messages were not valid." } },
      { status: 400 },
    );
  }
  const safeMessages = validated.data as UIMessage[];
  const tooLong = safeMessages.some((m) =>
    m.parts.some((p) => p.type === "text" && p.text.length > MAX_TEXT_CHARS),
  );
  if (tooLong) {
    return Response.json(
      {
        success: false,
        error: { code: "BAD_REQUEST", message: `Each message can be at most ${MAX_TEXT_CHARS} characters.` },
      },
      { status: 400 },
    );
  }

  const run = await start(shoppingChat, [safeMessages]);

  return createUIMessageStreamResponse({
    stream: run.readable.pipeThrough(createModelCallToUIChunkTransform()),
    headers: { "x-workflow-run-id": run.runId },
  });
}
