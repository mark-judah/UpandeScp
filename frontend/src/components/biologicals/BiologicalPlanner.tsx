/**
 * Biologicals on the Application Plan: where the system has marked a hot spot (or an area of
 * prevalence) for a pest that a predator targets, it suggests the predator with a one-click
 * "Request biologicals here"; the creator can also raise a request of their own. Requests
 * for the picked greenhouse are listed under it with where they stand.
 *
 * Hidden when the site has biologicals off, or when the user may not plan them (the server
 * refuses the first call).
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { Bug } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { RequestDialog, type RequestPrefill } from "@/components/biologicals/RequestDialog";
import { hasCapability } from "@/lib/frappe";
import {
  fetchBioRequests, fetchSuggestions, type BioRequestRow, type BioSuggestion,
} from "@/lib/biologicals-planning-api";

const isRose = (crop?: string) => !crop || ["rose", "roses"].includes(crop.trim().toLowerCase());

export function statusTone(s: string): "default" | "secondary" | "destructive" | "outline" {
  if (s === "Rejected" || s === "Cancelled") return "destructive";
  if (s === "Pending Approval") return "secondary";
  return "outline";
}

export function suggestionTitle(s: BioSuggestion): string {
  const where = s.section_label ? `${s.greenhouse}, ${s.section_label}` : s.greenhouse;
  return `${s.observation}${s.stage ? ` (${s.stage})` : ""} in ${where}`;
}

export function BiologicalPlanner({ crop, greenhouse }: { crop?: string; greenhouse: string }) {
  const [suggestions, setSuggestions] = useState<BioSuggestion[]>([]);
  const [requests, setRequests] = useState<BioRequestRow[]>([]);
  const [allowed, setAllowed] = useState(true);
  const [open, setOpen] = useState(false);
  const [prefill, setPrefill] = useState<RequestPrefill | undefined>();
  const on = hasCapability("biologicals") && isRose(crop);

  const load = useCallback(() => {
    if (!on) return;
    fetchSuggestions("Rose", undefined, greenhouse || undefined)
      .then((r) => { setSuggestions(r); setAllowed(true); })
      .catch(() => setAllowed(false));
    fetchBioRequests({ crop: "Rose", status: "Pending Approval,Approved,Transferred" })
      .then(setRequests)
      .catch(() => setRequests([]));
  }, [on, greenhouse]);

  useEffect(load, [load]);

  const mine = useMemo(
    () => requests.filter((r) => !greenhouse || r.greenhouse === greenhouse).slice(0, 5),
    [requests, greenhouse],
  );
  if (!on || !allowed) return null;

  const ask = (p: RequestPrefill) => { setPrefill(p); setOpen(true); };

  return (
    <section className="px-4 md:px-6 pt-3" data-testid="bio-planner">
      <Card>
        <CardHeader className="flex-row items-start justify-between gap-3 pb-2">
          <div>
            <CardTitle className="flex items-center gap-1.5 text-sm"><Bug className="h-3.5 w-3.5" /> Biologicals</CardTitle>
            <CardDescription>Predators for pests the scouting has flagged. A manager approves, then the stock moves to the greenhouse.</CardDescription>
          </div>
          <Button size="sm" variant="outline" onClick={() => ask({ greenhouse: greenhouse || undefined })}>
            Request biologicals
          </Button>
        </CardHeader>
        <CardContent className="flex flex-col gap-2 text-xs">
          {suggestions.length === 0 && mine.length === 0 && (
            <span className="text-muted-foreground">No pest the scouting flagged has a predator to suggest.</span>
          )}
          {suggestions.slice(0, 6).map((s) => (
            <div key={s.alert} className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-muted/50 px-3 py-2" data-testid="bio-suggestion">
              <div className="flex min-w-0 flex-col">
                <span className="font-medium">{suggestionTitle(s)}</span>
                <span className="text-muted-foreground">
                  {s.alert_type === "Hot spot" ? "Hot spot" : "Prevalence"}
                  {s.action ? ` · ${s.action}` : ""} · try {s.predators.map((p) => p.predator).join(" or ")}
                  {s.requested_on ? ` · already requested for ${s.requested_on}` : ""}
                </span>
              </div>
              <Button size="sm" onClick={() => ask({
                greenhouse: s.greenhouse, alert: s.alert, item: s.predators[0]?.item,
                reason: `${s.alert_type === "Hot spot" ? "Hot spot" : "Prevalence"}: ${suggestionTitle(s)}`,
              })}>
                Request biologicals here
              </Button>
            </div>
          ))}
          {mine.map((r) => (
            <div key={r.name} className="flex flex-wrap items-center gap-2 text-muted-foreground" data-testid="bio-request-line">
              <Badge variant={statusTone(r.status)} className="text-[0.6rem]">{r.status}</Badge>
              <span className="text-foreground">{r.greenhouse}</span>
              <span>{r.items.map((i) => `${i.quantity} ${i.item_name}`).join(", ")}</span>
              <span>for {r.planned_date}</span>
              {r.duties > 0 && <span>{r.duties_issued}/{r.duties} applied</span>}
            </div>
          ))}
        </CardContent>
      </Card>
      <RequestDialog open={open} onOpenChange={setOpen} crop="Rose" prefill={prefill} onCreated={load} />
    </section>
  );
}
