/**
 * Tools for the ADMIN agent only. Read-only: every tool here reads store data.
 * Nothing in this file writes to the store, changes inventory, resolves a
 * ticket or issues a refund. The shopping agent never imports this module.
 *
 * Shape rules (same as the shopping tools):
 *  - the store call runs in a "use step" function, so transient failures are
 *    retried by the workflow;
 *  - a missing record, bad input or an empty result is a normal {ok:false} or
 *    empty result, never invented data;
 *  - money stays in integer cents in the data; formatting happens for display.
 */
import { tool } from "ai";
import { FatalError } from "workflow";
import { z } from "zod";
import {
  ApiRequestError,
  getBackOfficeReturns,
  getBackOfficeSales,
  getBackOfficeStock,
  getBackOfficeSupportTickets,
  getCategories,
  getProducts,
} from "@/lib/api";
import { formatPrice } from "@/lib/format";
import type {
  BackOfficeReturnDecision,
  BackOfficeReturnStatus,
  Return,
  SupportTicket,
  SupportTicketCategory,
  SupportTicketPriority,
  SupportTicketStatus,
} from "@/lib/types";

export type AdminToolFailure = {
  ok: false;
  kind: "invalid_input" | "unavailable";
  error: string;
  suggestion: string;
};

const DO_NOT_GUESS = "Do not guess or invent figures.";

/** The store allows at most 500 rows per call. Calculations need complete data, so use it by default. */
const MAX_ROWS = 500;

/** A result that exactly fills the limit may have been cut off: say so, so no count or rate is trusted. */
function limitNote(count: number, limit: number): string | undefined {
  return count >= limit
    ? `This returned the maximum of ${limit} rows, so there may be more. Narrow the date window or filters before relying on a total.`
    : undefined;
}

function failure(
  kind: AdminToolFailure["kind"],
  error: string,
  suggestion: string,
): AdminToolFailure {
  return { ok: false, kind, error, suggestion: `${suggestion} ${DO_NOT_GUESS}` };
}

function isTransient(err: unknown): boolean {
  return (
    err instanceof ApiRequestError &&
    (err.status === 0 || err.status === 429 || err.status >= 500)
  );
}

/** Store 400/422 on a filter means the request was invalid; 404 on a read means nothing matched. */
function badRequest(err: unknown): boolean {
  return err instanceof ApiRequestError && (err.status === 400 || err.status === 422);
}

/** Shared guard: transient errors go to the workflow for retry; a bad filter is reported. */
function rethrowOrReport(err: unknown, what: string): AdminToolFailure {
  if (isTransient(err)) throw err;
  if (badRequest(err)) {
    return failure(
      "invalid_input",
      `The store rejected the ${what} filters.`,
      "Check the dates (YYYY-MM-DD) and the allowed values, then try again.",
    );
  }
  throw new FatalError(`${what} lookup failed.`);
}

/** Customer email addresses are personal data: the admin sees a masked form. */
function maskEmail(email: string): string {
  const [user, domain] = email.split("@");
  if (!domain) return "(hidden)";
  return `${user.slice(0, 1)}***@${domain}`;
}

// ---------------------------------------------------------------------------
// getSupportTickets
// ---------------------------------------------------------------------------

export type SupportTicketRow = {
  id: string;
  subject: string;
  status: SupportTicketStatus;
  priority: SupportTicketPriority;
  category: SupportTicketCategory;
  assignee: string | null;
  customer: string;
  relatedOrderId: string | null;
  relatedReturnId: string | null;
  createdAt: string;
  lastMessageAt: string;
};

export type SupportTicketsResult =
  | {
      ok: true;
      count: number;
      from: string;
      to: string;
      tickets: SupportTicketRow[];
      limit: number;
      mayHaveMore: boolean;
      note?: string;
    }
  | AdminToolFailure;

async function getSupportTicketsStep(input: {
  from: string | null;
  to: string | null;
  status: SupportTicketStatus | null;
  priority: SupportTicketPriority | null;
  category: SupportTicketCategory | null;
  assignee: string | null;
  limit: number | null;
}): Promise<SupportTicketsResult> {
  "use step";
  const limit = input.limit ?? MAX_ROWS;
  try {
    const { data, meta } = await getBackOfficeSupportTickets({
      from: input.from ?? undefined,
      to: input.to ?? undefined,
      status: input.status ?? undefined,
      priority: input.priority ?? undefined,
      category: input.category ?? undefined,
      assignee: input.assignee ?? undefined,
      limit,
    });
    const tickets: SupportTicketRow[] = data.map((t: SupportTicket) => ({
      id: t.id,
      subject: t.subject,
      status: t.status,
      priority: t.priority,
      category: t.category,
      assignee: t.assignee ?? null,
      customer: maskEmail(t.customerEmail),
      relatedOrderId: t.relatedOrderId ?? null,
      relatedReturnId: t.relatedReturnId ?? null,
      createdAt: t.createdAt,
      lastMessageAt: t.lastMessageAt,
    }));
    return {
      ok: true,
      count: tickets.length,
      from: meta.from,
      to: meta.to,
      tickets,
      limit,
      mayHaveMore: tickets.length >= limit,
      ...(tickets.length === 0
        ? { note: "No tickets matched these filters in this window. Say so; do not assume none exist." }
        : limitNote(tickets.length, limit)
          ? { note: limitNote(tickets.length, limit) }
          : {}),
    };
  } catch (err) {
    return rethrowOrReport(err, "support ticket");
  }
}

// ---------------------------------------------------------------------------
// getReturnsHistory
// ---------------------------------------------------------------------------

export type ReturnRow = {
  id: string;
  orderId: string;
  status: BackOfficeReturnStatus;
  decision: BackOfficeReturnDecision | null;
  items: { productId: string; quantity: number }[];
  reason: string;
  refundAmount: number | null;
  formattedRefund: string | null;
  /** Summary of the order the return belongs to, when the store includes it. */
  order: { id: string; status: string; total: number; formattedTotal: string } | null;
  createdAt: string;
  processedAt: string | null;
};

export type ReturnsResult =
  | { ok: true; count: number; from: string; to: string; returns: ReturnRow[]; limit: number; mayHaveMore: boolean; note?: string }
  | AdminToolFailure;

async function getReturnsHistoryStep(input: {
  from: string | null;
  to: string | null;
  status: BackOfficeReturnStatus | null;
  decision: BackOfficeReturnDecision | null;
  limit: number | null;
}): Promise<ReturnsResult> {
  "use step";
  const limit = input.limit ?? MAX_ROWS;
  try {
    const { data, meta } = await getBackOfficeReturns({
      from: input.from ?? undefined,
      to: input.to ?? undefined,
      status: input.status ?? undefined,
      decision: input.decision ?? undefined,
      limit,
    });
    // The starter's `Return` type lists older status values; the live back-office
    // API (and the OpenAPI spec) use pending | processing | completed and the
    // decisions approved | rejected | needs_info. Read them as those types.
    const returns: ReturnRow[] = data.map((r: Return) => ({
      id: r.id,
      orderId: r.orderId,
      status: r.status as unknown as BackOfficeReturnStatus,
      decision: (r.decision ?? null) as BackOfficeReturnDecision | null,
      items: r.items.map((i) => ({ productId: i.productId, quantity: i.quantity })),
      reason: r.reason,
      refundAmount: r.refundAmount ?? null,
      formattedRefund:
        r.refundAmount == null ? null : formatPrice(r.refundAmount, "USD"),
      order: r.order
        ? {
            id: r.order.id,
            status: r.order.status,
            total: r.order.total,
            formattedTotal: formatPrice(r.order.total, "USD"),
          }
        : null,
      createdAt: r.createdAt,
      processedAt: r.processedAt ?? null,
    }));
    return {
      ok: true,
      count: returns.length,
      from: meta.from,
      to: meta.to,
      returns,
      limit,
      mayHaveMore: returns.length >= limit,
      ...(returns.length === 0
        ? { note: "No returns matched in this window." }
        : limitNote(returns.length, limit)
          ? { note: limitNote(returns.length, limit) }
          : {}),
    };
  } catch (err) {
    return rethrowOrReport(err, "returns");
  }
}

// ---------------------------------------------------------------------------
// getInventoryStock
// ---------------------------------------------------------------------------

export type StockRow = {
  productId: string;
  name: string;
  stock: number;
  inStock: boolean;
  lowStock: boolean;
};

export type InventoryResult =
  | {
      ok: true;
      page: number;
      limit: number;
      total: number;
      totalPages: number;
      hasNextPage: boolean;
      items: StockRow[];
      note?: string;
    }
  | AdminToolFailure;

async function getInventoryStockStep(input: {
  productIds: string[] | null;
  lowStock: boolean | null;
  inStock: boolean | null;
  page: number | null;
  limit: number | null;
}): Promise<InventoryResult> {
  "use step";
  try {
    const { data, meta } = await getBackOfficeStock({
      productIds: input.productIds ?? undefined,
      lowStock: input.lowStock ?? undefined,
      inStock: input.inStock ?? undefined,
      page: input.page ?? 1,
      limit: input.limit ?? 50,
    });
    const p = meta.pagination;
    const items: StockRow[] = data.map((s) => ({
      productId: s.productId,
      name: s.product?.name ?? s.productId,
      stock: s.stock,
      inStock: s.inStock,
      lowStock: s.lowStock,
    }));
    return {
      ok: true,
      page: p.page,
      limit: p.limit,
      total: p.total,
      totalPages: p.totalPages,
      hasNextPage: p.hasNextPage,
      items,
      ...(items.length === 0 ? { note: "No stock rows matched these filters." } : {}),
    };
  } catch (err) {
    return rethrowOrReport(err, "inventory");
  }
}

// ---------------------------------------------------------------------------
// getSalesAnalytics
// ---------------------------------------------------------------------------

export type SalesRow = {
  productId: string;
  name: string;
  unitsSold: number;
  ordersCount: number;
  revenueCents: number;
  formattedRevenue: string;
};

export type SalesResult =
  | {
      ok: true;
      from: string;
      to: string;
      days: number;
      currency: string;
      totals: { unitsSold: number; ordersCount: number; revenueCents: number; formattedRevenue: string };
      rows: SalesRow[];
      note?: string;
    }
  | AdminToolFailure;

async function getSalesAnalyticsStep(input: {
  from: string | null;
  to: string | null;
  productId: string | null;
}): Promise<SalesResult> {
  "use step";
  try {
    const { data, meta } = await getBackOfficeSales({
      from: input.from ?? undefined,
      to: input.to ?? undefined,
      productId: input.productId ?? undefined,
    });
    const rows: SalesRow[] = data.map((r) => ({
      productId: r.productId,
      name: r.product?.name ?? r.productId,
      unitsSold: r.unitsSold,
      ordersCount: r.ordersCount,
      revenueCents: r.revenue,
      formattedRevenue: formatPrice(r.revenue, r.currency),
    }));
    const t = meta.totals;
    return {
      ok: true,
      from: meta.from,
      to: meta.to,
      days: meta.days,
      currency: meta.currency,
      totals: {
        unitsSold: t.unitsSold,
        ordersCount: t.ordersCount,
        revenueCents: t.revenue,
        formattedRevenue: formatPrice(t.revenue, meta.currency),
      },
      rows,
      ...(rows.length === 0 ? { note: "No sales in this window." } : {}),
    };
  } catch (err) {
    if (err instanceof ApiRequestError && err.status === 404) {
      return failure("invalid_input", "No such product in the store.", "Use the catalog tools to find the right product id.");
    }
    return rethrowOrReport(err, "sales");
  }
}

// ---------------------------------------------------------------------------
// Catalog context
// ---------------------------------------------------------------------------

export type CatalogResult =
  | { ok: true; count: number; products: { id: string; name: string; category: string; formattedPrice: string }[]; note?: string }
  | AdminToolFailure;

async function searchCatalogStep(input: { query: string | null; category: string | null }): Promise<CatalogResult> {
  "use step";
  try {
    const products = await getProducts({
      search: input.query ?? undefined,
      category: input.category ?? undefined,
      limit: 20,
    });
    return {
      ok: true,
      count: products.length,
      products: products.map((p) => ({
        id: p.id,
        name: p.name,
        category: p.category,
        formattedPrice: formatPrice(p.price, p.currency),
      })),
      ...(products.length === 0 ? { note: "No catalog products matched." } : {}),
    };
  } catch (err) {
    return rethrowOrReport(err, "catalog");
  }
}

async function listCategoriesStep(): Promise<
  | { ok: true; categories: { slug: string; name: string; productCount: number }[] }
  | AdminToolFailure
> {
  "use step";
  try {
    const categories = await getCategories();
    return {
      ok: true,
      categories: categories.map((c) => ({ slug: c.slug, name: c.name, productCount: c.productCount })),
    };
  } catch (err) {
    return rethrowOrReport(err, "category");
  }
}

// ---------------------------------------------------------------------------
// Guarded wrapper and tool definitions
// ---------------------------------------------------------------------------

async function guarded<T extends { ok: boolean }>(run: () => Promise<T>): Promise<T | AdminToolFailure> {
  try {
    return await run();
  } catch {
    return failure("unavailable", "The store back office could not be reached right now.", "Tell the employee there was a problem and offer to retry shortly.");
  }
}

const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}([T ][\d:.+Z-]+)?$/, "Use YYYY-MM-DD")
  .nullable();

export const adminTools = {
  getSupportTickets: tool({
    description:
      "List support tickets from the back office, filtered by date window, status, priority, category, assignee and count. " +
      "Use for any question about tickets, open issues or support workload. Read-only: this cannot change a ticket.",
    inputSchema: z.object({
      from: isoDate.describe("Start date YYYY-MM-DD, or null for the default 30 days."),
      to: isoDate.describe("End date YYYY-MM-DD, or null for today."),
      status: z.enum(["open", "pending", "resolved", "closed"]).nullable(),
      priority: z.enum(["low", "normal", "high", "urgent"]).nullable(),
      category: z
        .enum(["shipping", "returns", "product_quality", "sizing", "billing", "payment", "account", "other"])
        .nullable(),
      assignee: z.string().min(1).max(60).nullable().describe("Staff username, or null for any."),
      limit: z.number().int().min(1).max(500).nullable().describe("1 to 500. null uses 500 so counts are complete."),
    }),
    execute: async (input) => guarded(() => getSupportTicketsStep(input)),
  }),

  getReturnsHistory: tool({
    description:
      "List historical returns with their status, decision, items, reason, refund amount and the order they belong to (order id, status, total), filtered by date window, status, decision and count. " +
      "Use for return-rate, refund and returns-history questions. Read-only: this cannot approve or refund anything.",
    inputSchema: z.object({
      from: isoDate,
      to: isoDate,
      status: z.enum(["pending", "processing", "completed"]).nullable(),
      decision: z.enum(["approved", "rejected", "needs_info"]).nullable(),
      limit: z.number().int().min(1).max(500).nullable().describe("1 to 500. null uses 500 so counts and rates are complete."),
    }),
    execute: async (input) => guarded(() => getReturnsHistoryStep(input)),
  }),

  getInventoryStock: tool({
    description:
      "Get stock levels for products, with filters for product ids, low stock (1 to 5 units) and availability. " +
      "Paginated: use page and check hasNextPage before claiming a complete list. Read-only: this cannot change stock.",
    inputSchema: z.object({
      productIds: z.array(z.string().min(1).max(80)).max(50).nullable(),
      lowStock: z.boolean().nullable(),
      inStock: z.boolean().nullable(),
      page: z.number().int().min(1).max(1000).nullable(),
      limit: z.number().int().min(1).max(200).nullable().describe("1 to 200, default 50."),
    }),
    execute: async (input) => guarded(() => getInventoryStockStep(input)),
  }),

  getSalesAnalytics: tool({
    description:
      "Get sales totals (units, orders, revenue) for a date window, with a row per product. Optionally one product. " +
      "Use for revenue and best-seller questions. Money is returned in cents and formatted for display. Read-only.",
    inputSchema: z.object({
      from: isoDate,
      to: isoDate,
      productId: z.string().min(1).max(80).nullable(),
    }),
    execute: async (input) => guarded(() => getSalesAnalyticsStep(input)),
  }),

  searchCatalog: tool({
    description:
      "Search the product catalog by text and category to identify products before combining with back-office data. " +
      "Use it to find product ids and names. Search is literal: try the singular word if a plural finds nothing.",
    inputSchema: z.object({
      query: z.string().max(100).nullable(),
      category: z.string().max(50).nullable().describe("A slug from listCategories."),
    }),
    execute: async (input) => guarded(() => searchCatalogStep(input)),
  }),

  listCategories: tool({
    description: "List the store's current categories with their product counts. Use before filtering by category.",
    inputSchema: z.object({}),
    execute: async () => guarded(() => listCategoriesStep()),
  }),
};
