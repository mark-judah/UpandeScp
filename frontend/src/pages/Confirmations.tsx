/**
 * Confirmations — finds a scout has checked, waiting for a manager to say what
 * they are.
 *
 * A pest the managers marked as "needs confirmation" (desk form: Pest
 * Confirmation Rule) makes the scout photograph it, check it under the
 * microscope and tick the features present. Here the manager sees the photos,
 * the ticks and the lab notes together and decides: it is this pest, or it is
 * not. Deciding fixes the scouting entry.
 */
import { useCallback, useEffect, useState } from "react";
import { Check, X } from "lucide-react";
import { PageHeader } from "@/components/PageHeader";
import { FilterSelect } from "@/components/FilterSelect";
import { RowsSkeleton } from "@/components/Loading";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/Toast";
import { errorText } from "@/lib/errors";
import {
  fetchConfirmations,
  placeOf,
  verifyConfirmation,
  type ConfirmationRow,
  type ConfirmationStatus,
} from "@/lib/confirmations-api";

const STATUSES: ConfirmationStatus[] = ["Awaiting Verification", "Pending", "Verified", "Rejected"];
const RULES_URL = "/app/pest-confirmation-rule";

function when(v: string): string {
  return v ? v.slice(0, 16).replace("T", " ") : "";
}

function ConfirmationCard({
  row,
  onDecided,
}: {
  row: ConfirmationRow;
  onDecided: (name: string) => void;
}) {
  const toast = useToast();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const open = row.status === "Awaiting Verification";

  const decide = async (verdict: "Verified" | "Rejected") => {
    setBusy(true);
    try {
      await verifyConfirmation(row.name, verdict, note);
      toast.show(`${row.pest} ${verdict.toLowerCase()}`, "ok");
      onDecided(row.name);
    } catch (e) {
      toast.show(errorText(e), "err");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card data-testid="confirmation-card">
      <CardContent className="flex flex-col gap-3 p-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div className="text-[15px] font-semibold text-[var(--sd-text)]">
            {row.pest}
            {row.stage ? <span className="font-normal text-[var(--sd-text-muted)]"> ({row.stage})</span> : null}
          </div>
          <div className="text-[12px] text-[var(--sd-text-muted)]">
            {placeOf(row)} · {row.scout || "Scout"} · {when(row.captured_on)}
          </div>
        </div>

        {row.photos.length ? (
          <div className="flex flex-wrap gap-2">
            {row.photos.map((src) => (
              <a key={src} href={src} target="_blank" rel="noreferrer">
                <img
                  src={src}
                  alt={`${row.pest} photo`}
                  loading="lazy"
                  className="h-28 w-28 rounded-md object-cover"
                />
              </a>
            ))}
          </div>
        ) : (
          <div className="text-[12px] text-[var(--sd-text-muted)]">
            {row.photo_required ? "No photo has arrived yet." : "No photo."}
          </div>
        )}

        {row.features.length ? (
          <ul className="flex flex-col gap-1 text-[13px]">
            {row.features.map((f) => (
              <li key={f.feature} className="flex items-start gap-2">
                {f.present ? (
                  <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" aria-label="present" />
                ) : (
                  <X className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--sd-text-muted)]" aria-label="not present" />
                )}
                <span>
                  <span className={f.present ? "font-medium" : "text-[var(--sd-text-muted)]"}>{f.feature}</span>
                  {f.description ? (
                    <span className="text-[var(--sd-text-muted)]"> — {f.description}</span>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
        ) : null}

        {row.lab_notes ? (
          <p className="whitespace-pre-wrap text-[13px] text-[var(--sd-text)]">
            <span className="text-[var(--sd-text-muted)]">Lab notes: </span>
            {row.lab_notes}
          </p>
        ) : null}

        {open ? (
          <div className="flex flex-col gap-2">
            <Textarea
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Note (optional)"
              rows={2}
              aria-label="Note"
            />
            <div className="flex gap-2">
              <Button size="sm" disabled={busy} onClick={() => decide("Verified")}>
                Verify
              </Button>
              <Button size="sm" variant="outline" disabled={busy} onClick={() => decide("Rejected")}>
                Reject
              </Button>
            </div>
          </div>
        ) : row.status === "Verified" || row.status === "Rejected" ? (
          <p className="text-[12px] text-[var(--sd-text-muted)]">
            {row.status} by {row.verified_by || "a manager"}
            {row.verdict_note ? `: ${row.verdict_note}` : ""}
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}

export function Confirmations() {
  const [status, setStatus] = useState<ConfirmationStatus>("Awaiting Verification");
  const [rows, setRows] = useState<ConfirmationRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (s: ConfirmationStatus) => {
    setRows(null);
    setError(null);
    try {
      setRows(await fetchConfirmations(s));
    } catch (e) {
      setError(errorText(e));
      setRows([]);
    }
  }, []);

  useEffect(() => {
    void load(status);
  }, [status, load]);

  return (
    <div className="flex flex-col gap-4 p-4">
      <PageHeader
        title="Confirmations"
        eyebrow="Scouting"
        filters={[
          {
            key: "status",
            node: (
              <FilterSelect
                label="Status"
                value={status}
                onChange={(v) => setStatus(v as ConfirmationStatus)}
                options={STATUSES}
              />
            ),
          },
        ]}
      >
        <Button asChild size="sm" variant="outline">
          <a href={RULES_URL} target="_blank" rel="noreferrer">
            Pest rules
          </a>
        </Button>
      </PageHeader>

      {error ? <p className="text-[13px] text-red-600">{error}</p> : null}
      {rows === null ? (
        <RowsSkeleton rows={4} />
      ) : rows.length === 0 && !error ? (
        <p className="text-[13px] text-[var(--sd-text-muted)]">Nothing {status.toLowerCase()}.</p>
      ) : (
        <div className="flex flex-col gap-3">
          {rows.map((r) => (
            <ConfirmationCard
              key={r.name}
              row={r}
              onDecided={(name) => setRows((cur) => (cur ? cur.filter((x) => x.name !== name) : cur))}
            />
          ))}
        </div>
      )}
    </div>
  );
}
