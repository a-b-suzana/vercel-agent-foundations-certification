/**
 * Durable shopping chat workflow.
 *
 * One workflow run = one assistant turn. The client sends the full message
 * history with every request (single-turn model), the run streams model-call
 * parts to its durable stream, and the route converts them to UI chunks.
 * Because the stream belongs to the run, a refresh can reconnect to it
 * (see app/api/chat/[id]/stream/route.ts) without starting the work again.
 *
 * Model calls and tools are durable: each tool is a "use step" function
 * (retried on transient errors) and model calls are retried by the runtime.
 */
import { WorkflowAgent, type ModelCallStreamPart } from "@ai-sdk/workflow";
import { convertToModelMessages, isStepCount, type UIMessage } from "ai";
import { getWritable } from "workflow";
import { SHOPPING_INSTRUCTIONS, SHOPPING_MODEL } from "@/lib/agent";
import { shoppingTools } from "@/lib/tools";

export async function shoppingChat(messages: UIMessage[]) {
  "use workflow";

  // A tool call that never got a result (for example after a stopped answer)
  // must not break the next turn, so incomplete calls are left out.
  const modelMessages = await convertToModelMessages(messages, { ignoreIncompleteToolCalls: true });

  const agent = new WorkflowAgent({
    model: SHOPPING_MODEL,
    instructions: SHOPPING_INSTRUCTIONS,
    tools: shoppingTools,
  });

  const result = await agent.stream({
    messages: modelMessages,
    writable: getWritable<ModelCallStreamPart>(),
    // A shopper question needs a handful of tool calls at most. The cap keeps
    // a confused model from looping, and the run ends instead of billing forever.
    stopWhen: isStepCount(8),
  });

  return { messages: result.messages };
}
