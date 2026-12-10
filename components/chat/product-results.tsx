"use client";

/**
 * Generative UI for the shopping chat: renders tool results as components.
 * A component is shown only for a SUCCESSFUL result. Failures and empty
 * results get an honest message instead, and pending calls get a skeleton.
 */
import Image from "next/image";
import Link from "next/link";
import { AlertCircle, PackageSearch } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import {
  isCategoriesOk,
  isProductDetailOk,
  isSearchProductsOk,
  isToolFailure,
  type AvailabilityInfo,
  type ProductSummary,
} from "@/lib/shopping-types";

// ---------------------------------------------------------------------------
// Shared states
// ---------------------------------------------------------------------------

export function ToolProgress({ label }: { label: string }) {
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex items-center gap-2 text-sm text-muted-foreground"
    >
      <Spinner className="size-4" />
      <span>{label}</span>
    </div>
  );
}

export function ProductGridSkeleton() {
  return (
    <div className="grid grid-cols-2 gap-3" aria-hidden="true">
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="overflow-hidden rounded-lg border border-border">
          <Skeleton className="aspect-square w-full rounded-none" />
          <div className="space-y-2 p-3">
            <Skeleton className="h-3 w-3/4" />
            <Skeleton className="h-3 w-1/3" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function ToolProblem({ message }: { message: string }) {
  return (
    <Alert variant="destructive">
      <AlertCircle className="size-4" />
      <AlertTitle>That didn&apos;t work</AlertTitle>
      <AlertDescription>{message}</AlertDescription>
    </Alert>
  );
}

function EmptyResults({ text }: { text: string }) {
  return (
    <div className="flex items-center gap-3 rounded-lg border border-dashed border-border p-4 text-sm text-muted-foreground">
      <PackageSearch className="size-5 shrink-0" aria-hidden="true" />
      <span>{text}</span>
    </div>
  );
}

// ---------------------------------------------------------------------------
// searchProducts
// ---------------------------------------------------------------------------

function ProductCardMini({ product }: { product: ProductSummary }) {
  return (
    <li>
      <Link
        href={product.url}
        className="group block overflow-hidden rounded-lg border border-border bg-card transition-colors hover:border-foreground/20 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        <div className="relative aspect-square overflow-hidden bg-secondary">
          {product.imageUrl ? (
            <Image
              src={product.imageUrl}
              alt={product.name}
              fill
              sizes="(min-width: 640px) 180px, 45vw"
              className="object-cover transition-transform duration-300 group-hover:scale-105"
            />
          ) : (
            <div className="flex size-full items-center justify-center text-xs text-muted-foreground">
              No image
            </div>
          )}
        </div>
        <div className="p-3">
          <p className="line-clamp-2 text-sm font-medium text-foreground">{product.name}</p>
          <p className="mt-1 text-sm text-muted-foreground">{product.formattedPrice}</p>
        </div>
      </Link>
    </li>
  );
}

export function SearchProductsResult({ output }: { output: unknown }) {
  if (isToolFailure(output)) return <ToolProblem message={output.error} />;
  if (!isSearchProductsOk(output)) {
    return <ToolProblem message="The product search returned something unexpected." />;
  }
  if (output.products.length === 0) {
    return <EmptyResults text="No products matched that search." />;
  }
  return (
    <ul
      aria-label={`${output.products.length} products`}
      className="grid grid-cols-2 gap-3"
    >
      {output.products.map((p) => (
        <ProductCardMini key={p.id} product={p} />
      ))}
    </ul>
  );
}

// ---------------------------------------------------------------------------
// getAllCategories
// ---------------------------------------------------------------------------

export function CategoriesResult({ output }: { output: unknown }) {
  if (isToolFailure(output)) return <ToolProblem message={output.error} />;
  if (!isCategoriesOk(output)) {
    return <ToolProblem message="The category list returned something unexpected." />;
  }
  if (output.categories.length === 0) {
    return <EmptyResults text="The store has no categories right now." />;
  }
  return (
    <ul aria-label="Store categories" className="flex flex-wrap gap-2">
      {output.categories.map((c) => (
        <li key={c.slug}>
          <Link
            href={`/search?category=${encodeURIComponent(c.slug)}`}
            className="focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring rounded-md"
          >
            <Badge variant="secondary" className="px-3 py-1 text-xs">
              {c.name} <span className="ml-1 text-muted-foreground">{c.productCount}</span>
            </Badge>
          </Link>
        </li>
      ))}
    </ul>
  );
}

// ---------------------------------------------------------------------------
// getProductDetails
// ---------------------------------------------------------------------------

const AVAILABILITY_TEXT: Record<AvailabilityInfo["status"], string> = {
  in_stock: "In stock",
  low_stock: "Low stock",
  out_of_stock: "Out of stock",
  unknown: "Availability unknown",
};

function availabilityLabel(a: AvailabilityInfo): string {
  if (a.status === "low_stock" && a.unitsLeft !== null) {
    return `Low stock: ${a.unitsLeft} left`;
  }
  return AVAILABILITY_TEXT[a.status];
}

export function ProductDetailResult({ output }: { output: unknown }) {
  if (isToolFailure(output)) {
    return output.kind === "not_found" ? (
      <EmptyResults text={output.error} />
    ) : (
      <ToolProblem message={output.error} />
    );
  }
  if (!isProductDetailOk(output)) {
    return <ToolProblem message="The product details returned something unexpected." />;
  }
  const { product, availability } = output;
  const images = product.images.slice(0, 3);
  return (
    <article
      aria-label={product.name}
      className="overflow-hidden rounded-lg border border-border bg-card"
    >
      {images.length > 0 ? (
        <div className={images.length > 1 ? "grid grid-cols-3 gap-px bg-border" : ""}>
          {images.map((src, i) => (
            <div
              key={src}
              className={`relative bg-secondary ${
                images.length > 1 && i === 0 ? "col-span-3 aspect-[4/3]" : "aspect-square"
              }`}
            >
              <Image
                src={src}
                alt={i === 0 ? product.name : `${product.name}, view ${i + 1}`}
                fill
                sizes="(min-width: 640px) 360px, 90vw"
                className="object-cover"
              />
            </div>
          ))}
        </div>
      ) : null}
      <div className="space-y-3 p-4">
        <div className="flex items-start justify-between gap-3">
          <h3 className="text-base font-semibold leading-tight">{product.name}</h3>
          <p className="shrink-0 text-base font-semibold">{product.formattedPrice}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge
            variant={
              availability.status === "out_of_stock"
                ? "destructive"
                : availability.status === "in_stock"
                  ? "default"
                  : "secondary"
            }
          >
            {availabilityLabel(availability)}
          </Badge>
          <Badge variant="outline" className="capitalize">
            {product.category}
          </Badge>
          {product.tags.slice(0, 3).map((tag) => (
            <Badge key={tag} variant="outline">
              {tag}
            </Badge>
          ))}
        </div>
        <p className="text-sm leading-relaxed text-muted-foreground">{product.description}</p>
        <Link
          href={product.url}
          className="inline-flex text-sm font-medium underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          View product page
        </Link>
      </div>
    </article>
  );
}
