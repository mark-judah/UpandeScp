/**
 * Biological requests awaiting a decision, on the approval page. Each shows what is asked for,
 * who will apply it and, highlighted, any spray still harmful to those predators with its kill
 * rate ("if you approve this, this is what the last spray does to it"). Approving moves the stock
 * from the store into the greenhouse as a Material Transfer and schedules the applicators' duties.
 */
import { useCallback, useEffect, useState } from "react";
import { AlertTriangle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/Toast";
import { statusTone } from "@/components/biologicals/BiologicalPlanner";
import { errorText } from "@/lib/errors";
import {
  approveBioRequest, fetchBioRequests, rejectBioRequest, type BioRequestRow,
} from "@/lib/biologicals-planning-api";

export function BiologicalApprovals({ onCount }: { onCount?: (n: number) => void }) {
  const toast = useToast();
  const [rows, setRows] = useState<BioRequestRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState<string | null>(null);
  const [why, setWhy] = useState("");

  const load = useCallback(() => {
    fetchBioRequests({ withWarnings: true })
      .then((r) => {
        setRows(r);
        setError(null);
        onCount?.(r.filter((x) => x.status === "Pending Approval").length);
      })
      .catch((e) => {
        setError(errorText(e));
        onCount?.(0);
      });
  }, [onCount]);
  useEffect(load, [load]);

  async function act(name: string, run: () => Promise<unknown>, done: string) {
    setBusy(name);
    try {
      await run();
      toast.show(done, "ok");
      setRejecting(null);
      setWhy("");
      load();
    } catch (e) {
      toast.show(errorText(e), "err");
    } finally {
      setBusy(null);
    }
  }

  if (error) return <p role="alert" className="text-xs text-destructive">{error}</p>;
  if (!rows) return <p className="text-xs text-muted-foreground">Loading biological requests...</p>;
  const pending = rows.filter((r) => r.status === "Pending Approval");
  const rest = rows.filter((r) => r.status !== "Pending Approval").slice(0, 15);

  return (
    <div className="flex flex-col gap-3" data-testid="bio-approvals">
      {!pending.length && <p className="text-xs text-muted-foreground">No biological request is waiting for approval.</p>}
      {[...pending, ...rest].map((r) => (
        <Card key={r.name} data-testid="bio-request">
          <CardContent className="flex flex-col gap-2 p-4 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold">{r.greenhouse}</span>
              <Badge variant={statusTone(r.status)} className="text-[0.6rem]">{r.status}</Badge>
              <span className="text-muted-foreground">planned {r.planned_date} · by {r.requested_by} · {r.name}</span>
              {r.status === "Transferred" || r.status === "Issued" ? (
                <span className="text-muted-foreground">{r.duties_issued}/{r.duties} applied</span>
              ) : null}
            </div>
            <div className="flex flex-col">
              {r.items.map((i, n) => (
                <span key={n}>
                  <b className="tabular-nums">{i.quantity} {i.uom}</b> {i.item_name}
                  {i.stage ? ` (${i.stage})` : ""}
                </span>
              ))}
            </div>
            <span className="text-muted-foreground">
              Applicators: {r.applicators.map((a) => a.employee_name).join(", ") || "none"}
              {r.reason ? ` · ${r.reason}` : ""}
            </span>
            {r.status === "Rejected" && r.rejected_reason ? <span className="text-destructive">Not approved: {r.rejected_reason}</span> : null}
            {r.warnings && r.warnings.length > 0 && (
              <div role="alert" data-testid="bio-request-warnings"
                className="flex flex-col gap-1 rounded-md border border-amber-500/60 bg-amber-500/10 px-3 py-2 text-amber-900 dark:text-amber-200">
                <span className="flex items-center gap-1.5 font-semibold">
                  <AlertTriangle className="h-3.5 w-3.5" /> If you approve this, a recent spray here kills part of it
                </span>
                {r.warnings.map((w) => <span key={w}>{w}</span>)}
              </div>
            )}
            {r.status === "Pending Approval" && r.can_approve && (
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" disabled={busy === r.name}
                  onClick={() => act(r.name, () => approveBioRequest(r.name), "Approved: stock moved to the greenhouse")}>
                  Approve and transfer stock
                </Button>
                {rejecting === r.name ? (
                  <>
                    <Input className="h-8 w-64" placeholder="Reason" value={why} onChange={(e) => setWhy(e.target.value)} />
                    <Button size="sm" variant="outline" disabled={busy === r.name}
                      onClick={() => act(r.name, () => rejectBioRequest(r.name, why), "Request not approved")}>
                      Confirm
                    </Button>
                  </>
                ) : (
                  <Button size="sm" variant="outline" onClick={() => setRejecting(r.name)}>Do not approve</Button>
                )}
              </div>
            )}
          </CardContent>
        </Card>
      ))}
    </div>
  );
}
