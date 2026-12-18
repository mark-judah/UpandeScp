/**
 * Manual scores for the greenhouse risk profile: the parameters the system cannot
 * work out (doors, roof, QC and airport rejections...) entered per greenhouse for one
 * ISO week. Each cell cycles blank (not assessed) -> No -> Yes; a Yes scores the
 * parameter's weight. Only changed cells are sent.
 */
import { useEffect, useMemo, useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/components/Toast";
import { errorText } from "@/lib/errors";
import { riskManualGrid, saveRiskManual, type ManualGrid, type ManualScore } from "@/lib/risk-api";
import { cn } from "@/lib/utils";

type Cell = number | null;

/** blank -> No -> Yes -> blank. */
export function nextCell(v: Cell): Cell {
  return v === null ? 0 : v > 0 ? null : 1;
}

export function cellLabel(v: Cell): string {
  return v === null ? "\u2013" : v > 0 ? "Yes" : "No";
}

export function changedScores(grid: ManualGrid, draft: Record<string, Cell>): ManualScore[] {
  const out: ManualScore[] = [];
  for (const g of grid.greenhouses) {
    for (const p of grid.parameters) {
      const key = `${g.name}|${p.code}`;
      if (key in draft && draft[key] !== (g.values[p.code] ?? null)) {
        out.push({ greenhouse: g.name, parameter: p.code, value: draft[key] });
      }
    }
  }
  return out;
}

export function RiskScoresDialog({
  open, onOpenChange, crop, farm, week,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  crop: string;
  farm: string;
  week: string;
}) {
  const toast = useToast();
  const [grid, setGrid] = useState<ManualGrid | null>(null);
  const [draft, setDraft] = useState<Record<string, Cell>>({});
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open || !farm || !week) return;
    setGrid(null);
    setDraft({});
    riskManualGrid(crop, farm, week)
      .then(setGrid)
      .catch((e) => toast.show(errorText(e, "Could not load the scores."), "err"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, crop, farm, week]);

  const changes = useMemo(() => (grid ? changedScores(grid, draft) : []), [grid, draft]);

  const value = (gh: string, code: string, base: Cell): Cell => {
    const key = `${gh}|${code}`;
    return key in draft ? draft[key] : base;
  };

  const save = async () => {
    if (!grid || !changes.length) return;
    setBusy(true);
    try {
      const r = await saveRiskManual(crop, farm, week, changes);
      toast.show(`Saved ${r.saved}${r.removed ? `, cleared ${r.removed}` : ""}.`, "ok");
      onOpenChange(false);
    } catch (e) {
      toast.show(errorText(e, "Could not save the scores."), "err");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-5xl">
        <DialogHeader>
          <DialogTitle>Risk scores entered by hand: {farm}</DialogTitle>
          <DialogDescription>
            {week}. Click a cell to cycle not assessed, No, Yes. A Yes scores the parameter&apos;s weight. Traps,
            scouting and spraying are worked out for you.
          </DialogDescription>
        </DialogHeader>
        {!grid ? (
          <div className="flex justify-center py-10" aria-busy="true"><Loader2 className="h-4 w-4 animate-spin" /></div>
        ) : (
          <div className="max-h-[60vh] overflow-auto">
            <table className="w-full border-collapse text-xs" data-testid="risk-scores-grid">
              <thead>
                <tr>
                  <th className="sticky left-0 top-0 z-10 bg-background p-2 text-left font-medium">Greenhouse</th>
                  {grid.parameters.map((p) => (
                    <th key={p.code} title={p.hint} className="sticky top-0 bg-background p-2 text-left align-bottom font-medium">
                      <div className="max-w-[11rem]">{p.label}</div>
                      <div className="font-normal text-muted-foreground">{p.weight} pts</div>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {grid.greenhouses.map((g) => (
                  <tr key={g.name} className="border-t">
                    <td className="sticky left-0 bg-background p-2 font-medium">{g.label}</td>
                    {grid.parameters.map((p) => {
                      const v = value(g.name, p.code, g.values[p.code] ?? null);
                      return (
                        <td key={p.code} className="p-1">
                          <button
                            type="button"
                            aria-label={`${g.label} ${p.label}: ${cellLabel(v)}`}
                            onClick={() => setDraft({ ...draft, [`${g.name}|${p.code}`]: nextCell(v) })}
                            className={cn(
                              "h-7 w-14 rounded-full border text-xs tabular-nums",
                              v === null && "text-muted-foreground",
                              v === 0 && "bg-muted",
                              v !== null && v > 0 && "border-destructive/40 bg-destructive/10 text-destructive",
                            )}
                          >
                            {cellLabel(v)}
                          </button>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
            {!grid.greenhouses.length && <p className="p-4 text-sm text-muted-foreground">This farm has no scouted greenhouses.</p>}
          </div>
        )}
        <div className="flex items-center justify-end gap-2">
          <span className="mr-auto text-xs text-muted-foreground">{changes.length ? `${changes.length} changed` : "No changes"}</span>
          <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>Close</Button>
          <Button size="sm" onClick={save} disabled={busy || !changes.length}>
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}Save
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
