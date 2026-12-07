/** The Frappe-style "+" beside a picker: quick-add a record without leaving the form. */
import { Plus } from "lucide-react";
import { cn } from "@/lib/utils";

export function QuickAddButton({
  label,
  onClick,
  className,
}: {
  /** what it adds, e.g. "spray team" */
  label: string;
  onClick: () => void;
  className?: string;
}) {
  return (
    <button
      type="button"
      aria-label={`New ${label}`}
      title={`New ${label}`}
      onClick={onClick}
      className={cn(
        "inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-card text-muted-foreground",
        "shadow-[var(--sd-shadow-1)] transition-shadow hover:text-foreground hover:shadow-[var(--sd-shadow-2)]",
        className,
      )}
    >
      <Plus className="h-4 w-4" />
    </button>
  );
}
