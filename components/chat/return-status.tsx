"use client";

/**
 * Generative UI for returnOrder. The tool answers as soon as the background
 * return has started, so this card follows that run and shows its progress:
 * filed -> done, or a plain failure message. It never claims a result the
 * run has not produced.
 */
import { useEffect, useState } from "react";
import { CheckCircle2, RotateCcw } from "lucide-react";
import { formatPrice } from "@/lib/format";
import { isReturnOrderOk, isToolFailure, type ReturnOrderOk } from "@/lib/shopping-types";
import { ToolProblem } from "@/components/chat/product-results";
import { Spinner } from "@/components/ui/spinner";

type RunState =
  | { state: "running" }
  | { state: "failed" }
  | {
      state: "needs_attention";
      completed: string[];
      failedStep: string;
      reason: string;
      refundAmountCents: number | null;
    }
  | { state: "unknown" }
  | {
      state: "completed";
      returnId: string;
      refundAmountCents: number;
      storeStatus: string;
    };

const POLL_MS = 3000;
const MAX_POLLS = 60; // about three minutes, then stop quietly

function useReturnRun(runId: string): RunState {
  const [run, setRun] = useState<RunState>({ state: "running" });

  useEffect(() => {
    let cancelled = false;
    let polls = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const tick = async () => {
      polls += 1;
      try {
        const res = await fetch(`/api/returns/${encodeURIComponent(runId)}`, { cache: "no-store" });
        if (res.status === 404) {
          if (!cancelled) setRun({ state: "unknown" });
          return;
        }
        const json = (await res.json()) as { success?: boolean; data?: RunState & { storeStatus?: string } };
        if (!cancelled && json.success && json.data) {
          setRun(json.data as RunState);
          if (json.data.state !== "running") return; // finished: stop polling
        }
      } catch {
        // A failed poll is not a failed return; try again.
      }
      if (!cancelled && polls < MAX_POLLS) timer = setTimeout(tick, POLL_MS);
    };

    void tick();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [runId]);

  return run;
}

const DONE_LABELS: Record<string, string> = {
  notified: "You were told the return is being processed",
  preauthorized: "Your refund was pre-authorized",
  filed: "The return was filed",
};

/** A return that stopped on purpose: says exactly what happened and what did not. */
function NeedsAttention({
  run,
}: {
  run: Extract<RunState, { state: "needs_attention" }>;
}) {
  return (
    <div className="space-y-2" role="alert">
      <ul className="space-y-1">
        {run.completed.map((action) => (
          <li key={action} className="flex items-center gap-2">
            <CheckCircle2 className="size-4 text-green-600" aria-hidden="true" />
            <span>{DONE_LABELS[action] ?? action}</span>
          </li>
        ))}
      </ul>
      <ToolProblem
        message={`${run.reason} ${
          run.completed.length > 0
            ? "Nothing further will be done automatically, so nothing is repeated. The store team will follow up."
            : "Nothing was done, so you can ask again."
        }`}
      />
    </div>
  );
}

function Step({ done, label }: { done: boolean; label: string }) {
  return (
    <li className="flex items-center gap-2">
      {done ? (
        <CheckCircle2 className="size-4 text-green-600" aria-hidden="true" />
      ) : (
        <Spinner className="size-4" />
      )}
      <span className={done ? "" : "text-muted-foreground"}>{label}</span>
    </li>
  );
}

export function ReturnOrderResult({ output }: { output: unknown }) {
  if (isToolFailure(output)) return <ToolProblem message={output.error} />;
  if (!isReturnOrderOk(output)) {
    return <ToolProblem message="The return request returned something unexpected." />;
  }
  return <ReturnCard output={output} />;
}

function ReturnCard({ output }: { output: ReturnOrderOk }) {
  const run = useReturnRun(output.runId);
  const count = output.items.reduce((n, i) => n + i.quantity, 0);

  return (
    <section
      aria-label={`Return for order ${output.orderId}`}
      className="space-y-3 rounded-lg border border-border p-4 text-sm"
    >
      <div className="flex items-center gap-2 font-medium">
        <RotateCcw className="size-4" aria-hidden="true" />
        <span>
          Return for order {output.orderId}
          {output.status === "already_in_progress" ? " (already requested)" : ""}
        </span>
      </div>
      <p className="text-muted-foreground">
        {count} {count === 1 ? "item" : "items"}: {output.reason}
      </p>

      {run.state === "failed" ? (
        <ToolProblem message="This return stopped unexpectedly, and it is not known how far it got. Nothing further will be done automatically. The store team will need to check it." />
      ) : run.state === "needs_attention" ? (
        <NeedsAttention run={run} />
      ) : (
        <ul className="space-y-1" aria-live="polite">
          <Step done label="Return started" />
          <Step
            done={run.state === "completed"}
            label={run.state === "completed" ? "Return filed with the store" : "Filing your return with the store"}
          />
        </ul>
      )}

      {run.state === "completed" ? (
        <p className="text-muted-foreground">
          Reference {run.returnId}. Refund of {formatPrice(run.refundAmountCents)} pre-authorized. The store reviews the
          return next.
        </p>
      ) : null}
      {run.state === "unknown" ? (
        <p className="text-muted-foreground">Progress is not available to show right now.</p>
      ) : null}
    </section>
  );
}
