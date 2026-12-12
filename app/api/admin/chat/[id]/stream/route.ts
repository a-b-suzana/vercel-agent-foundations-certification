/**
 * Reconnects to an admin chat run's stream. Admin-only (proxy and route guard).
 * Same replay rule as the shopping chat: replay the raw stream from 0 and let
 * the transform skip the UI chunks the client already has.
 */
import { createModelCallToUIChunkTransform } from "@ai-sdk/workflow";
import { createUIMessageStreamResponse } from "ai";
import { getRun } from "workflow/api";
import { requireAdmin } from "@/lib/admin-guard";

const RUN_ID = /^[A-Za-z0-9_-]{6,128}$/;

function bad(message: string, status = 400) {
  return Response.json(
    { success: false, error: { code: status === 404 ? "NOT_FOUND" : "BAD_REQUEST", message } },
    { status },
  );
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const denied = await requireAdmin();
  if (denied) return denied;

  const { id } = await params;
  if (!RUN_ID.test(id)) return bad("Chat stream not found.", 404);

  const raw = new URL(request.url).searchParams.get("startIndex") ?? "0";
  const startIndex = Number(raw);
  if (!Number.isSafeInteger(startIndex) || startIndex < 0) {
    return bad("startIndex must be a non-negative whole number.");
  }

  // Only admin chat runs may be replayed here.
  const run = getRun(id);
  const known = await run.exists.catch(() => false);
  const name = known ? await run.workflowName.catch(() => "") : "";
  if (!name.includes("adminChat")) return bad("Chat stream not found.", 404);

  const stream = run
    .getReadable({ startIndex: 0 })
    .pipeThrough(createModelCallToUIChunkTransform({ uiStartIndex: startIndex }));

  return createUIMessageStreamResponse({
    stream,
    headers: { "x-workflow-run-id": id },
  });
}
