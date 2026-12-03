/**
 * Personnel ▸ Biological Applicators — the people (usually scouts) who put biologicals into the
 * crop's places, ranked, and each one's record. Laid out like Personnel ▸ Scouts: team figures on
 * top, a searchable ranking beside a record (portrait, figures, places covered, duties).
 *
 * A duty is created when a manager approves a biological request and the stock reaches the place;
 * the applicator closes it by scanning the duty's QR in the scout app. The page works for any
 * crop's structure: a place is a greenhouse (beds) or a block (trees, hexas), named by the crop.
 *
 * Server: serverscripts/biologicals/duties.get_applicators (farm scope and roles enforced there).
 * Listed only when predators are set up and the crop has population (biologicals/availability.py).
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { CheckCircle2, ChevronLeft, Clock, MapPinned, AlertTriangle } from "lucide-react";
import { PageHeader } from "@/components/PageHeader";
import { PlaceMultiPicker } from "@/components/PlaceMultiPicker";
import { DateRangePicker } from "@/components/DateRangePicker";
import { LoadProgress } from "@/components/Loading";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Figure, FigureRow } from "@/components/people/Figure";
import { PersonList, type PersonListGroup } from "@/components/people/PersonList";
import { PersonPortrait, PersonPortraitSkeleton } from "@/components/people/PersonPortrait";
import { ActivityFeed, ActivityFeedSkeleton, type FeedItem } from "@/components/people/ActivityFeed";
import { useCropFarms } from "@/hooks/use-crop-farms";
import { EMPTY_PLACE_SET, placeSetParams, type PlaceSet } from "@/lib/places";
import { fetchApplicators, type ApplicatorRow, type ApplicatorsPayload } from "@/lib/biologicals-planning-api";
import { qty, whenLabel } from "@/lib/biologicals-api";
import { usesBedLayout } from "@/lib/frappe";
import { errorText } from "@/lib/errors";
import { cn, ymd } from "@/lib/utils";

export function lastThirtyDays(today = new Date()) {
  const from = new Date(today);
  from.setDate(today.getDate() - 29);
  return { from: ymd(from), to: ymd(today) };
}

const pct = (v: number | null | undefined) => (v == null ? "—" : `${v}%`);
const dayOf = (v: string | null | undefined) => (v ? v.slice(0, 10) : "—");

/** What the crop calls a place a duty is for: a greenhouse (bed crops) or a block (trees, hexas). */
export function placeNouns(crop: string): { one: string; many: string } {
  const slug = crop.trim().toLowerCase().replace(/\s+/g, "-");
  return usesBedLayout(slug) ? { one: "greenhouse", many: "Greenhouses" } : { one: "block", many: "Blocks" };
}

function Pending({ label }: { label: string }) {
  return (
    <Card className="hidden xl:block">
      <CardContent className="flex min-h-[420px] flex-col items-center justify-center gap-2 text-center">
        <p className="text-[15px] font-medium text-[var(--sd-ink)]">{label}</p>
        <p className="max-w-[36ch] text-[13px] text-[var(--sd-muted)]">
          Search by name or farm. Their duties, places and last activity open here.
        </p>
      </CardContent>
    </Card>
  );
}

export function BiologicalApplicators({ initialCrop }: { initialCrop?: string } = {}) {
  const crop = initialCrop ?? "Rose";
  const nouns = placeNouns(crop);
  const { farms, loading: farmsLoading } = useCropFarms(crop);
  const [places, setPlaces] = useState<PlaceSet>(EMPTY_PLACE_SET);
  const { farm } = useMemo(() => placeSetParams(places, farms), [places, farms]);
  const [{ from, to }, setRange] = useState(() => lastThirtyDays());
  const [data, setData] = useState<ApplicatorsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await fetchApplicators({ crop, farm: farm || undefined, from_date: from, to_date: to }));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setLoading(false);
    }
  }, [crop, farm, from, to]);

  useEffect(() => {
    void load();
  }, [load]);

  const pending = !data && !error;
  const rows = data?.rows ?? [];
  const byId = useMemo(() => new Map(rows.map((r) => [r.employee, r])), [rows]);
  const selected: ApplicatorRow | null = selectedId ? byId.get(selectedId) ?? null : null;

  // Open on the top of the ranking; keep the pick while it stays in the list.
  useEffect(() => {
    if (!data) return;
    setSelectedId((cur) => (cur && byId.has(cur) ? cur : data.rows[0]?.employee ?? null));
  }, [data, byId]);

  const groups: PersonListGroup[] = useMemo(() => {
    const sub = (r: ApplicatorRow) =>
      [r.farms.join(", "), `${r.assigned} assigned`, r.overdue ? `${r.overdue} overdue` : null].filter(Boolean).join(" · ");
    const item = (r: ApplicatorRow) => ({
      id: r.employee, name: r.employee_name, image: r.image, sub: sub(r), keywords: r.farms.join(" "),
    });
    return [
      {
        title: "Ranking",
        items: rows.filter((r) => r.rank != null).map((r) => ({
          ...item(r), rank: r.rank ?? undefined, figure: String(r.issued), figureHint: "issued",
        })),
      },
      { title: "Nothing issued yet", items: rows.filter((r) => r.rank == null).map(item) },
    ];
  }, [rows]);

  const k = data?.kpis;
  const num = (n: number | undefined) => (pending || n == null ? "—" : String(n));

  const dutyFeed: FeedItem[] = (data?.duties ?? [])
    .filter((d) => d.applicator === selected?.employee && d.status !== "Cancelled")
    .map((d) => {
      const issued = d.status === "Issued";
      const overdue = !issued && d.planned_date < ymd(new Date());
      return {
        key: d.duty,
        group: issued ? "Issued" : overdue ? "Overdue" : "Pending",
        label: `${d.item_name}${d.stage ? ` (${d.stage})` : ""} · ${qty(d.quantity)} ${d.uom || ""}`.trim(),
        detail: `${d.greenhouse} · planned ${d.planned_date}${issued && d.issued_at ? ` · issued ${whenLabel(d.issued_at)}${d.on_time ? "" : " (late)"}` : ""}`,
        aside: d.planned_date,
        icon: issued ? CheckCircle2 : overdue ? AlertTriangle : Clock,
        tone: issued ? "var(--sd-sev-moderate)" : overdue ? "var(--sd-sev-critical)" : "var(--sd-quiet)",
      };
    });
  const maxPlace = Math.max(1, ...(selected?.place_list ?? []).map((p) => p.issued));

  return (
    <div className="flex min-h-svh w-full min-w-0 flex-col">
      <PageHeader eyebrow="Personnel · Biologicals" title="Biological Applicators">
        <PlaceMultiPicker farms={farms} crop={crop} label="Farms" value={places} onChange={setPlaces} disabled={farmsLoading} />
        <DateRangePicker label="Date range" value={{ from, to }} onChange={setRange} />
      </PageHeader>
      <div className="flex min-w-0 flex-1 flex-col gap-4 px-4 py-4 md:px-6 md:py-6">
        <LoadProgress active={loading && !!data} progress={null} className="self-end" />
        {error ? <div className="text-xs text-[var(--sd-data-red)]">Failed to load: {error}</div> : null}

        <FigureRow>
          <Figure label="Duties assigned" value={num(k?.assigned)} loading={pending} hint={k ? `${k.applicators} applicators` : ""} />
          <Figure label="Issued" value={num(k?.issued)} loading={pending} hint={k ? `${pct(k.on_time_pct)} on time` : ""} />
          <Figure label="Pending" value={num(k?.pending)} loading={pending} hint="planned day not yet passed" />
          <Figure label="Overdue" value={num(k?.overdue)} loading={pending} hint="planned day passed" />
          <Figure label="Quantity applied" value={pending ? "—" : qty(k?.quantity ?? 0)} loading={pending} hint="stock units" />
          <Figure label={`${nouns.many} covered`} value={num(k?.places)} loading={pending} hint={k?.last_activity ? `last ${dayOf(k.last_activity)}` : ""} />
        </FigureRow>

        <div className="relative grid min-w-0 gap-5 xl:grid-cols-[minmax(0,300px)_minmax(0,1fr)]" aria-busy={pending || undefined}>
          <aside className={cn("min-w-0 xl:sticky xl:top-6 xl:self-start", selected && "hidden xl:block")}>
            <Card className="flex min-h-0 flex-col overflow-hidden">
              <CardContent className="flex min-h-0 flex-col p-4">
                <PersonList
                  groups={groups}
                  selectedId={selected?.employee ?? null}
                  onSelect={setSelectedId}
                  label="Find an applicator"
                  placeholder="Name or farm…"
                  noun="applicators"
                  loading={pending}
                />
              </CardContent>
            </Card>
          </aside>

          {selected ? (
            <div className="flex min-w-0 flex-col gap-5" data-testid="applicator-record">
              <button
                type="button"
                onClick={() => setSelectedId(null)}
                className="flex items-center gap-1.5 self-start text-[12.5px] font-medium text-[var(--sd-muted)] hover:text-[var(--sd-ink)] xl:hidden"
              >
                <ChevronLeft className="h-4 w-4" />
                All applicators
              </button>
              <div className="grid min-w-0 gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,280px)]">
                <div className="flex min-w-0 flex-col gap-5">
                  <FigureRow>
                    <Figure label="Assigned" value={String(selected.assigned)} hint={`${selected.issued} issued`} />
                    <Figure label="Pending" value={String(selected.pending)} hint={`${selected.overdue} overdue`} />
                    <Figure label="On time" value={pct(selected.on_time_pct)} hint={`${selected.on_time} of ${selected.issued} issued`} />
                    <Figure label="Quantity" value={qty(selected.quantity)} hint="stock units" />
                  </FigureRow>

                  <Card>
                    <CardHeader>
                      <CardTitle>{nouns.many} covered</CardTitle>
                      <CardDescription>Duties issued per {nouns.one} in this range.</CardDescription>
                    </CardHeader>
                    <CardContent className="pt-0">
                      {selected.place_list.length ? (
                        <ul className="flex flex-col gap-2" aria-label={`${nouns.many} covered`}>
                          {selected.place_list.map((p) => (
                            <li key={p.place} className="flex items-center gap-3 text-[12.5px]">
                              <MapPinned className="h-3.5 w-3.5 shrink-0 text-[var(--sd-quiet)]" />
                              <span className="w-40 shrink-0 truncate text-[var(--sd-ink)]" title={p.place}>{p.place}</span>
                              <span className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-[var(--sd-bg-soft)]">
                                <span className="block h-full rounded-full bg-[var(--sd-ink)]" style={{ width: `${(100 * p.issued) / maxPlace}%` }} />
                              </span>
                              <span className="w-24 shrink-0 text-right tabular-nums text-[var(--sd-muted)]">
                                {p.issued} · {qty(p.quantity)}
                              </span>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="text-[13px] text-[var(--sd-muted)]">Nothing issued in this range.</p>
                      )}
                    </CardContent>
                  </Card>

                  <Card>
                    <CardHeader>
                      <CardTitle>Duties</CardTitle>
                      <CardDescription>On time means issued on or before the planned day.</CardDescription>
                    </CardHeader>
                    <CardContent className="pt-0">
                      <ActivityFeed items={dutyFeed} empty="No duties in this range." />
                    </CardContent>
                  </Card>
                </div>

                <div className="flex min-w-0 flex-col gap-5 lg:sticky lg:top-6 lg:self-start">
                  <PersonPortrait
                    id={selected.employee}
                    name={selected.employee_name}
                    image={selected.image}
                    pill={selected.rank ? `#${selected.rank}` : "Not ranked"}
                    facts={[
                      { label: selected.farms.length > 1 ? "Farms" : "Farm", value: selected.farms.join(", ") || "—" },
                      { label: nouns.many, value: String(selected.places) },
                      { label: "Last activity", value: dayOf(selected.last_activity) },
                      { label: "Overdue", value: String(selected.overdue) },
                    ]}
                  />
                </div>
              </div>
            </div>
          ) : data ? (
            <Pending label={rows.length ? "Pick an applicator" : "No duties in this range"} />
          ) : pending ? (
            <ApplicatorRecordSkeleton placeLabel={nouns.many} />
          ) : null}
        </div>
      </div>
    </div>
  );
}

/** The record's frame on the first load: labels and titles are real, numbers and rows pending. */
function ApplicatorRecordSkeleton({ placeLabel }: { placeLabel: string }) {
  return (
    <div className="grid min-w-0 gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,280px)]">
      <div className="flex min-w-0 flex-col gap-5">
        <FigureRow>
          {["Assigned", "Pending", "On time", "Quantity"].map((l) => (
            <Figure key={l} label={l} value="" loading />
          ))}
        </FigureRow>
        <Card>
          <CardHeader>
            <CardTitle>{placeLabel} covered</CardTitle>
          </CardHeader>
          <CardContent className="pt-0">
            <ActivityFeedSkeleton rows={3} />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Duties</CardTitle>
          </CardHeader>
          <CardContent className="pt-0">
            <ActivityFeedSkeleton rows={3} />
          </CardContent>
        </Card>
      </div>
      <PersonPortraitSkeleton facts={["Farm", placeLabel, "Last activity", "Overdue"]} />
    </div>
  );
}

export default BiologicalApplicators;
