/**
 * Admin chat endpoint. Requires a valid admin session (checked here and in
 * proxy.ts). Starts a durable admin workflow run for one turn and streams it.
 */
import { createModelCallToUIChunkTransform } from "@ai-sdk/workflow";
import {
  createUIMessageStreamResponse,
  safeValidateUIMessages,
  type UIMessage,
} from "ai";
import { start } from "workflow/api";
import { requireAdmin } from "@/lib/admin-guard";
import { adminAgentTools } from "@/lib/admin-agent-tools";
import { adminChat } from "@/lib/workflows/admin-chat-flow";

export const maxDuration = 300;

const MAX_MESSAGES = 40;
const MAX_TEXT_CHARS = 2000;

function bad(message: string, status = 400) {
  return Response.json(
    { success: false, error: { code: status === 401 ? "UNAUTHORIZED" : "BAD_REQUEST", message } },
    { status },
  );
}

export async function POST(request: Request) {
  const denied = await requireAdmin();
  if (denied) return denied;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return bad("Request body must be JSON.");
  }

  const messages = (body as { messages?: unknown } | null)?.messages;
  if (!Array.isArray(messages) || messages.length === 0 || messages.length > MAX_MESSAGES) {
    return bad(`Send 1 to ${MAX_MESSAGES} chat messages.`);
  }

  const validated = await safeValidateUIMessages({ messages, tools: adminAgentTools });
  if (!validated.success) return bad("Chat messages were not valid.");

  const safeMessages = validated.data as UIMessage[];
  const tooLong = safeMessages.some((m) =>
    m.parts.some((p) => p.type === "text" && p.text.length > MAX_TEXT_CHARS),
  );
  if (tooLong) return bad(`Each message can be at most ${MAX_TEXT_CHARS} characters.`);

  const run = await start(adminChat, [safeMessages]);

  return createUIMessageStreamResponse({
    stream: run.readable.pipeThrough(createModelCallToUIChunkTransform()),
    headers: { "x-workflow-run-id": run.runId },
  });
}
