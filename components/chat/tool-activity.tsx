"use client";

/**
 * Shows what the admin agent is doing: one collapsible row per tool call with
 * a running / done / failed state, the command for `bash`, and its output.
 * Built from the starter's own Collapsible, Badge and Spinner (no new packages).
 */
import { useId } from "react";
import { AlertCircle, CheckCircle2, ChevronDown } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Spinner } from "@/components/ui/spinner";

export type ToolStatus = "running" | "done" | "failed";

const LABELS: Record<string, string> = {
  getSupportTickets: "Reading support tickets",
  getReturnsHistory: "Reading returns history",
  getInventoryStock: "Reading inventory",
  getSalesAnalytics: "Reading sales",
  searchCatalog: "Searching the catalog",
  listCategories: "Listing categories",
  bash: "Calculating in the sandbox",
  saveMemory: "Saving to memory",
};

export function toolLabel(name: string): string {
  return LABELS[name] ?? name;
}

function StatusBadge({ status }: { status: ToolStatus }) {
  if (status === "running") {
    return (
      <Badge variant="secondary" className="gap-1">
        <Spinner className="size-3" /> Running
      </Badge>
    );
  }
  if (status === "failed") {
    return (
      <Badge variant="destructive" className="gap-1">
        <AlertCircle className="size-3" aria-hidden="true" /> Failed
      </Badge>
    );
  }
  return (
    <Badge variant="outline" className="gap-1">
      <CheckCircle2 className="size-3" aria-hidden="true" /> Done
    </Badge>
  );
}

export function ToolActivity({
  name,
  status,
  purpose,
  command,
  output,
  error,
}: {
  name: string;
  status: ToolStatus;
  purpose?: string;
  command?: string;
  output?: string;
  error?: string;
}) {
  const id = useId();
  const hasDetails = Boolean(command || output || error);
  return (
    <Collapsible
      defaultOpen={status === "failed"}
      className="rounded-md border border-border bg-card text-sm"
    >
      <CollapsibleTrigger
        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        aria-describedby={`${id}-status`}
        disabled={!hasDetails}
      >
        <span className="min-w-0 flex-1 truncate font-medium">
          {toolLabel(name)}
          {purpose ? <span className="font-normal text-muted-foreground"> · {purpose}</span> : null}
        </span>
        <span id={`${id}-status`} className="flex items-center gap-2">
          <StatusBadge status={status} />
          {hasDetails ? <ChevronDown className="size-4 text-muted-foreground" aria-hidden="true" /> : null}
        </span>
      </CollapsibleTrigger>
      {hasDetails ? (
        <CollapsibleContent className="space-y-2 border-t border-border px-3 py-2">
          {command ? (
            <pre className="overflow-x-auto rounded bg-secondary p-2 font-mono text-xs whitespace-pre-wrap break-words">
              $ {command}
            </pre>
          ) : null}
          {output ? (
            <pre className="max-h-48 overflow-auto rounded bg-secondary p-2 font-mono text-xs whitespace-pre-wrap break-words">
              {output}
            </pre>
          ) : null}
          {error ? <p className="text-destructive">{error}</p> : null}
        </CollapsibleContent>
      ) : null}
    </Collapsible>
  );
}
