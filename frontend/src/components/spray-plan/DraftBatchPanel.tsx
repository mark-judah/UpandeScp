/**
 * Pending-Submission spray plan drafts for the current user.
 *
 * Layout: a full-width list of draft rows. Each row leads with the
 * greenhouse (the operator's mental anchor when juggling multiple plans
 * in a batch), followed by the Work Order ID. Clicking a row opens a
 * read-only modal with the full draft contents — chemicals, source
 * warehouses, targets, water, team — so the operator can verify what
 * was captured without leaving the page. The pencil opens the draft in
 * the plan form (EditDraftDialog) to change it.
 *
 * Listens for the "spray-plan:draft-added" window event so newly
 * created drafts refresh the list without a manual reload.
 *
 * Submit-all calls submit_drafts_for_approval (race-free bulk transition).
 *
 * Plans an approver sent back sit at the top under "Sent back", each with the
 * approver's note, so the planner sees what to change before anything else.
 * Submit all sends them again with the rest.
 */

import { useCallback, useEffect, useState } from "react";
import {
  Loader2,
  Trash2,
  Send,
  AlertTriangle,
  Eye,
  Pencil,
  Undo2,
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  deleteDraftPlan,
  fetchDraftPlan,
  listMyDraftPlans,
  submitDraftsForApproval,
  type DraftPlanDetail,
  type DraftSummary,
} from "@/lib/spray-plan-creator-api";
import { FrappeError } from "@/lib/frappe";
import { Bar, TextSkeleton, firstLoad } from "@/components/Loading";
import { EditDraftDialog } from "@/components/spray-plan/EditDraftDialog";

import { errorText } from "@/lib/errors";
interface Props {
  onToast: (kind: "ok" | "err" | "loading" | "warn", text: string, autoMs?: number) => number;
  onDismiss: (id: number) => void;
}

export function DraftBatchPanel({ onToast, onDismiss }: Props) {
  const [drafts, setDrafts] = useState<DraftSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [detailOpen, setDetailOpen] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detail, setDetail] = useState<DraftPlanDetail | null>(null);
  const [editing, setEditing] = useState<DraftSummary | null>(null);
  // An empty batch is a valid answer, so "has data" is "a response has landed".
  // After that a refresh (a draft added, one removed) keeps the list on screen.
  const [loaded, setLoaded] = useState(false);

  const refresh = useCallback(() => {
    setLoading(true);
    setError(null);
    listMyDraftPlans()
      .then((rows) => {
        setDrafts(rows);
        setLoaded(true);
      })
      .catch((e) => {
        if (e instanceof FrappeError && e.status === 403) {
          setDrafts([]);
          setLoaded(true);
        } else {
          setError(errorText(e));
        }
      })
      .finally(() => setLoading(false));
  }, []);

  const skeleton = firstLoad(loading, loaded);

  useEffect(() => {
    refresh();
    const handler = () => refresh();
    window.addEventListener("spray-plan:draft-added", handler);
    return () => window.removeEventListener("spray-plan:draft-added", handler);
  }, [refresh]);

  const remove = async (name: string, ev?: React.MouseEvent) => {
    ev?.stopPropagation();
    const tid = onToast("loading", `Removing ${name}…`, 0);
    try {
      await deleteDraftPlan(name);
      onDismiss(tid);
      onToast("ok", `${name} removed.`);
      refresh();
    } catch (e) {
      onDismiss(tid);
      onToast("err", errorText(e));
    }
  };

  const openDetail = async (name: string) => {
    setDetail(null);
    setDetailOpen(true);
    setDetailLoading(true);
    try {
      const d = await fetchDraftPlan(name);
      setDetail(d);
    } catch (e) {
      onToast("err", errorText(e));
      setDetailOpen(false);
    } finally {
      setDetailLoading(false);
    }
  };

  const submitAll = async () => {
    if (!drafts.length) return;
    setBusy(true);
    const tid = onToast("loading", `Submitting ${drafts.length} draft(s) for approval…`, 0);
    try {
      const result = await submitDraftsForApproval(drafts.map((d) => d.name));
      onDismiss(tid);
      if (result.skipped.length > 0) {
        onToast(
          "ok",
          `Submitted ${result.submitted.length} · ${result.skipped.length} skipped.`,
          6000,
        );
      } else {
        onToast("ok", `Submitted ${result.submitted.length} for approval.`);
      }
      // Plans that left the draft list now show under "In progress".
      window.dispatchEvent(new Event("spray-plan:submitted"));
      refresh();
    } catch (e) {
      onDismiss(tid);
      onToast("err", errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const sentBack = drafts.filter((d) => d.sent_back);
  const fresh = drafts.filter((d) => !d.sent_back);
  const renderRow = (d: DraftSummary) => (
                <li
                  key={d.name}
                  className="px-3 py-2 hover:bg-muted/30 cursor-pointer transition-colors"
                  onClick={() => openDetail(d.name)}
                  title="Click to view chemicals & sources"
                >
                  <div className="flex items-center gap-3">
                    {/* Greenhouse — the major anchor on the left */}
                    <div className="flex-1 min-w-0">
                      <div className="text-xs font-semibold truncate flex items-center gap-1">
                        {d.has_warnings && (
                          <span
                            title={d.warning_text || "This draft has warnings."}
                            aria-label="Has warnings"
                            className="inline-flex shrink-0"
                          >
                            <AlertTriangle className="h-3 w-3 text-amber-500" />
                          </span>
                        )}
                        <span className="truncate">{d.greenhouse}</span>
                        {d.sent_back && (
                          <span className="shrink-0 rounded-full bg-amber-500/15 px-1.5 py-px text-[0.6rem] font-medium leading-none text-amber-700 dark:text-amber-300">
                            Sent back
                          </span>
                        )}
                      </div>
                      <div className="text-[0.65rem] text-muted-foreground truncate">
                        {d.classification}
                        {d.scheduled_date ? ` · ${d.scheduled_date}` : ""}
                        {d.chemical_count
                          ? ` · ${d.chemical_count} chemical${d.chemical_count === 1 ? "" : "s"}`
                          : ""}
                      </div>
                    </div>
                    {/* Work Order ID — secondary anchor */}
                    <div className="text-[0.65rem] font-mono text-muted-foreground shrink-0 hidden sm:block">
                      {d.name}
                    </div>
                    {/* Quick-view + Delete */}
                    <div className="flex items-center gap-1 shrink-0">
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-6 w-6 text-muted-foreground hover:text-foreground"
                        onClick={(e) => {
                          e.stopPropagation();
                          openDetail(d.name);
                        }}
                        title="View chemicals & sources"
                      >
                        <Eye className="h-3 w-3" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-6 w-6 text-muted-foreground hover:text-foreground"
                        onClick={(e) => {
                          e.stopPropagation();
                          setEditing(d);
                        }}
                        title="Edit this draft"
                        aria-label={`Edit ${d.name}`}
                      >
                        <Pencil className="h-3 w-3" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-6 w-6 text-muted-foreground hover:text-destructive"
                        onClick={(e) => remove(d.name, e)}
                        title="Remove from batch"
                      >
                        <Trash2 className="h-3 w-3" />
                      </Button>
                    </div>
                  </div>
                  {d.has_warnings && d.warning_text && (
                    <div className="mt-1 text-[0.65rem] text-amber-700 dark:text-amber-300">
                      {d.warning_text}
                    </div>
                  )}
                  {d.sent_back && <SentBackNote sb={d.sent_back} onEdit={() => setEditing(d)} />}
                  {d.targets.length > 0 && (
                    <div className="mt-0.5 text-[0.6rem] text-muted-foreground truncate">
                      {d.targets.slice(0, 6).join(", ")}
                      {d.targets.length > 6 && ` · +${d.targets.length - 6}`}
                    </div>
                  )}
                </li>
  );

  return (
    <>
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm flex items-center justify-between gap-3">
            <span>
              Draft batch ({skeleton ? <TextSkeleton width="1.5ch" /> : drafts.length})
            </span>
            {drafts.length > 0 && (
              <Button
                onClick={submitAll}
                disabled={busy}
                size="sm"
                className="h-7"
              >
                {busy ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Send className="h-3 w-3" />
                )}
                Submit all
              </Button>
            )}
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0" aria-busy={loading || undefined}>
          {skeleton && (
            <ul className="divide-y" aria-hidden>
              {["9rem", "7rem"].map((w, i) => (
                <li key={i} className="px-3 py-2" data-skeleton="row">
                  <div className="flex items-center gap-3">
                    <div className="flex-1 min-w-0 flex flex-col gap-1">
                      <TextSkeleton width={w} />
                      <Bar className="h-2.5 w-40" />
                    </div>
                    <Bar className="h-2.5 w-24 hidden sm:block" />
                    <div className="flex items-center gap-1 shrink-0">
                      <Bar className="h-6 w-6" />
                      <Bar className="h-6 w-6" />
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
          {error && (
            <div className="px-4 py-3 text-xs text-destructive flex items-start gap-1">
              <AlertTriangle className="h-3 w-3 mt-[1px]" />
              <span>{error}</span>
            </div>
          )}
          {!skeleton && !loading && !error && drafts.length === 0 && (
            <div className="px-4 py-3 text-xs text-muted-foreground">
              No drafts yet. Build a plan above, click <b>Add to batch</b>,
              and it appears here.
            </div>
          )}
          {!skeleton && !error && drafts.length > 0 && (
            <>
              {sentBack.length > 0 && (
                <section aria-label="Sent back" data-testid="sent-back-section">
                  <div className="flex items-center gap-1.5 border-b px-3 pb-1 pt-2 text-[0.65rem] font-medium uppercase tracking-wide text-amber-700 dark:text-amber-300">
                    <Undo2 className="h-3 w-3" /> Sent back · {sentBack.length}
                  </div>
                  <ul className="divide-y">{sentBack.map(renderRow)}</ul>
                </section>
              )}
              {fresh.length > 0 && (
                <section aria-label="Drafts">
                  {sentBack.length > 0 && (
                    <div className="border-y px-3 pb-1 pt-2 text-[0.65rem] font-medium uppercase tracking-wide text-muted-foreground">
                      Drafts · {fresh.length}
                    </div>
                  )}
                  <ul className="divide-y">{fresh.map(renderRow)}</ul>
                </section>
              )}
            </>
          )}
        </CardContent>
      </Card>

      <EditDraftDialog
        name={editing?.name ?? null}
        sentBack={editing?.sent_back}
        onClose={() => setEditing(null)}
        onSaved={() => setEditing(null)}
        onToast={onToast}
      />

      <Dialog open={detailOpen} onOpenChange={setDetailOpen}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle className="text-sm">
              {detail ? detail.custom_greenhouse : "Draft details"}
            </DialogTitle>
            <DialogDescription className="text-xs">
              {detail ? (
                <span className="font-mono">{detail.name}</span>
              ) : detailLoading ? (
                <TextSkeleton width="8rem" />
              ) : null}
            </DialogDescription>
          </DialogHeader>
          {detailLoading && (
            // The detail's own field grid, labels real, values pulsing.
            <div className="space-y-3 text-xs" aria-busy="true">
              <div className="grid grid-cols-2 gap-x-4 gap-y-1">
                {["Classification", "Spray type", "Scope", "Scope details", "Kit", "Spray team", "Scheduled", "Cost center", "Water", "Area"].map(
                  (l) => (
                    <div key={l}>
                      <div className="text-[0.65rem] uppercase tracking-wide text-muted-foreground">{l}</div>
                      <TextSkeleton width="7rem" />
                    </div>
                  ),
                )}
              </div>
            </div>
          )}
          {!detailLoading && detail && (
            <div className="space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-x-4 gap-y-1">
                <Field label="Classification" value={detail.custom_classification} />
                <Field
                  label="Spray type"
                  value={detail.custom_spray_type || "—"}
                />
                <Field label="Scope" value={detail.custom_scope || "—"} />
                <Field
                  label="Scope details"
                  value={detail.custom_scope_details || "—"}
                />
                <Field label="Kit" value={detail.custom_kit || "—"} />
                <Field
                  label="Spray team"
                  value={detail.custom_spray_team || "—"}
                />
                <Field
                  label="Scheduled"
                  value={detail.custom_scheduled_application_time || "—"}
                />
                <Field
                  label="Cost center"
                  value={detail.custom_cost_center || "—"}
                />
                <Field
                  label="Water"
                  value={
                    detail.custom_water_volume
                      ? `${detail.custom_water_volume} L · pH ${
                          detail.custom_water_ph ?? "—"
                        } · hardness ${detail.custom_water_hardness ?? "—"}`
                      : "—"
                  }
                />
                <Field
                  label="Area"
                  value={detail.custom_area ? `${detail.custom_area} ha` : "—"}
                />
              </div>

              {detail.custom_targets.length > 0 && (
                <div>
                  <div className="text-[0.65rem] uppercase tracking-wide text-muted-foreground mb-0.5">
                    Targets
                  </div>
                  <div className="text-xs">{detail.custom_targets.join(", ")}</div>
                </div>
              )}

              {detail.custom_preventive_reason && (
                <div>
                  <div className="text-[0.65rem] uppercase tracking-wide text-muted-foreground mb-0.5">
                    Preventive reason
                  </div>
                  <div className="text-xs whitespace-pre-wrap">
                    {detail.custom_preventive_reason}
                  </div>
                </div>
              )}

              <div>
                <div className="text-[0.65rem] uppercase tracking-wide text-muted-foreground mb-1">
                  Chemicals
                </div>
                {detail.chemicals.length === 0 ? (
                  <div className="text-xs text-muted-foreground">No chemicals.</div>
                ) : (
                  <table className="w-full text-xs border-collapse">
                    <thead>
                      <tr className="border-b">
                        <th className="text-left font-medium py-1 pr-2">Chemical</th>
                        <th className="text-right font-medium py-1 pr-2 tabular-nums">
                          Qty
                        </th>
                        <th className="text-left font-medium py-1 pr-2">UOM</th>
                        <th className="text-left font-medium py-1">Source</th>
                      </tr>
                    </thead>
                    <tbody>
                      {detail.chemicals.map((c, i) => (
                        <tr
                          key={`${c.item_code}-${i}`}
                          className="border-b last:border-b-0"
                        >
                          <td className="py-1 pr-2">
                            {c.item_name || c.item_code}
                          </td>
                          <td className="py-1 pr-2 text-right tabular-nums">
                            {c.application_rate ?? "—"}
                          </td>
                          <td className="py-1 pr-2">{c.stock_uom || "—"}</td>
                          <td className="py-1 text-muted-foreground">
                            {c.source_warehouse || "—"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>

              {detail.custom_spray_plan_team_members.length > 0 && (
                <div>
                  <div className="text-[0.65rem] uppercase tracking-wide text-muted-foreground mb-1">
                    Team
                  </div>
                  <ul className="text-xs space-y-0.5">
                    {detail.custom_spray_plan_team_members.map((m, i) => (
                      <li key={`${m.employee}-${i}`}>
                        {m.employee_name || m.employee} —{" "}
                        <span className="text-muted-foreground">{m.role}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-[0.65rem] uppercase tracking-wide text-muted-foreground">
        {label}
      </div>
      <div className="text-xs">{value}</div>
    </div>
  );
}

/** The approver's note on a plan they returned: who, when, and what to change. */
function SentBackNote({ sb, onEdit }: { sb: NonNullable<DraftSummary["sent_back"]>; onEdit: () => void }) {
  const when = sb.on ? sb.on.slice(0, 16).replace("T", " ") : null;
  return (
    <div
      className="mt-1.5 rounded-md bg-amber-500/10 px-2 py-1.5 text-[0.7rem]"
      data-testid="sent-back-note"
    >
      <div className="text-[0.62rem] font-medium text-amber-800 dark:text-amber-200">
        {sb.by_name || sb.by}
        {when ? ` · ${when}` : ""}
      </div>
      <div className="whitespace-pre-wrap text-foreground">{sb.note}</div>
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="mt-1.5 h-6 px-2 text-[0.7rem]"
        onClick={(e) => {
          e.stopPropagation();
          onEdit();
        }}
      >
        <Pencil className="h-3 w-3" /> Edit plan
      </Button>
    </div>
  );
}
