import { Fragment, useEffect, useMemo, useRef, useState } from "react";

import { PlaceMultiPicker } from "@/components/PlaceMultiPicker";
import { IssueListPdfButton } from "@/components/store/IssueListPdfButton";
import { EMPTY_PLACE_SET, encodeNames, type PlaceSet } from "@/lib/places";
import { SearchInput } from "@/components/SearchInput";
import { TransferBatchPanel } from "@/components/store/TransferBatchPanel";
import { ZeroValuedList } from "@/components/store/ZeroValuedList";
import {
  Truck,
  RefreshCw,
  Fingerprint,
  CheckCircle2,
  XCircle,
  Loader2,
  ChevronDown,
  ChevronRight,
  UserPlus,
  Search,
  FileText,
} from "lucide-react";
import { PageHeader } from "@/components/PageHeader";
import { HEADER_PILL, HeaderIconButton } from "@/components/header-controls";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { AlertTriangle, CircleCheck } from "lucide-react";
import { Progress } from "@/components/ui/progress";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { DateRangePicker } from "@/components/DateRangePicker";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import {
  beginBiometricSubmit,
  bulkAssignEmployee,
  fetchDraftTransfers,
  fetchSubmissionGating,
  fetchTransferStockGate,
  stockShortReason,
  unvaluedMessage,
  type TransferStockGate,
  fetchTransferItems,
  searchEmployees,
  submitWithBiometric,
  submitWithoutBiometric,
  type BiometricSubmitResp,
  type BulkAssignResp,
  type EmployeeHit,
  type TransferItem,
  type TransferRow,
} from "@/lib/store-keeper-api";
import { SprayTicketDialog } from "@/components/spray-plan/SprayTicketDialog";
import { PlannedChemicalsPanel } from "@/components/PlannedChemicalsPanel";
import { cn } from "@/lib/utils";
import { Pager, pageSlice } from "@/components/Pager";

import { errorText } from "@/lib/errors";

function fmt(n: number): string {
  return n.toLocaleString(undefined, { maximumFractionDigits: 2 });
}

/** Transfers per request. Each one takes ~1.5 s to post on live and up to ~25 s
 *  when the ledger is busy; thirty in one request ran past the server's timeout
 *  and lost all of them. Five keeps every request well inside it. */
const SUBMIT_CHUNK = 5;
/** Drafts shown per page; selection and select-all still span every draft. */
const TRANSFERS_PAGE_SIZE = 25;

export function SprayPlanTransfers({ initialCrop }: { initialCrop?: string } = {}) {
  const [rows, setRows] = useState<TransferRow[]>([]);
  const [farms, setFarms] = useState<string[]>([]);
  const [places, setPlaces] = useState<PlaceSet>(EMPTY_PLACE_SET);
  const [fromDate, setFromDate] = useState<string>("");
  const [toDate, setToDate] = useState<string>("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [submitting, setSubmitting] = useState(false);
  /** How far a bulk submit has got, so a long run reads as moving, not hung. */
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  /** Every entry in the current/last bulk submit, in order, so pending ones show too. */
  const [runNames, setRunNames] = useState<string[]>([]);
  const [result, setResult] = useState<BiometricSubmitResp | null>(null);
  const [allowManual, setAllowManual] = useState(false);
  const [confirmManual, setConfirmManual] = useState(false);
  const [ticketWo, setTicketWo] = useState<string | null>(null);

  // Per-row chemical expansion — fetched on demand the first time a row
  // is opened, cached in this map so subsequent opens are instant.
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [itemsByName, setItemsByName] = useState<
    Record<string, TransferItem[] | "loading" | "error">
  >({});

  // Bulk-assign employee picker state.
  const [empQuery, setEmpQuery] = useState("");
  const [empHits, setEmpHits] = useState<EmployeeHit[]>([]);
  const [empOpen, setEmpOpen] = useState(false);
  const [empPicked, setEmpPicked] = useState<EmployeeHit | null>(null);
  const [assigning, setAssigning] = useState(false);
  const [assignResult, setAssignResult] = useState<BulkAssignResp | null>(null);
  const empSearchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  /** Short transfers, from the real ledger. Only the SELECTED transfers (in
   *  click order) hold stock; the rest are judged as if added next. Re-read
   *  whenever the selection changes, on load, after each chunk and after batch
   *  changes - never remembered. */
  const [gate, setGate] = useState<Record<string, TransferStockGate>>({});
  const selectedRef = useRef<Set<string>>(selected);
  selectedRef.current = selected;
  const gateReq = useRef(0);
  const refreshGate = () => {
    const req = ++gateReq.current;
    const sent = Array.from(selectedRef.current);
    return fetchTransferStockGate(undefined, sent)
      .then((g) => {
        if (req !== gateReq.current) return; // a newer answer is on its way
        setGate(g);
        // A selected transfer that has gone short (stock moved) is dropped.
        setSelected((prev) => {
          let changed = false;
          const next = new Set<string>();
          prev.forEach((n) => {
            if (g[n]?.ok === false) changed = true;
            else next.add(n);
          });
          return changed ? next : prev;
        });
      })
      .catch(() => {
        /* the server still refuses a short transfer; the page just can't pre-warn */
      });
  };
  const isShort = (name: string) => gate[name]?.ok === false;
  const [skippedShort, setSkippedShort] = useState(0);

  // Selection changed: re-judge everything, after the clicking settles.
  useEffect(() => {
    const t = setTimeout(() => void refreshGate(), 250);
    return () => clearTimeout(t);
  }, [selected]);

  const load = () => {
    refreshGate();
    setLoading(true);
    setError(null);
    fetchDraftTransfers({
      from_date: fromDate || undefined,
      to_date: toDate || undefined,
      crop: initialCrop || undefined,
    })
      .then((r) => {
        setRows(r.rows);
        setFarms(r.farms);
        setAllowManual(!!r.allow_submit_without_biometric);
        // Drop selections that no longer exist — and any that have become
        // unsendable since. Both are read off the rows that just arrived, so a
        // draft cannot stay ticked for a problem it no longer has, and cannot
        // stay stuck once the batch is fixed: the next load simply says
        // `blocked: false` and the checkbox is live again.
        setSelected((prev) => {
          const selectable = new Set(
            r.rows.filter((x) => !x.blocked).map((x) => x.name),
          );
          const next = new Set<string>();
          prev.forEach((n) => selectable.has(n) && next.add(n));
          return next;
        });
      })
      .catch((e) => setError(errorText(e, "Failed to load drafts")))
      .finally(() => setLoading(false));
  };

  // Re-fetch on date-range change. (Farm filter is client-side because
  // the cost is tiny once the rows are in memory.)
  useEffect(load, [fromDate, toDate]);

  // Keep the biometric-gating flag live without a page reload: a GM can
  // toggle "submit without biometric" at any time, and the store keeper
  // should see the manual-submit control appear/disappear on its own. Poll
  // a tiny dedicated endpoint (not the full draft list, so selections and
  // rows are never disturbed) every 30s and whenever the tab regains focus.
  useEffect(() => {
    let alive = true;
    const refresh = () => {
      fetchSubmissionGating()
        .then((g) => {
          if (alive) setAllowManual(!!g.allow_submit_without_biometric);
        })
        .catch(() => {
          /* transient — keep the last known value */
        });
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    const id = window.setInterval(refresh, 30_000);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", refresh);
    return () => {
      alive = false;
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", refresh);
    };
  }, []);

  // Debounced employee search: type → wait 200ms → query backend.
  useEffect(() => {
    if (!empOpen) return;
    if (empSearchTimer.current) clearTimeout(empSearchTimer.current);
    empSearchTimer.current = setTimeout(() => {
      searchEmployees(empQuery)
        .then(setEmpHits)
        .catch(() => setEmpHits([]));
    }, 200);
    return () => {
      if (empSearchTimer.current) clearTimeout(empSearchTimer.current);
    };
  }, [empQuery, empOpen]);

  const toggleExpand = async (name: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      next.has(name) ? next.delete(name) : next.add(name);
      return next;
    });
    if (itemsByName[name] && itemsByName[name] !== "error") return;
    setItemsByName((prev) => ({ ...prev, [name]: "loading" }));
    try {
      const items = await fetchTransferItems(name);
      setItemsByName((prev) => ({ ...prev, [name]: items }));
    } catch {
      setItemsByName((prev) => ({ ...prev, [name]: "error" }));
    }
  };

  const onAssign = async () => {
    if (!empPicked || selected.size === 0) return;
    setAssigning(true);
    setAssignResult(null);
    try {
      const r = await bulkAssignEmployee(
        Array.from(selected),
        empPicked.employee,
      );
      setAssignResult(r);
      load(); // refresh rows so employee column updates
    } catch (e: any) {
      setError(errorText(e, "Bulk assign failed"));
    } finally {
      setAssigning(false);
    }
  };

  const visibleRows = useMemo(() => {
    if (!places.farms.length) return rows;
    return rows.filter((r) => places.farms.includes(r.farm || ""));
  }, [rows, places]);

  // The list is already in memory (selection, select-all and the stock gate all
  // work across every draft), so it is paged for display only.
  const [page, setPage] = useState(1);
  useEffect(() => setPage(1), [places, fromDate, toDate]);
  const pageRows = useMemo(
    () => pageSlice(visibleRows, page, TRANSFERS_PAGE_SIZE),
    [visibleRows, page],
  );

  const allSelectedHere = useMemo(
    () =>
      visibleRows.length > 0 &&
      visibleRows
        .filter((r) => !r.blocked && gate[r.name]?.ok !== false)
        .every((r) => selected.has(r.name)) &&
      visibleRows.some((r) => !r.blocked && gate[r.name]?.ok !== false),
    [visibleRows, selected, gate],
  );

  const toggleAll = async () => {
    if (allSelectedHere) {
      setSelected((prev) => {
        const next = new Set(prev);
        visibleRows.forEach((r) => next.delete(r.name));
        return next;
      });
      setSkippedShort(0);
      return;
    }
    // Queue order (plan date, creation, name), added one by one after what is
    // already selected; the gate drops any that would not fit.
    const rank = (n: string) => gate[n]?.queue ?? Number.MAX_SAFE_INTEGER;
    const candidates = visibleRows
      .filter((r) => !r.blocked && !selected.has(r.name))
      .map((r) => r.name)
      .sort((x, y) => rank(x) - rank(y));
    let fits: Record<string, TransferStockGate> = gate;
    try {
      fits = await fetchTransferStockGate(undefined, [...selected, ...candidates]);
    } catch {
      /* fall back to the current gate; the server re-checks on submit */
    }
    const add = candidates.filter((n) => fits[n]?.ok !== false);
    setSkippedShort(candidates.length - add.length);
    setSelected((prev) => {
      const next = new Set(prev);
      add.forEach((n) => next.add(n));
      return next;
    });
  };

  const toggleOne = (name: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else if (!rows.find((r) => r.name === name)?.blocked && !isShort(name)) next.add(name);
      return next;
    });
  };

  // Pre-flight check: every selected row must have exactly one
  // ``custom_employee_data`` row, and they must all be the same
  // employee — one scan, one identity. Surface the issue up-front
  // instead of letting the backend reject every row one-by-one.
  const employeeCheck = useMemo(() => {
    const issues: string[] = [];
    const empSet = new Set<string>();
    let empName = "";
    for (const name of selected) {
      const row = rows.find((r) => r.name === name);
      if (!row) continue;
      if (!row.employees.length) {
        issues.push(`${name}: no employee assigned`);
        continue;
      }
      if (row.employees.length > 1) {
        issues.push(`${name}: ${row.employees.length} employees assigned`);
        continue;
      }
      const e = row.employees[0];
      empSet.add(e.employee);
      empName = e.employee_name;
    }
    if (empSet.size > 1) {
      issues.push(
        `Selected entries belong to ${empSet.size} different employees — pick a set assigned to one person.`,
      );
    }
    return {
      issues,
      employee: empSet.size === 1 ? Array.from(empSet)[0] : "",
      employeeName: empSet.size === 1 ? empName : "",
    };
  }, [selected, rows]);

  const canSubmit =
    selected.size > 0 && !submitting && !employeeCheck.issues.length;

  /**
   * Submit the selection a few transfers at a time, committing as it goes.
   *
   * Each chunk is its own request, so none runs into the server's timeout, the
   * button can say how far it has got, and a transfer that fails stops only
   * itself. Results are merged into one summary as they arrive; a chunk that
   * fails outright (network, expired run) marks its transfers failed and the
   * rest carry on.
   */
  const runSubmit = async (
    names: string[],
    send: (chunk: string[]) => Promise<BiometricSubmitResp>,
    method: BiometricSubmitResp["method"],
    scanned?: BiometricSubmitResp["scanned"],
  ) => {
    const merged: BiometricSubmitResp = { ok: 0, failed: 0, results: [], method, scanned };
    setProgress({ done: 0, total: names.length });
    setRunNames(names);
    for (let i = 0; i < names.length; i += SUBMIT_CHUNK) {
      const chunk = names.slice(i, i + SUBMIT_CHUNK);
      try {
        const r = await send(chunk);
        // Trust the database, not the flag: a row counts as submitted only when
        // the server read back docstatus 1 for it.
        const checked = r.results.map((x) =>
          x.ok && x.docstatus !== 1
            ? { ...x, ok: false, error: x.error ?? "Not confirmed as submitted by the server." }
            : x,
        );
        // A chunk that returned nothing for a name still owes us an answer.
        for (const name of chunk) {
          if (!checked.some((x) => x.name === name)) {
            checked.push({ name, ok: false, error: "No result returned for this entry.", docstatus: null });
          }
        }
        merged.ok += checked.filter((x) => x.ok).length;
        merged.failed += checked.filter((x) => !x.ok).length;
        merged.results.push(...checked);
        merged.scanned = merged.scanned ?? r.scanned;
      } catch (e: any) {
        const why = errorText(e, "Submit failed");
        merged.failed += chunk.length;
        merged.results.push(...chunk.map((name) => ({ name, ok: false, error: why })));
      }
      setProgress({ done: Math.min(i + chunk.length, names.length), total: names.length });
      setResult({ ...merged, results: [...merged.results] });
      // What this chunk took changes what is left for the rest.
      await refreshGate();
    }
    // Drop submitted rows so a second click doesn't re-submit.
    if (merged.ok > 0) {
      setSelected((prev) => {
        const next = new Set(prev);
        for (const item of merged.results) if (item.ok) next.delete(item.name);
        return next;
      });
      load();
    }
  };

  const onSubmit = async () => {
    if (!canSubmit) return;
    setSubmitting(true);
    setResult(null);
    setError(null);
    try {
      const names = Array.from(selected);
      // The scan is checked once, here; the chunks quote the run it opens.
      const begun = await beginBiometricSubmit(names);
      await runSubmit(
        names,
        (chunk) => submitWithBiometric(chunk, begun.run),
        "biometric",
        begun.scanned,
      );
    } catch (e: any) {
      setError(errorText(e, "Submit failed"));
    } finally {
      setSubmitting(false);
      setProgress(null);
    }
  };

  const onSubmitManual = async () => {
    setConfirmManual(false);
    if (selected.size === 0 || submitting) return;
    setSubmitting(true);
    setResult(null);
    setError(null);
    try {
      await runSubmit(Array.from(selected), submitWithoutBiometric, "manual");
    } catch (e: any) {
      setError(errorText(e, "Submit failed"));
    } finally {
      setSubmitting(false);
      setProgress(null);
    }
  };

  return (
    <div className="flex flex-col min-h-svh">
      <PageHeader
        title="Spray Plan Transfers"
        eyebrow="Material Transfer for Manufacture · biometric-authorised bulk submit"
      >
        <div className="flex flex-wrap items-center gap-2">
            <PlaceMultiPicker
              farms={farms}
              label="Transfers farm"
              value={places}
              onChange={setPlaces}
            />
            <IssueListPdfButton />
            <HeaderIconButton
              onClick={load}
              disabled={loading || submitting}
              title="Reload"
            >
              <RefreshCw
                className={cn("h-4 w-4", loading && "animate-spin")}
              />
            </HeaderIconButton>
            <DateRangePicker
              label="Transfers date range"
              value={{ from: fromDate, to: toDate }}
              onChange={(r) => {
                setFromDate(r.from);
                setToDate(r.to);
              }}
            />
          </div>
      </PageHeader>

      {/* Action row — bulk-assign + biometric submit live together so the
          store keeper can see the whole flow in one place. */}
      <div className="flex flex-wrap items-end gap-2 border-t pt-3 px-4 md:px-6">
          <div className="flex flex-col gap-1 min-w-72">
            <Label htmlFor="spt-emp">Bulk-assign employee</Label>
            <Popover open={empOpen} onOpenChange={setEmpOpen}>
              <PopoverTrigger asChild>
                <Button
                  id="spt-emp"
                  type="button"
                  variant="outline"
                  className="h-9 justify-between gap-2 font-normal"
                >
                  {empPicked ? (
                    <span className="flex items-center gap-2">
                      <span className="font-medium">
                        {empPicked.employee_name}
                      </span>
                      <span className="text-[0.7rem] text-muted-foreground font-mono">
                        {empPicked.employee}
                      </span>
                    </span>
                  ) : (
                    <span className="text-muted-foreground">
                      Search employee…
                    </span>
                  )}
                  <ChevronDown className="h-3.5 w-3.5 opacity-60" />
                </Button>
              </PopoverTrigger>
              <PopoverContent className="w-80 p-2">
                <SearchInput size="md"
                    autoFocus
                    placeholder="Type id, name or designation…"
                    value={empQuery}
                    onChange={setEmpQuery} />
                <ul className="flex flex-col gap-0.5 max-h-72 overflow-y-auto">
                  {empHits.map((e) => (
                    <li key={e.employee}>
                      <button
                        type="button"
                        className="w-full text-left rounded-md px-2 py-1.5 hover:bg-muted text-sm flex flex-col"
                        onClick={() => {
                          setEmpPicked(e);
                          setEmpOpen(false);
                        }}
                      >
                        <span className="font-medium">
                          {e.employee_name}
                        </span>
                        <span className="text-[0.65rem] text-muted-foreground font-mono">
                          {e.employee}
                          {e.designation ? ` · ${e.designation}` : ""}
                        </span>
                      </button>
                    </li>
                  ))}
                  {!empHits.length && (
                    <li className="text-xs text-muted-foreground px-2 py-3 text-center">
                      No matches.
                    </li>
                  )}
                </ul>
              </PopoverContent>
            </Popover>
          </div>
          <Button
            variant="secondary"
            size="sm"
            onClick={onAssign}
            className="h-9 gap-2"
            disabled={
              !empPicked || selected.size === 0 || assigning || submitting
            }
          >
            {assigning ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <UserPlus className="h-3.5 w-3.5" />
            )}
            Assign to {selected.size || "selected"}
          </Button>
          <div className="flex-1" />
          <Button
            variant="default"
            size="sm"
            onClick={onSubmit}
            className="h-9 gap-2"
            disabled={!canSubmit}
          >
            {submitting ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Fingerprint className="h-3.5 w-3.5" />
            )}
            {progress
              ? `Submitting ${progress.done} of ${progress.total}…`
              : `Submit ${selected.size > 0 ? `(${selected.size})` : "selected"} with biometric`}
          </Button>
          {allowManual && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => setConfirmManual(true)}
              className="h-9 gap-2"
              disabled={selected.size === 0 || submitting}
              title="Submit without a biometric scan (recorded against you)"
            >
              Submit {selected.size > 0 ? `(${selected.size})` : "selected"} without biometric
            </Button>
          )}
        </div>

      {error && (
        <div className="text-xs text-destructive px-4 md:px-6">{error}</div>
      )}

      {Object.values(gate).some((g) => !g.ok) && (
        <div className="text-xs text-destructive px-4 md:px-6" data-testid="stock-gate-summary">
          {Object.values(gate).filter((g) => !g.ok).length} transfer
          {Object.values(gate).filter((g) => !g.ok).length === 1 ? "" : "s"} cannot be selected —
          not enough stock, or a batch with no valuation rate.
          {skippedShort > 0 &&
            ` Select all skipped ${skippedShort} that would not fit.`}
        </div>
      )}

      <ZeroValuedList />

      <div className="flex-1 px-4 md:px-6 py-4 md:py-6 flex flex-col gap-4">
        {/* Pre-flight panel */}
        {selected.size > 0 && (
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm flex items-center gap-2">
                <Fingerprint className="h-4 w-4" />
                Ready to scan
              </CardTitle>
              <CardDescription>
                {employeeCheck.employee ? (
                  <>
                    All {selected.size} selected
                    {selected.size === 1 ? " entry is" : " entries are"}{" "}
                    assigned to{" "}
                    <strong>{employeeCheck.employeeName}</strong>. Place
                    their finger on the biometric reader, then click{" "}
                    <em>Submit with biometric</em>.
                  </>
                ) : (
                  <>Resolve the issues below before submitting.</>
                )}
              </CardDescription>
            </CardHeader>
            {employeeCheck.issues.length > 0 && (
              <CardContent className="pt-0">
                <ul className="text-xs text-destructive list-disc pl-5 space-y-0.5">
                  {employeeCheck.issues.map((m) => (
                    <li key={m}>{m}</li>
                  ))}
                </ul>
              </CardContent>
            )}
          </Card>
        )}

        {/* Bulk-assign result */}
        {assignResult && (
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm flex items-center gap-2">
                <UserPlus className="h-4 w-4" />
                {assignResult.ok} assigned · {assignResult.failed} failed
              </CardTitle>
              <CardDescription>
                <strong>{assignResult.employee.employee_name}</strong>{" "}
                ({assignResult.employee.name}) is now the assigned
                employee on every successful row. Run a biometric scan
                next.
              </CardDescription>
            </CardHeader>
            {assignResult.failed > 0 && (
              <CardContent className="pt-0">
                <ul className="text-xs space-y-1">
                  {assignResult.results
                    .filter((r) => !r.ok)
                    .map((r) => (
                      <li key={r.name}>
                        <span className="font-mono">{r.name}</span> —{" "}
                        <span className="text-destructive">{r.error}</span>
                      </li>
                    ))}
                </ul>
              </CardContent>
            )}
          </Card>
        )}

        {/* Submit progress + result */}
        {(result || progress) && (
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm flex items-center gap-2">
                {progress ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : result && result.failed > 0 ? (
                  <XCircle className="h-4 w-4 text-destructive" />
                ) : (
                  <CheckCircle2 className="h-4 w-4 text-[var(--sd-data-green,#16a34a)]" />
                )}
                {result?.ok ?? 0} of {runNames.length} submitted · {result?.failed ?? 0} failed
                {progress ? ` · ${runNames.length - progress.done} pending` : ""}
              </CardTitle>
              <CardDescription>
                {!result || result.method === "manual" || !result.scanned ? (
                  <>
                    {result || !progress
                      ? "Submitted without biometric — recorded against your user."
                      : "Submitting…"}
                  </>
                ) : (
                  <>
                    Scanned: <strong>{result.scanned.employee_name}</strong>{" "}
                    ({result.scanned.employee})
                  </>
                )}
              </CardDescription>
              {progress && (
                <Progress
                  className="mt-2"
                  value={
                    progress.total
                      ? Math.round((progress.done / progress.total) * 100)
                      : 0
                  }
                />
              )}
            </CardHeader>
            <CardContent className="pt-0">
              <ul className="text-xs space-y-1 max-h-64 overflow-y-auto">
                {runNames.map((n) => {
                  const r = result?.results.find((x) => x.name === n);
                  return (
                    <li key={n} className="flex items-start gap-2">
                      {!r ? (
                        <Loader2 className="mt-0.5 h-3 w-3 shrink-0 text-muted-foreground" />
                      ) : r.ok ? (
                        <CheckCircle2 className="mt-0.5 h-3 w-3 shrink-0 text-[var(--sd-data-green,#16a34a)]" />
                      ) : (
                        <XCircle className="mt-0.5 h-3 w-3 shrink-0 text-destructive" />
                      )}
                      <span className="font-mono">{n}</span>
                      <span className="text-muted-foreground">
                        {!r ? "pending" : r.ok ? "submitted" : "failed"}
                      </span>
                      {r && !r.ok && r.error && (
                        <span className="text-destructive">— {r.error}</span>
                      )}
                    </li>
                  );
                })}
              </ul>
            </CardContent>
          </Card>
        )}

        <Card>
          <CardHeader className="pb-1">
            <CardTitle className="flex items-center gap-2 text-base">
              <Truck className="h-4 w-4" />
              Draft transfers
            </CardTitle>
            <CardDescription>
              {visibleRows.length} draft
              {visibleRows.length === 1 ? "" : "s"} ·{" "}
              {places.farms.length ? places.farms.join(", ") : "all farms"}
              {selected.size > 0 ? ` · ${selected.size} selected` : ""}
            </CardDescription>
          </CardHeader>
          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="text-[0.7rem] uppercase tracking-wide text-muted-foreground border-b">
                  <tr>
                    <th className="px-3 py-2 text-left w-10">
                      <Checkbox
                        checked={allSelectedHere}
                        onCheckedChange={toggleAll}
                        aria-label="Select all visible"
                      />
                    </th>
                    <th className="px-2 py-2 w-7"></th>
                    <th className="text-left px-3 py-2">Stock Entry</th>
                    <th className="text-left px-3 py-2">Date</th>
                    <th className="text-left px-3 py-2">Farm</th>
                    <th className="text-left px-3 py-2">Work Order</th>
                    <th className="text-left px-3 py-2">From → To</th>
                    <th className="text-left px-3 py-2">Employee</th>
                    <th className="text-right px-3 py-2">Items</th>
                    <th className="text-right px-3 py-2">Qty</th>
                  </tr>
                </thead>
                <tbody>
                  {pageRows.map((r) => {
                    const isSel = selected.has(r.name);
                    const isOpen = expanded.has(r.name);
                    // Read straight off the row the server just sent. Nothing
                    // here is remembered between loads, which is what keeps a
                    // fixed draft from staying disabled.
                    const blocked = r.blocked;
                    const emp = r.employees[0];
                    const itemsState = itemsByName[r.name];
                    return (
                      <Fragment key={r.name}>
                        <tr
                          className={cn(
                            "border-b last:border-0 hover:bg-muted/40 cursor-pointer",
                            isSel && "bg-primary/5",
                            (blocked || isShort(r.name)) && "bg-destructive/5",
                          )}
                          onClick={() => toggleOne(r.name)}
                        >
                          <td className="px-3 py-2">
                            <Checkbox
                              checked={isSel}
                              disabled={blocked || isShort(r.name)}
                              onCheckedChange={() => toggleOne(r.name)}
                              onClick={(e) => e.stopPropagation()}
                              title={
                                isShort(r.name)
                                  ? `Not enough stock — ${stockShortReason(gate[r.name])}`
                                  : blocked
                                    ? "An expired batch on this transfer — open it and choose another"
                                    : undefined
                              }
                            />
                          </td>
                          <td
                            className="px-2 py-2 text-muted-foreground"
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleExpand(r.name);
                            }}
                            title={isOpen ? "Hide chemicals" : "Show chemicals"}
                          >
                            {isOpen ? (
                              <ChevronDown className="h-3.5 w-3.5" />
                            ) : (
                              <ChevronRight className="h-3.5 w-3.5" />
                            )}
                          </td>
                          <td className="px-3 py-2 font-mono text-[0.7rem]">
                            {blocked && (
                              <span
                                className="mr-1.5 inline-flex items-center align-middle text-destructive"
                                title={`${r.expired_batches} row${r.expired_batches === 1 ? "" : "s"} name a batch that has expired — open this transfer and choose another`}
                                aria-label="Expired batch"
                              >
                                <AlertTriangle className="h-3.5 w-3.5" />
                              </span>
                            )}
                            {r.name}
                            {isShort(r.name) && gate[r.name].shorts.some((x) => x.reason === "unvalued") && (
                              <div
                                className="mt-1 mr-1 inline-flex items-center gap-1 rounded-full border border-destructive/40 px-2 py-0.5 text-[0.65rem] font-sans font-medium text-destructive"
                                title={stockShortReason(gate[r.name])}
                                data-testid="unvalued-batch"
                              >
                                <AlertTriangle className="h-3 w-3" />
                                No valuation rate
                              </div>
                            )}
                            {isShort(r.name) && gate[r.name].shorts.some((x) => x.reason !== "unvalued") && (
                              <div
                                className="mt-1 inline-flex items-center gap-1 rounded-full border border-destructive/40 px-2 py-0.5 text-[0.65rem] font-sans font-medium text-destructive"
                                title={stockShortReason(gate[r.name])}
                                data-testid="not-enough-stock"
                              >
                                <AlertTriangle className="h-3 w-3" />
                                Not enough stock
                              </div>
                            )}
                          </td>
                          <td className="px-3 py-2 tabular-nums">
                            {r.posting_date}
                          </td>
                          <td className="px-3 py-2">
                            <Badge variant="outline" className="text-[0.65rem]">
                              {r.farm || "—"}
                            </Badge>
                          </td>
                          <td className="px-3 py-2 font-mono text-[0.7rem] text-muted-foreground">
                            <div className="flex items-center gap-1.5">
                              <span className="inline-flex items-center gap-1">
                                {r.allocated ? (
                                  <CircleCheck
                                    className="h-3.5 w-3.5 text-[var(--sd-data-green)]"
                                    aria-label="Stock allocated"
                                    data-testid="stock-allocated"
                                  >
                                    <title>Stock allocated: the plan set aside a batch for every chemical</title>
                                  </CircleCheck>
                                ) : null}
                                {r.work_order}
                              </span>
                              {r.work_order && (
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  className="h-6 gap-1 rounded-full px-2 font-sans text-[0.65rem]"
                                  title="Preview the spray ticket"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setTicketWo(r.work_order);
                                  }}
                                >
                                  <FileText className="h-3 w-3" />
                                  Preview
                                </Button>
                              )}
                            </div>
                          </td>
                          <td className="px-3 py-2 text-[0.7rem] text-muted-foreground">
                            <div className="truncate max-w-56">
                              {r.from_warehouse}
                            </div>
                            <div className="truncate max-w-56">
                              → {r.to_warehouse}
                            </div>
                          </td>
                          <td className="px-3 py-2">
                            {emp ? (
                              <div className="flex flex-col">
                                <span className="text-xs font-medium">
                                  {emp.employee_name}
                                </span>
                                <span className="text-[0.65rem] text-muted-foreground font-mono">
                                  {emp.employee}
                                </span>
                              </div>
                            ) : (
                              <span className="text-[0.7rem] text-destructive">
                                none
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-2 text-right tabular-nums">
                            {r.item_count}
                          </td>
                          <td className="px-3 py-2 text-right tabular-nums font-medium">
                            {fmt(r.total_qty)}
                          </td>
                        </tr>
                        {isOpen && (
                          <tr className="border-b last:border-0 bg-muted/30">
                            <td colSpan={10} className="px-6 py-3">
                              {/* One table, not two. The chemicals and the
                                  batch they will be issued from are the same
                                  list; showing them apart meant reading a row
                                  here and finding it again by name below. The
                                  batch sits beside the store it goes to, which
                                  is the pair the storesman is checking. */}
                              {isShort(r.name) && (
                                <ul className="mb-3 space-y-1 text-xs text-destructive" data-testid="short-lines">
                                  {gate[r.name].shorts.map((s, i) => (
                                    s.reason === "unvalued" ? (
                                    <li key={i}>{unvaluedMessage(s.item_code, s.batch_no ?? "", s.warehouse)}</li>
                                    ) : (
                                    <li key={i}>
                                      <span className="font-medium">{s.item_code}</span>
                                      {s.batch_no ? ` batch ${s.batch_no}` : ""} in {s.warehouse}: needs{" "}
                                      {fmt(s.needed)}, {fmt(s.available_when_its_turn)} available, short by{" "}
                                      {fmt(s.short_by)}
                                      {s.blocking_transfers.length
                                        ? ` — taken first by ${s.blocking_transfers.join(", ")}`
                                        : ""}
                                    </li>
                                    )
                                  ))}
                                  {gate[r.name].shorts.some((x) => x.reason !== "unvalued") && (
                                  <li className="text-muted-foreground">
                                    Not enough stock after the selected transfers. Untick one, receive stock, or change the batch.
                                  </li>
                                  )}
                                </ul>
                              )}
                              <TransferBatchPanel name={r.name} onApplied={load} />
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                  {!visibleRows.length && (
                    <tr>
                      <td
                        colSpan={10}
                        className="px-4 py-6 text-center text-xs text-muted-foreground"
                      >
                        {loading
                          ? "Loading drafts…"
                          : "No drafts in the current scope."}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            <Pager
              page={page}
              pageSize={TRANSFERS_PAGE_SIZE}
              total={visibleRows.length}
              onPage={setPage}
              loading={loading}
              noun="drafts"
            />
          </CardContent>
        </Card>

        {/* What is coming, once the GM approves it. Read-only, and below the
            actionable list on purpose: the keeper's work comes first. */}
        <PlannedChemicalsPanel
          crop={initialCrop}
          farm={encodeNames(places.farms) || undefined}
          fromDate={fromDate || undefined}
          toDate={toDate || undefined}
        />
      </div>

      <SprayTicketDialog workOrder={ticketWo} onClose={() => setTicketWo(null)} />

      <Dialog open={confirmManual} onOpenChange={setConfirmManual}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Submit without biometric?</DialogTitle>
            <DialogDescription>
              {selected.size} transfer{selected.size === 1 ? "" : "s"} will be
              submitted without a biometric scan. This is a device-down
              fallback and is recorded against your user account. Continue?
            </DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="ghost" onClick={() => setConfirmManual(false)}>
              Cancel
            </Button>
            <Button onClick={onSubmitManual} disabled={submitting}>
              Submit without biometric
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
