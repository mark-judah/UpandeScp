/**
 * Where the procurement cycle stands: the steps across the top, done / current /
 * to do, then — for the current step — who it waits on, what to do next, and what
 * is in the way. The server owns the sequence (`get_cycle().stage`); this only
 * draws it. No accent strips: state is carried by the icon, the pill and the text.
 */
import { Check } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import type { CycleStage, StageStep } from "@/lib/procurement-api";

/** Without a general store, stock lands in the farm stores on receipt, so the two
 *  steps that move it out of a general store do not exist. */
const STORE_ONLY = ["allocated", "transferred"];

export function visibleSteps(steps: StageStep[], singleStore: boolean): StageStep[] {
  return singleStore ? steps : steps.filter((s) => !STORE_ONLY.includes(s.key));
}

/** The server may send the flag as 0/1 or a boolean; absent means one-store (the default). */
export function isSingleStore(flag: number | boolean | undefined | null): boolean {
  return flag === undefined || flag === null ? true : !!flag;
}

export function StepBar({
  stage,
  singleStore = true,
  practice = false,
  className,
}: {
  stage: CycleStage;
  singleStore?: boolean;
  practice?: boolean;
  className?: string;
}) {
  const steps = visibleSteps(stage.steps, singleStore);
  return (
    <section
      aria-label="Cycle progress"
      className={cn("rounded-lg border bg-card p-4", className)}
    >
      {practice && (
        <div className="mb-3">
          <Badge variant="outline" data-testid="practice-pill">Practice</Badge>
        </div>
      )}
      <ol className="flex flex-wrap items-center gap-2">
        {steps.map((s, i) => (
          <li key={s.key} className="flex items-center gap-2" data-state={s.state}>
            <span
              aria-current={s.state === "current" ? "step" : undefined}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-sm tabular-nums",
                s.state === "done" && "border-transparent bg-muted text-muted-foreground",
                s.state === "current" && "border-foreground bg-foreground font-medium text-background",
                s.state === "todo" && "border-dashed text-muted-foreground",
              )}
            >
              {s.state === "done" ? (
                <Check className="size-3.5" aria-hidden />
              ) : (
                <span className="text-xs opacity-70">{i + 1}</span>
              )}
              {s.label}
              <span className="sr-only">
                {s.state === "done" ? " (done)" : s.state === "current" ? " (current step)" : " (to do)"}
              </span>
            </span>
            {i < steps.length - 1 && <span className="text-muted-foreground" aria-hidden>·</span>}
          </li>
        ))}
      </ol>
      {(stage.waiting_on || stage.next_action) && (
        <div className="mt-3 flex flex-col gap-0.5 text-sm">
          {stage.waiting_on && (
            <p>
              <span className="text-muted-foreground">Waiting on </span>
              <span className="font-medium">{stage.waiting_on}</span>
            </p>
          )}
          {stage.next_action && (
            <p>
              <span className="text-muted-foreground">Next: </span>
              {stage.next_action}
            </p>
          )}
        </div>
      )}
      {stage.blockers.length > 0 && (
        <ul aria-label="What is in the way" className="mt-2 flex flex-col gap-1 text-sm text-amber-700 dark:text-amber-400">
          {stage.blockers.map((b) => (
            <li key={b}>{b}</li>
          ))}
        </ul>
      )}
    </section>
  );
}
