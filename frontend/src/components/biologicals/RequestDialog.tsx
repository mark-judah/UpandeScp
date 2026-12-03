/**
 * Raise a biological request for a greenhouse: pick biologicals from the stock Item Group
 * (the same way spray products are picked), the quantity, the applicators (usually scouts)
 * and the planned date. Sprays that are still harmful to the predators asked for show as a
 * highlighted warning with their kill rate before the request is sent.
 */
import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, Plus, Trash2, X } from "lucide-react";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { DatePicker } from "@/components/DatePicker";
import { SearchSelect } from "@/components/SearchSelect";
import { useToast } from "@/components/Toast";
import { errorText } from "@/lib/errors";
import {
  checkBioRequest, createBioRequest, fetchBioItems, fetchRequestConfig, searchApplicators,
  type Applicator, type BioItem, type RequestConfig,
} from "@/lib/biologicals-planning-api";

export interface RequestPrefill {
  greenhouse?: string;
  /** The Scouting Alert that suggested this request. */
  alert?: string;
  reason?: string;
  /** Item to start the list with (a suggested predator's stock item). */
  item?: string;
}

interface Row {
  key: number;
  item_code: string;
  quantity: string;
  uom: string;
  stage: string;
}

let rowKey = 0;
const blankRow = (item_code = ""): Row => ({ key: ++rowKey, item_code, quantity: "", uom: "", stage: "" });

export function RequestDialog({
  open, onOpenChange, crop = "Rose", prefill, onCreated,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  crop?: string;
  prefill?: RequestPrefill;
  onCreated?: (name: string) => void;
}) {
  const toast = useToast();
  const [config, setConfig] = useState<RequestConfig | null>(null);
  const [greenhouse, setGreenhouse] = useState("");
  const [date, setDate] = useState("");
  const [rows, setRows] = useState<Row[]>([blankRow()]);
  const [items, setItems] = useState<BioItem[]>([]);
  const [picked, setPicked] = useState<Applicator[]>([]);
  const [q, setQ] = useState("");
  const [found, setFound] = useState<Applicator[]>([]);
  const [reason, setReason] = useState("");
  const [warnings, setWarnings] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const store = config?.greenhouses.find((g) => g.name === greenhouse)?.store ?? undefined;
  const houses = useMemo(() => (config?.greenhouses ?? []).filter((g) => g.can_create), [config]);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setWarnings([]);
    setPicked([]);
    setQ("");
    setReason(prefill?.reason ?? "");
    setRows([blankRow(prefill?.item)]);
    fetchRequestConfig(crop)
      .then((c) => {
        setConfig(c);
        setDate(c.today);
        setGreenhouse(prefill?.greenhouse ?? "");
      })
      .catch((e) => setError(errorText(e)));
  }, [open, crop, prefill]);

  useEffect(() => {
    if (!open) return;
    let off = false;
    fetchBioItems("", store).then((r) => !off && setItems(r)).catch(() => !off && setItems([]));
    return () => { off = true; };
  }, [open, store]);

  useEffect(() => {
    if (!open) return;
    let off = false;
    const t = setTimeout(() => {
      searchApplicators(q, greenhouse || undefined).then((r) => !off && setFound(r)).catch(() => !off && setFound([]));
    }, 250);
    return () => { off = true; clearTimeout(t); };
  }, [open, q, greenhouse]);

  const byCode = useMemo(() => Object.fromEntries(items.map((i) => [i.item_code, i])), [items]);
  const ready = rows.filter((r) => r.item_code && Number(r.quantity) > 0);

  // Kill-rate warnings for what is being asked for, on the planned date.
  const warnKey = JSON.stringify([greenhouse, date, ready.map((r) => [r.item_code, r.stage])]);
  useEffect(() => {
    if (!open || !greenhouse || !ready.length) { setWarnings([]); return; }
    let off = false;
    const t = setTimeout(() => {
      checkBioRequest(greenhouse, ready.map((r) => ({ item_code: r.item_code, quantity: Number(r.quantity), stage: r.stage || null })), date)
        .then((r) => !off && setWarnings(r.warnings))
        .catch(() => !off && setWarnings([]));
    }, 300);
    return () => { off = true; clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [warnKey, open]);

  const update = (key: number, patch: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const togglePerson = (a: Applicator) =>
    setPicked((p) => (p.some((x) => x.employee === a.employee) ? p.filter((x) => x.employee !== a.employee) : [...p, a]));
  const canSend = !!greenhouse && !!date && ready.length > 0 && picked.length > 0 && !busy;

  async function send() {
    setBusy(true);
    setError(null);
    try {
      const r = await createBioRequest({
        greenhouse, plannedDate: date, reason, alert: prefill?.alert,
        items: ready.map((x) => ({ item_code: x.item_code, quantity: Number(x.quantity), uom: x.uom || undefined, stage: x.stage || null })),
        applicators: picked.map((p) => p.employee),
      });
      toast.show(`Request ${r.name} sent for approval`, "ok");
      onCreated?.(r.name);
      onOpenChange(false);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Request biologicals</DialogTitle>
          <DialogDescription>
            Pick what to apply, who applies it and when. A manager approves it, then the stock moves to the greenhouse.
          </DialogDescription>
        </DialogHeader>
        <div className="flex max-h-[65vh] flex-col gap-4 overflow-auto pr-1 text-xs">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1">
              <span className="font-medium">Greenhouse</span>
              <SearchSelect
                ariaLabel="Greenhouse"
                value={greenhouse || null}
                options={houses.map((g) => ({ value: g.name, label: g.name, hint: g.farm }))}
                onChange={(v) => setGreenhouse(v ?? "")}
                placeholder="Pick a greenhouse"
                noneLabel={null}
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="font-medium">Planned date</span>
              <DatePicker variant="field" label="Planned date" value={date} onChange={setDate} minDate={config?.today} />
            </label>
          </div>

          <div className="flex flex-col gap-2">
            <span className="font-medium">Biologicals</span>
            {rows.map((r) => {
              const it = byCode[r.item_code];
              return (
                <div key={r.key} className="grid items-center gap-2 sm:grid-cols-[minmax(0,1fr)_6rem_7rem_8rem_auto]" data-testid="bio-row">
                  <SearchSelect
                    ariaLabel="Biological"
                    value={r.item_code || null}
                    options={items.map((i) => ({
                      value: i.item_code, label: i.item_name,
                      hint: [i.predator, i.balance != null ? `${i.balance} in store` : ""].filter(Boolean).join(" · "),
                    }))}
                    onChange={(v) => update(r.key, { item_code: v ?? "", uom: "", stage: "" })}
                    placeholder="Pick a biological"
                    noneLabel={null}
                  />
                  <Input
                    inputMode="decimal" aria-label="Quantity" placeholder="Qty" value={r.quantity}
                    onChange={(e) => update(r.key, { quantity: e.target.value })}
                  />
                  <SearchSelect
                    ariaLabel="Unit"
                    value={r.uom || it?.stock_uom || null}
                    options={(it?.uoms ?? []).map((u) => ({ value: u.uom, label: u.uom }))}
                    onChange={(v) => update(r.key, { uom: v ?? "" })}
                    placeholder="Unit"
                    noneLabel={null}
                    disabled={!it}
                  />
                  <SearchSelect
                    ariaLabel="Stage"
                    value={r.stage || null}
                    options={(it?.stages ?? []).map((s) => ({ value: s, label: s }))}
                    onChange={(v) => update(r.key, { stage: v ?? "" })}
                    placeholder="Any stage"
                    noneLabel="Any stage"
                    disabled={!it?.stages.length}
                  />
                  <Button
                    variant="ghost" size="icon" aria-label="Remove biological" disabled={rows.length === 1}
                    onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              );
            })}
            <div>
              <Button variant="outline" size="sm" onClick={() => setRows((rs) => [...rs, blankRow()])}>
                <Plus className="mr-1 h-3.5 w-3.5" /> Add another
              </Button>
              {!items.length && (
                <span className="ml-3 text-muted-foreground">No biologicals found. Set the biological Item Groups in Settings.</span>
              )}
            </div>
          </div>

          {warnings.length > 0 && (
            <div role="alert" data-testid="bio-warnings"
              className="flex flex-col gap-1 rounded-md border border-amber-500/60 bg-amber-500/10 px-3 py-2 text-amber-900 dark:text-amber-200">
              <span className="flex items-center gap-1.5 font-semibold">
                <AlertTriangle className="h-3.5 w-3.5" /> A recent spray here can kill these
              </span>
              {warnings.map((w) => <span key={w}>{w}</span>)}
            </div>
          )}

          <div className="flex flex-col gap-2">
            <span className="font-medium">Applicators</span>
            {picked.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {picked.map((p) => (
                  <button key={p.employee} type="button" onClick={() => togglePerson(p)}
                    className="flex items-center gap-1 rounded-full border bg-muted px-2 py-0.5">
                    {p.employee_name} <X className="h-3 w-3" />
                  </button>
                ))}
              </div>
            )}
            <Input placeholder="Search by name or number" aria-label="Search applicators" value={q} onChange={(e) => setQ(e.target.value)} />
            <div className="grid max-h-36 gap-1 overflow-auto sm:grid-cols-2">
              {found.filter((a) => !picked.some((p) => p.employee === a.employee)).map((a) => (
                <button key={a.employee} type="button" onClick={() => togglePerson(a)}
                  className="flex items-center justify-between gap-2 rounded-md border px-2 py-1 text-left hover:bg-muted">
                  <span className="truncate">{a.employee_name}</span>
                  <span className="shrink-0 text-[0.65rem] text-muted-foreground">{a.is_scout ? "Scout" : a.designation ?? ""}</span>
                </button>
              ))}
            </div>
          </div>

          <label className="flex flex-col gap-1">
            <span className="font-medium">Note</span>
            <Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why, and where in the greenhouse" />
          </label>
          {error && <p role="alert" className="text-destructive">{error}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button disabled={!canSend} onClick={send}>Send for approval</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
