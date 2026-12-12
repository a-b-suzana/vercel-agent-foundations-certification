/**
 * Durable admin chat workflow. One run per assistant turn, same pattern as the
 * shopping chat: a WorkflowAgent streams to the run's writable stream, tools
 * are steps (retried on transient errors), and the route reconnects by run id.
 *
 * The saved memory is read here, at the start of the turn, and passed to the
 * agent as tagged background (see lib/admin-agent.ts).
 */
import { WorkflowAgent, type ModelCallStreamPart } from "@ai-sdk/workflow";
import { convertToModelMessages, isStepCount, type UIMessage } from "ai";
import { getWritable } from "workflow";
import { ADMIN_MODEL, adminInstructions } from "@/lib/admin-agent";
import { adminAgentTools } from "@/lib/admin-agent-tools";
import { readMemory } from "@/lib/admin-sandbox";

async function loadMemoryStep(): Promise<string> {
  "use step";
  return readMemory();
}

export async function adminChat(messages: UIMessage[]) {
  "use workflow";

  const memory = await loadMemoryStep();
  const today = new Date().toISOString().slice(0, 10);

  const agent = new WorkflowAgent({
    model: ADMIN_MODEL,
    instructions: adminInstructions(memory, today),
    tools: adminAgentTools,
  });

  const result = await agent.stream({
    // Leave out tool calls that never got a result (a stopped or dropped turn).
    messages: await convertToModelMessages(messages, { ignoreIncompleteToolCalls: true }),
    writable: getWritable<ModelCallStreamPart>(),
    // Admin questions can need several tool calls (fetch, fetch, compute, answer).
    stopWhen: isStepCount(12),
  });

  return { messages: result.messages };
}
