/**
 * Status of a background return run, for the chat's return card.
 *
 * Only return runs are readable here: a run id from another workflow (such as
 * a chat run, whose result holds a whole conversation) is answered as not found.
 */
import { getRun } from "workflow/api";
import { WorkflowRunNotFoundError } from "workflow/errors";
import type { ReturnFlowResult } from "@/lib/workflows/return-flow";

// Run ids look like wrun_ plus 26 characters of Crockford base32 (no I, L, O, U).
// Anything else cannot be a run, so answer "not found" without asking the store.
const RUN_ID = /^wrun_[0-9A-HJKMNP-TV-Z]{26}$/;

function problem(status: number, code: string, message: string) {
  return Response.json({ success: false, error: { code, message } }, { status });
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  if (!RUN_ID.test(id)) return problem(404, "NOT_FOUND", "Return not found.");

  try {
    const run = getRun<ReturnFlowResult>(id);
    if (!(await run.exists)) return problem(404, "NOT_FOUND", "Return not found.");
    const name = await run.workflowName;
    if (!name.includes("returnFlow")) return problem(404, "NOT_FOUND", "Return not found.");

    const status = await run.status;
    if (status === "completed") {
      const result = await run.returnValue;
      if (result.state === "needs_attention") {
        // The run ended on purpose, with a record of what already happened.
        return Response.json({
          success: true,
          data: {
            state: "needs_attention",
            orderId: result.orderId,
            completed: result.completed,
            failedStep: result.failedStep,
            reason: result.reason,
            refundAmountCents: result.refundAmountCents ?? null,
          },
        });
      }
      return Response.json({
        success: true,
        data: {
          state: "completed",
          orderId: result.orderId,
          returnId: result.returnId,
          refundAmountCents: result.refundAmountCents,
          storeStatus: result.status,
        },
      });
    }
    if (status === "failed" || status === "cancelled") {
      return Response.json({ success: true, data: { state: "failed" } });
    }
    return Response.json({ success: true, data: { state: "running" } });
  } catch (err) {
    // A run id that does not exist is a normal "not found", not an outage.
    if (WorkflowRunNotFoundError.is(err)) return problem(404, "NOT_FOUND", "Return not found.");
    console.error("[returns] status read failed:", err instanceof Error ? `${err.name}: ${err.message}` : "unknown error");
    return problem(502, "UNAVAILABLE", "The return status could not be read right now.");
  }
}
