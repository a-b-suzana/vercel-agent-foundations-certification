/**
 * Background return workflow: look up the order, notify the customer,
 * pre-authorize the refund, then file the return with the store.
 *
 * Started by the shopping agent's returnOrder tool as a SEPARATE run, so the
 * chat does not wait for it. The run holds a start hook keyed on the order id,
 * so a duplicate request while this run is active cannot start a second one.
 *
 * Reliable side effects: every action is its own step. A step that finished is
 * read back from the event log and never runs again, so a failure in a later
 * step (for example filing the return) is retried WITHOUT notifying the
 * customer again or pre-authorizing a second refund.
 *
 * The store has no idempotency keys. If an attempt of the filing step reaches
 * the store but loses its response, the retry first looks for a return it
 * already filed for this order since the request began and reuses it. The
 * pre-authorization endpoint cannot be looked up, so that step relies on the
 * step boundary alone.
 */
import { FatalError } from "workflow";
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

export type ReturnFlowResult = {
  orderId: string;
  returnId: string;
  preauthorizationId: string;
  refundAmountCents: number;
  status: string;
};

/**
 * The start-hook token. The same order with the same items maps to the same
 * token, so a repeated request (a double click, the model calling the tool
 * twice) cannot start a second return. A different set of items from the same
 * order is a different return and gets its own token.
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

/** Transient errors are retried by the workflow; anything else ends the run. */
function rethrow(err: unknown, what: string): never {
  if (isTransient(err)) throw err;
  const status = err instanceof ApiRequestError ? err.status : "unknown";
  throw new FatalError(`${what} was refused by the store (status ${status}).`);
}

async function lookupOrderStep(orderId: string): Promise<{ status: string }> {
  "use step";
  try {
    const order = await getOrder(orderId);
    if (order.status !== "fulfilled") {
      throw new FatalError(
        `Order ${orderId} is ${order.status}; only fulfilled orders can be returned.`,
      );
    }
    return { status: order.status };
  } catch (err) {
    if (err instanceof FatalError) throw err;
    rethrow(err, "Order lookup");
  }
}

async function notifyCustomerStep(orderId: string): Promise<{ notified: true }> {
  "use step";
  await notifyReturnInProcess(orderId);
  return { notified: true };
}

async function preauthorizeRefundStep(
  orderId: string,
): Promise<{ id: string; amountCents: number }> {
  "use step";
  try {
    const auth = await preauthorizeRefund(orderId);
    return { id: auth.id, amountCents: auth.amount };
  } catch (err) {
    rethrow(err, "Refund pre-authorization");
  }
}

async function fileReturnStep(
  input: ReturnFlowInput,
): Promise<{ id: string; status: string }> {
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
    if (mine) return { id: mine.id, status: String(mine.status) };
  } catch {
    // The check is a safeguard; if the listing fails, fall through and file.
  }

  try {
    const created = await createReturn({
      orderId: input.orderId,
      items: input.items,
      reason: input.reason,
    });
    return { id: created.id, status: String(created.status) };
  } catch (err) {
    rethrow(err, "Filing the return");
  }
}

export async function returnFlow(
  input: ReturnFlowInput,
): Promise<ReturnFlowResult> {
  "use workflow";

  await lookupOrderStep(input.orderId);
  await notifyCustomerStep(input.orderId);
  const auth = await preauthorizeRefundStep(input.orderId);
  const filed = await fileReturnStep(input);

  return {
    orderId: input.orderId,
    returnId: filed.id,
    preauthorizationId: auth.id,
    refundAmountCents: auth.amountCents,
    status: filed.status,
  };
}
