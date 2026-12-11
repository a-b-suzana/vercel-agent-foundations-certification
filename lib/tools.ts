/**
 * Tools for the SHOPPING agent only. The admin agent has its own tools
 * (later step); nothing admin-only is imported or exported here.
 *
 * Pattern for every tool:
 *  - the work runs in a `"use step"` function, so the workflow retries
 *    transient failures (network, 429, 5xx) automatically;
 *  - a missing record or bad input is a normal `{ ok: false }` result, never
 *    an exception and never made-up data;
 *  - the tool's `execute` wraps the step so that a step that still fails
 *    after its retries becomes an honest `{ ok: false, kind: "unavailable" }`.
 */
import { tool } from "ai";
import { FatalError } from "workflow";
import { z } from "zod";
import {
  ApiRequestError,
  getCategories,
  getProductById,
  getProductStock,
  getProducts,
} from "@/lib/api";
import { formatPrice } from "@/lib/format";
import type {
  AvailabilityInfo,
  CategoriesResult,
  ProductDetailResult,
  ProductSummary,
  SearchProductsResult,
  ToolFailure,
} from "@/lib/shopping-types";
import type { Product } from "@/lib/types";

const DEFAULT_LIMIT = 8;
const DO_NOT_GUESS = "Do not guess or invent products, prices or stock.";

function failure(
  kind: ToolFailure["kind"],
  error: string,
  suggestion: string,
): ToolFailure {
  return { ok: false, kind, error, suggestion: `${suggestion} ${DO_NOT_GUESS}` };
}

/** Transient problems must throw so the workflow retries the step. */
function isTransient(err: unknown): boolean {
  return (
    err instanceof ApiRequestError &&
    (err.status === 0 || err.status === 429 || err.status >= 500)
  );
}

/**
 * Candidate singular forms of a plural search word, most likely first.
 * "hoodies" -> ["hoodie", "hoody"], "boxes" -> ["boxe", "box"], "mugs" -> ["mug"].
 * The caller tries each until the store returns something. Short words and
 * words that do not look plural give no candidates.
 */
export function singularCandidates(word: string): string[] {
  const w = word.trim();
  if (w.length <= 3 || !/s$/i.test(w) || /ss$/i.test(w)) return [];
  const out = [w.slice(0, -1)];
  if (/(ses|xes|zes|ches|shes)$/i.test(w)) out.push(w.slice(0, -2));
  if (/ies$/i.test(w)) out.push(`${w.slice(0, -3)}y`);
  return [...new Set(out)];
}

function summarize(product: Product): ProductSummary {
  return {
    id: product.id,
    name: product.name,
    slug: product.slug,
    price: product.price,
    formattedPrice: formatPrice(product.price, product.currency),
    currency: product.currency,
    category: product.category,
    imageUrl: product.images[0] ?? null,
    url: `/products/${product.id}`,
  };
}

// ---------------------------------------------------------------------------
// searchProducts
// ---------------------------------------------------------------------------

async function searchProductsStep(input: {
  query: string | null;
  category: string | null;
  page: number | null;
  limit: number | null;
}): Promise<SearchProductsResult> {
  "use step";
  const limit = input.limit ?? DEFAULT_LIMIT;
  const page = input.page ?? 1;
  const query = input.query?.trim() || undefined;
  const category = input.category?.trim().toLowerCase() || undefined;
  try {
    let products = await getProducts({ search: query, category, page, limit });
    let note: string | undefined;

    // The store's text search is literal, so "hoodies" finds nothing while
    // "hoodie" does. Before reporting an empty result, try singular forms, so
    // a plural never turns into a false "we don't sell that".
    if (products.length === 0 && query) {
      for (const singular of singularCandidates(query)) {
        products = await getProducts({ search: singular, category, page, limit });
        if (products.length > 0) {
          note = `Matched using "${singular}".`;
          break;
        }
      }
    }

    if (products.length === 0) {
      note =
        "No products matched. Say so plainly. Offer to browse the full catalog or another category.";
    }

    return {
      ok: true,
      query: query ?? null,
      category: category ?? null,
      page,
      count: products.length,
      mayHaveMore: products.length === limit,
      products: products.map(summarize),
      ...(note ? { note } : {}),
    };
  } catch (err) {
    if (isTransient(err)) throw err; // retried by the workflow
    if (err instanceof ApiRequestError && (err.status === 400 || err.status === 422)) {
      return failure(
        "invalid_input",
        "The store did not accept that category or search.",
        "Call getAllCategories to get the valid category slugs, then search again.",
      );
    }
    if (err instanceof ApiRequestError && err.status === 404) {
      // The store answered: nothing matches. This is a result, not an outage.
      return failure(
        "not_found",
        "No products matched that search.",
        "Say so plainly and offer to browse the full catalog or another category.",
      );
    }
    throw new FatalError("Product search failed.");
  }
}

// ---------------------------------------------------------------------------
// getAllCategories
// ---------------------------------------------------------------------------

async function getAllCategoriesStep(): Promise<CategoriesResult> {
  "use step";
  try {
    const categories = await getCategories();
    return {
      ok: true,
      categories: categories.map((c) => ({
        slug: c.slug,
        name: c.name,
        productCount: c.productCount,
      })),
    };
  } catch (err) {
    if (isTransient(err)) throw err;
    throw new FatalError("Category lookup failed.");
  }
}

// ---------------------------------------------------------------------------
// getProductDetails
// ---------------------------------------------------------------------------

function availabilityFrom(
  stock: { inStock: boolean; lowStock: boolean; stock: number } | null,
): AvailabilityInfo {
  if (!stock) {
    return {
      status: "unknown",
      unitsLeft: null,
      note: "Live stock could not be checked right now. Do not say the item is in stock or out of stock.",
    };
  }
  if (!stock.inStock) return { status: "out_of_stock", unitsLeft: null };
  if (stock.lowStock) return { status: "low_stock", unitsLeft: stock.stock };
  return { status: "in_stock", unitsLeft: null };
}

async function getProductDetailsStep(input: {
  product: string;
}): Promise<ProductDetailResult> {
  "use step";
  let product: Product;
  try {
    product = await getProductById(input.product.trim());
  } catch (err) {
    if (err instanceof ApiRequestError && err.status === 404) {
      return failure(
        "not_found",
        `No product matches "${input.product.trim()}".`,
        "Use searchProducts to find the right product, then ask which one they mean.",
      );
    }
    if (isTransient(err)) throw err;
    throw new FatalError("Product lookup failed.");
  }

  // Stock is a second call. If only the stock check fails, still show the
  // product but say availability is unknown, rather than guessing.
  let stock: Awaited<ReturnType<typeof getProductStock>> | null = null;
  try {
    stock = await getProductStock(product.id);
  } catch {
    stock = null;
  }

  return {
    ok: true,
    product: {
      id: product.id,
      name: product.name,
      slug: product.slug,
      description: product.description,
      price: product.price,
      formattedPrice: formatPrice(product.price, product.currency),
      currency: product.currency,
      category: product.category,
      images: product.images,
      tags: product.tags,
      featured: product.featured,
      url: `/products/${product.id}`,
    },
    availability: availabilityFrom(stock),
  };
}

// ---------------------------------------------------------------------------
// Tool definitions
// ---------------------------------------------------------------------------

/** Run a step; if it still fails after its retries, report it honestly. */
async function guarded<T extends { ok: boolean }>(
  run: () => Promise<T>,
): Promise<T | ToolFailure> {
  try {
    return await run();
  } catch {
    return failure(
      "unavailable",
      "The store could not be reached right now.",
      "Tell the shopper there was a problem and offer to try again in a moment.",
    );
  }
}

export const shoppingTools = {
  searchProducts: tool({
    description:
      "Search the Ship It Shop catalog. Use for any request to find, browse or compare products. " +
      "Leave both query and category null to browse the full catalog. " +
      "Use category only with a slug returned by getAllCategories. " +
      "Results are shown to the shopper as product cards, so do not repeat every detail in text.",
    inputSchema: z.object({
      query: z
        .string()
        .max(100)
        .nullable()
        .describe("Free-text search such as 'hoodie' or 'water bottle'. null for no text filter."),
      category: z
        .string()
        .max(50)
        .nullable()
        .describe("Category slug from getAllCategories, such as 't-shirts'. null for all categories."),
      page: z.number().int().min(1).max(50).nullable().describe("Page number, starting at 1. null for the first page."),
      limit: z
        .number()
        .int()
        .min(1)
        .max(20)
        .nullable()
        .describe("How many products to return, 1 to 20. null for the default of 8."),
    }),
    execute: async (input) => guarded(() => searchProductsStep(input)),
  }),

  getAllCategories: tool({
    description:
      "List the store's current product categories with how many products each has. " +
      "Use before filtering by category, or when the shopper asks what the store sells. " +
      "Never use a category that this tool did not return.",
    inputSchema: z.object({}),
    execute: async () => guarded(() => getAllCategoriesStep()),
  }),

  getProductDetails: tool({
    description:
      "Get the full details of ONE product: description, price, images, tags and live availability. " +
      "Use when the shopper asks about a specific item. Accepts a product id or slug from searchProducts. " +
      "If you only have a name, call searchProducts first.",
    inputSchema: z.object({
      product: z
        .string()
        .min(1)
        .max(120)
        .describe("Product id or slug, for example 'hoodie_001' or 'black-crewneck-t-shirt'."),
    }),
    execute: async (input) => guarded(() => getProductDetailsStep(input)),
  }),
};
