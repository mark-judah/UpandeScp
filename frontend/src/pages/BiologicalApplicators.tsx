/**
 * Personnel ▸ Biological Applicators — the people (usually scouts) who put biologicals into
 * greenhouses, and how their duties are going: assigned, applied, on time, how much, and where.
 *
 * A duty is created when a manager approves a biological request and the stock reaches the
 * greenhouse; the applicator closes it by scanning the duty's QR in the scout app. Roses for now.
 * Server: serverscripts/biologicals/duties.get_applicators (farm scope and roles are enforced there).
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { PageHeader } from "@/components/PageHeader";
import { PlaceMultiPicker } from "@/components/PlaceMultiPicker";
import { DateRangePicker } from "@/components/DateRangePicker";
import { LoadProgress, TableRowsSkeleton } from "@/components/Loading";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Figure, FigureRow } from "@/components/people/Figure";
import { useCropFarms } from "@/hooks/use-crop-farms";
import { EMPTY_PLACE_SET, placeSetParams, type PlaceSet } from "@/lib/places";
import { fetchApplicators, type ApplicatorsPayload } from "@/lib/biologicals-planning-api";
import { qty, whenLabel } from "@/lib/biologicals-api";
import { errorText } from "@/lib/errors";
import { ymd } from "@/lib/utils";

function lastThirtyDays() {
  const to = new Date();
  const from = new Date(to);
  from.setDate(to.getDate() - 29);
  return { from: ymd(from), to: ymd(to) };
}

const pct = (v: number | null | undefined) => (v == null ? "—" : `${v}%`);

export function BiologicalApplicators({ initialCrop }: { initialCrop?: string } = {}) {
  const crop = initialCrop ?? "Rose";
  const { farms, loading: farmsLoading } = useCropFarms(crop);
  const [places, setPlaces] = useState<PlaceSet>(EMPTY_PLACE_SET);
  const { farm } = useMemo(() => placeSetParams(places, farms), [places, farms]);
  const [{ from, to }, setRange] = useState(lastThirtyDays);
  const [data, setData] = useState<ApplicatorsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await fetchApplicators({ crop: "Rose", farm: farm || undefined, from_date: from, to_date: to }));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setLoading(false);
    }
  }, [farm, from, to]);

  useEffect(() => {
    void load();
  }, [load]);

  const first = loading && !data;
  const k = data?.kpis;
  const num = (n: number | undefined) => (first || n == null ? "—" : String(n));

  return (
    <div className="flex min-h-svh w-full min-w-0 flex-col">
      <PageHeader eyebrow="Personnel" title="Biological Applicators">
        <PlaceMultiPicker farms={farms} crop={crop} label="Farms" value={places} onChange={setPlaces} disabled={farmsLoading} />
        <DateRangePicker label="Date range" value={{ from, to }} onChange={setRange} />
      </PageHeader>
      <div className="flex min-w-0 flex-1 flex-col gap-4 px-4 py-4 md:px-6 md:py-6">
        <LoadProgress active={loading} progress={null} />
        {error ? <div className="text-xs text-[var(--sd-data-red)]">Failed to load: {error}</div> : null}

        <FigureRow>
          <Figure label="Duties assigned" value={num(k?.assigned)} loading={first} hint={k ? `${k.applicators} applicators` : ""} />
          <Figure label="Issued" value={num(k?.issued)} loading={first} hint={k ? `${k.overdue} overdue` : ""} />
          <Figure label="On time" value={first ? "—" : pct(k?.on_time_pct)} loading={first} hint={k ? `${k.on_time} of ${k.issued} issued` : ""} />
          <Figure label="Quantity applied" value={first ? "—" : qty(k?.quantity ?? 0)} loading={first} hint="stock units" />
          <Figure label="Greenhouses covered" value={num(k?.greenhouses)} loading={first} />
        </FigureRow>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm">Applicators</CardTitle>
            <CardDescription>On time means issued on or before the planned day.</CardDescription>
          </CardHeader>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Applicator</TableHead>
                  <TableHead className="text-right">Assigned</TableHead>
                  <TableHead className="text-right">Issued</TableHead>
                  <TableHead className="text-right">On time</TableHead>
                  <TableHead className="text-right">Overdue</TableHead>
                  <TableHead className="text-right">Quantity</TableHead>
                  <TableHead className="text-right">Greenhouses</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {first ? <TableRowsSkeleton cols={7} /> : (data?.rows ?? []).map((r) => (
                  <TableRow key={r.employee} data-testid="applicator-row">
                    <TableCell className="font-medium">{r.employee_name}</TableCell>
                    <TableCell className="text-right tabular-nums">{r.assigned}</TableCell>
                    <TableCell className="text-right tabular-nums">{r.issued}</TableCell>
                    <TableCell className="text-right tabular-nums">{pct(r.on_time_pct)}</TableCell>
                    <TableCell className="text-right tabular-nums">{r.overdue || "—"}</TableCell>
                    <TableCell className="text-right tabular-nums">{qty(r.quantity)}</TableCell>
                    <TableCell className="text-right tabular-nums">{r.greenhouses}</TableCell>
                  </TableRow>
                ))}
                {data && !data.rows.length ? (
                  <TableRow><TableCell colSpan={7} className="py-6 text-center text-muted-foreground">No duties planned in this period.</TableCell></TableRow>
                ) : null}
              </TableBody>
            </Table>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm">Duties</CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Planned</TableHead><TableHead>Applicator</TableHead><TableHead>Greenhouse</TableHead>
                  <TableHead>Biological</TableHead><TableHead className="text-right">Quantity</TableHead>
                  <TableHead>Status</TableHead><TableHead>Issued</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {first ? <TableRowsSkeleton cols={7} /> : (data?.duties ?? []).map((d) => (
                  <TableRow key={d.duty}>
                    <TableCell>{d.planned_date}</TableCell>
                    <TableCell>{d.applicator_name ?? d.applicator}</TableCell>
                    <TableCell>{d.greenhouse}</TableCell>
                    <TableCell>{d.item_name}{d.stage ? ` (${d.stage})` : ""}</TableCell>
                    <TableCell className="text-right tabular-nums">{qty(d.quantity)} {d.uom}</TableCell>
                    <TableCell>
                      <Badge variant={d.status === "Issued" ? "outline" : "secondary"} className="text-[0.6rem]">{d.status}</Badge>
                    </TableCell>
                    <TableCell>
                      {d.issued_at ? `${whenLabel(d.issued_at)}${d.on_time ? "" : " (late)"}` : "—"}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

export default BiologicalApplicators;
