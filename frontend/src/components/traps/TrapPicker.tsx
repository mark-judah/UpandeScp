import { useMemo } from "react";
import { Bug } from "lucide-react";
import { TreePicker } from "@/components/TreePicker";
import { buildTrapTree, checkedTraps, normalizeTrapPick, type TrapPick, type TrapRef } from "./trap-tree";

/**
 * The "Traps" header pill every trap page carries: a searchable tree farm → block/greenhouse → trap
 * (the same picker as Trends' Farms). The map shows only the ticked traps. Header order: farm picker,
 * then this, then any pest picker, the date picker last.
 */
export function TrapPicker({
  traps,
  pick,
  onPick,
  disabled,
}: {
  traps: readonly TrapRef[];
  pick: TrapPick;
  onPick: (next: TrapPick) => void;
  disabled?: boolean;
}) {
  const nodes = useMemo(() => buildTrapTree(traps), [traps]);
  const allIds = useMemo(() => traps.map((t) => t.trap), [traps]);
  const checked = useMemo(() => checkedTraps(pick, allIds), [pick, allIds]);
  return (
    <TreePicker
      label="Traps"
      icon={<Bug className="h-3.5 w-3.5" />}
      nodes={nodes}
      checked={checked}
      onChange={(next) => onPick(normalizeTrapPick(next, allIds))}
      cascade
      childNoun="trap"
      disabled={disabled || allIds.length === 0}
      emptyHint="No traps in date range"
      searchPlaceholder="Search farms, blocks or traps…"
    />
  );
}
