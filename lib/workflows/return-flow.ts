/**
 * Background return workflow: look up the order, notify the customer,
 * pre-authorize the refund, then file the return with the store.
 *
 * Started by the shopping agent's returnOrder tool as a SEPARATE run, so the
 * chat does not wait for it. The run holds a start hook keyed on the order id
 * and items, so a duplicate request cannot start a second return run.
 *
 * Reliable side effects. The rule is: once the customer notice or the refund
 * pre-authorization has happened, nothing in this app does it again.
 *  - Each action is its own step. A step that finished is read back from the
 *    event log, so a retry of a later step never repeats an earlier one.
 *  - A transient store problem (network, 429, 5xx) is retried by the step, and
 *    if it still fails the workflow waits and tries the SAME step again, a few
 *    rounds, so a short outage costs time, not a failed run.
 *  - A store rejection (400, 404, 422) ends the run as a normal RESULT with
 *    state "needs_attention" and a list of what was already done. The run is
 *    then "completed", so its token stays held and the tool can refuse a repeat
 *    request and say exactly what already happened.
 *
 * The one risk left: if the pre-authorization request reaches the store but its
 * response is lost, a retry repeats it. The store has no idempotency key and no
 * way to look up earlier pre-authorizations.
 */
import { sleep } from "workflow";
import {
  ApiRequestError,
  createReturn,
  getBackOfficeReturns,
  getOrder,
  notifyReturnInProcess,
  preauthorizeRefund,
} from "@/lib/api";

export type ReturnItem = { productId: string; quantity: number };

export type ReturnFlowInput = {
  orderId: string;
  items: ReturnItem[];
  reason: string;
  /** ISO time the shopper asked for the return; used to spot a return this run already filed. */
  requestedAt: string;
};

export type ReturnAction = "notified" | "preauthorized" | "filed";
export type ReturnStepName = "lookup" | "notify" | "preauthorize" | "file";

export type ReturnFlowResult =
  | {
      state: "filed";
      orderId: string;
      returnId: string;
      preauthorizationId: string;
      refundAmountCents: number;
      status: string;
    }
  | {
      state: "needs_attention";
      orderId: string;
      /** What already happened. Never repeated by this app. */
      completed: ReturnAction[];
      failedStep: ReturnStepName;
      /** Why, in words safe to show the shopper. */
      reason: string;
      preauthorizationId?: string;
      refundAmountCents?: number;
    };

/** How many times the workflow waits and retries a step that kept failing for a transient reason. */
const TRANSIENT_ROUNDS = 4;
const TRANSIENT_WAIT = "20s";

/**
 * The start-hook token. The same order with the same items maps to the same
 * token, so a repeated request (a double click, the model calling the tool
 * twice, asking again later) cannot start a second return. A different set of
 * items from the same order is a different return and gets its own token.
 */
export function returnHookToken(orderId: string, items: ReturnItem[]): string {
  const signature = [...items]
    .sort((a, b) => a.productId.localeCompare(b.productId))
    .map((i) => `${i.productId}x${i.quantity}`)
    .join(",");
  return `return:${orderId}:${signature}`;
}

function isTransient(err: unknown): boolean {
  return (
    err instanceof ApiRequestError &&
    (err.status === 0 || err.status === 429 || err.status >= 500)
  );
}

/** A step outcome that is either a value or a store rejection to report (never thrown). */
type StepOutcome<T> = { ok: true; value: T } | { ok: false; reason: string };

/** Transient errors are thrown (the step retries them); a store rejection becomes a reported outcome. */
function rejected(err: unknown, what: string): { ok: false; reason: string } {
  if (isTransient(err)) throw err;
  const status = err instanceof ApiRequestError ? err.status : "unknown";
  return { ok: false, reason: `${what} was refused by the store (status ${status}).` };
}

async function lookupOrderStep(orderId: string): Promise<StepOutcome<true>> {
  "use step";
  try {
    const order = await getOrder(orderId);
    if (order.status !== "fulfilled") {
      return { ok: false, reason: `Order ${orderId} is ${order.status}; only fulfilled orders can be returned.` };
    }
    return { ok: true, value: true };
  } catch (err) {
    return rejected(err, "The order lookup");
  }
}

async function notifyCustomerStep(orderId: string): Promise<StepOutcome<true>> {
  "use step";
  await notifyReturnInProcess(orderId);
  return { ok: true, value: true };
}

async function preauthorizeRefundStep(
  orderId: string,
): Promise<StepOutcome<{ id: string; amountCents: number }>> {
  "use step";
  try {
    const auth = await preauthorizeRefund(orderId);
    return { ok: true, value: { id: auth.id, amountCents: auth.amount } };
  } catch (err) {
    return rejected(err, "The refund pre-authorization");
  }
}

async function fileReturnStep(
  input: ReturnFlowInput,
): Promise<StepOutcome<{ id: string; status: string }>> {
  "use step";
  // If an earlier attempt of THIS step reached the store but lost its
  // response, the return already exists: reuse it instead of filing again.
  try {
    const { data } = await getBackOfficeReturns({
      from: input.requestedAt,
      limit: 500,
    });
    // Five seconds of allowance for clock differences between us and the store.
    const since = Date.parse(input.requestedAt) - 5000;
    const mine = data.find(
      (r) =>
        r.orderId === input.orderId &&
        Date.parse(r.createdAt) >= since &&
        r.reason === input.reason,
    );
    if (mine) return { ok: true, value: { id: mine.id, status: String(mine.status) } };
  } catch {
    // The check is a safeguard; if the listing fails, fall through and file.
  }

  try {
    const created = await createReturn({
      orderId: input.orderId,
      items: input.items,
      reason: input.reason,
    });
    return { ok: true, value: { id: created.id, status: String(created.status) } };
  } catch (err) {
    return rejected(err, "Filing the return");
  }
}
// A longer retry budget for the step that finishes the return.
fileReturnStep.maxRetries = 5;

/**
 * Run one step. If it keeps failing for a transient reason even after the
 * step's own retries, wait and run the SAME step again, a few rounds. Steps
 * that already completed are never re-run: only the failing one is repeated.
 */
async function withRounds<T>(run: () => Promise<StepOutcome<T>>, what: string): Promise<StepOutcome<T>> {
  let lastError: unknown;
  for (let round = 1; round <= TRANSIENT_ROUNDS; round++) {
    try {
      return await run();
    } catch (err) {
      // A step that used up its own retries reaches the workflow as a FatalError
      // ("exceeded max retries"). Our steps return store rejections as results and
      // never throw FatalError themselves, so anything thrown here is a transient
      // problem: wait, then run the same step again.
      lastError = err;
      if (round < TRANSIENT_ROUNDS) await sleep(TRANSIENT_WAIT);
    }
  }
  const detail = lastError instanceof Error ? lastError.message : "unknown error";
  return { ok: false, reason: `${what} could not reach the store after several tries (${detail}).` };
}

export async function returnFlow(input: ReturnFlowInput): Promise<ReturnFlowResult> {
  "use workflow";

  const completed: ReturnAction[] = [];
  const stop = (
    failedStep: ReturnStepName,
    reason: string,
    extra?: { preauthorizationId: string; refundAmountCents: number },
  ): ReturnFlowResult => ({
    state: "needs_attention",
    orderId: input.orderId,
    completed: [...completed],
    failedStep,
    reason,
    ...extra,
  });

  const order = await withRounds(() => lookupOrderStep(input.orderId), "The order lookup");
  if (!order.ok) return stop("lookup", order.reason);

  const notice = await withRounds(() => notifyCustomerStep(input.orderId), "Telling the customer");
  if (!notice.ok) return stop("notify", notice.reason);
  completed.push("notified");

  const auth = await withRounds(() => preauthorizeRefundStep(input.orderId), "The refund pre-authorization");
  if (!auth.ok) return stop("preauthorize", auth.reason);
  completed.push("preauthorized");
  const money = { preauthorizationId: auth.value.id, refundAmountCents: auth.value.amountCents };

  const filed = await withRounds(() => fileReturnStep(input), "Filing the return");
  if (!filed.ok) return stop("file", filed.reason, money);
  completed.push("filed");

  return {
    state: "filed",
    orderId: input.orderId,
    returnId: filed.value.id,
    preauthorizationId: money.preauthorizationId,
    refundAmountCents: money.refundAmountCents,
    status: filed.value.status,
  };
}
