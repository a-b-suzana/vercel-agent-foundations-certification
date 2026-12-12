/**
 * Reconnects to the stream of an existing shopping chat run, so a refresh or a
 * dropped connection resumes the same response without starting the work again.
 *
 * The durable stream stores raw model-call parts, while the client counts UI
 * chunks. So we always replay the raw stream from index 0 and let the
 * transform skip the chunks the client already has (`uiStartIndex`). That is
 * what prevents duplicate output.
 */
import { createModelCallToUIChunkTransform } from "@ai-sdk/workflow";
import { createUIMessageStreamResponse } from "ai";
import { getRun } from "workflow/api";

// Run ids come from the server. Accept only the expected shape.
const RUN_ID = /^[A-Za-z0-9_-]{6,128}$/;

function badRequest(message: string, status = 400) {
  return Response.json(
    { success: false, error: { code: status === 404 ? "NOT_FOUND" : "BAD_REQUEST", message } },
    { status },
  );
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  if (!RUN_ID.test(id)) return badRequest("Chat stream not found.", 404);

  const raw = new URL(request.url).searchParams.get("startIndex") ?? "0";
  const startIndex = Number(raw);
  if (!Number.isSafeInteger(startIndex) || startIndex < 0) {
    return badRequest("startIndex must be a non-negative whole number.");
  }

  // Only shopping chat runs may be replayed here. A run id from another
  // workflow (for example an admin chat) is answered as not found.
  const run = getRun(id);
  const known = await run.exists.catch(() => false);
  const name = known ? await run.workflowName.catch(() => "") : "";
  if (!name.includes("shoppingChat")) return badRequest("Chat stream not found.", 404);

  const stream = run
    .getReadable({ startIndex: 0 })
    .pipeThrough(createModelCallToUIChunkTransform({ uiStartIndex: startIndex }));

  return createUIMessageStreamResponse({
    stream,
    headers: { "x-workflow-run-id": id },
  });
}
