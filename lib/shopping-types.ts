/**
 * Shapes returned by the shopping agent's tools.
 *
 * This is a pure type module (no server imports) so client components can
 * import it to render tool results. Every tool returns either an `ok: true`
 * result or a `ToolFailure`, never data it did not get from the store.
 */

export interface ToolFailure {
  ok: false;
  kind: "not_found" | "invalid_input" | "not_eligible" | "unavailable";
  error: string;
  /** Tells the model how to recover. Always includes "do not guess". */
  suggestion: string;
}

export interface ProductSummary {
  id: string;
  name: string;
  slug: string;
  /** Price in integer cents. Format with `formatPrice`. */
  price: number;
  formattedPrice: string;
  currency: string;
  category: string;
  imageUrl: string | null;
  /** Path to the existing storefront product page. */
  url: string;
}

export interface SearchProductsOk {
  ok: true;
  query: string | null;
  category: string | null;
  page: number;
  count: number;
  /** True when a full page came back, so another page may exist. */
  mayHaveMore: boolean;
  products: ProductSummary[];
  note?: string;
}

export interface CategorySummary {
  slug: string;
  name: string;
  productCount: number;
}

export interface CategoriesOk {
  ok: true;
  categories: CategorySummary[];
}

export type AvailabilityStatus =
  | "in_stock"
  | "low_stock"
  | "out_of_stock"
  | "unknown";

export interface AvailabilityInfo {
  status: AvailabilityStatus;
  /** Only set when stock is low (5 or fewer). */
  unitsLeft: number | null;
  note?: string;
}

export interface ProductDetailOk {
  ok: true;
  product: {
    id: string;
    name: string;
    slug: string;
    description: string;
    price: number;
    formattedPrice: string;
    currency: string;
    category: string;
    images: string[];
    tags: string[];
    featured: boolean;
    url: string;
  };
  availability: AvailabilityInfo;
}

/**
 * A return request that was accepted. The background workflow is running (or
 * already ran for this order); the chat does not wait for it to finish.
 */
export interface ReturnOrderOk {
  ok: true;
  /** "filed": a new return run started. "already_in_progress": this order already has one. */
  status: "filed" | "already_in_progress";
  orderId: string;
  /** Id of the background run; the UI uses it to show progress. */
  runId: string;
  items: { productId: string; quantity: number }[];
  reason: string;
}

export type ReturnOrderResult = ReturnOrderOk | ToolFailure;

export type SearchProductsResult = SearchProductsOk | ToolFailure;
export type CategoriesResult = CategoriesOk | ToolFailure;
export type ProductDetailResult = ProductDetailOk | ToolFailure;

// Type guards used by the chat UI: render a component only for a SUCCESSFUL
// result, and fall back to an honest message otherwise.
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function isToolFailure(value: unknown): value is ToolFailure {
  return isRecord(value) && value.ok === false && typeof value.error === "string";
}

export function isSearchProductsOk(value: unknown): value is SearchProductsOk {
  return isRecord(value) && value.ok === true && Array.isArray(value.products);
}

export function isCategoriesOk(value: unknown): value is CategoriesOk {
  return isRecord(value) && value.ok === true && Array.isArray(value.categories);
}

export function isReturnOrderOk(value: unknown): value is ReturnOrderOk {
  return (
    isRecord(value) &&
    value.ok === true &&
    typeof value.runId === "string" &&
    typeof value.orderId === "string"
  );
}

export function isProductDetailOk(value: unknown): value is ProductDetailOk {
  return (
    isRecord(value) &&
    value.ok === true &&
    isRecord(value.product) &&
    isRecord(value.availability)
  );
}
