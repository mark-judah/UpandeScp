/**
 * Personnel ▸ Scouting evaluation. An evaluator re-scouts what a scout covered; the server pairs
 * the two and scores the agreement (serverscripts/scouting/evaluation.py). This page lists the
 * evaluations, and per evaluation shows the scouts picked up with their accuracy, every compared
 * observation (level, counts, distance vs GPS accuracy, time between the recordings, stale flag)
 * and a 3D comparison of the scout and evaluator surfaces over the evaluator's visited cells.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type maplibregl from "maplibre-gl";
import { PageHeader } from "@/components/PageHeader";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { DateRangePicker } from "@/components/DateRangePicker";
import { FilterSelect } from "@/components/FilterSelect";
import { Figure, FigureRow } from "@/components/people/Figure";
import { LoadProgress, TableRowsSkeleton, TextSkeleton } from "@/components/Loading";
import { Map3D } from "@/components/Map3D";
import { useToast } from "@/components/Toast";
import { DEFAULT_CROP } from "@/lib/scouting-api";
import {
  getEvaluation,
  listEvaluations,
  type EvaluationDetail,
  type EvaluationListRow,
  type EvaluationMatch,
} from "@/lib/scout-evaluation-api";
import { EVALUATOR_COLOR, HIGHLIGHT_COLOR, SCOUT_COLOR, buildSurfaces } from "@/lib/evaluation-surface";
import { cn, ymd } from "@/lib/utils";

const fmt = (v: number | null | undefined, unit = "") =>
  v == null ? "—" : `${Number(v).toLocaleString("en-US", { maximumFractionDigits: 1 })}${unit}`;

/** The last 30 days, today included. */
export function lastThirtyDays(today = new Date()) {
  const from = new Date(today);
  from.setDate(today.getDate() - 29);
  return { from: ymd(from), to: ymd(today) };
}

export function gapText(minutes: number | null | undefined): string {
  if (minutes == null) return "—";
  const m = Math.round(minutes);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 48) return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
  const d = Math.floor(h / 24);
  return `${d} d ${h % 24} h`;
}

const PILL = "whitespace-nowrap rounded-full px-2 py-px text-[11px] font-medium";
const OUTCOME_COLOR: Record<string, string> = {
  Agree: "var(--sd-sev-moderate)",
  "Count differs": "var(--sd-sev-high)",
  "Missed by scout": "var(--sd-sev-critical)",
  "Not found by evaluator": "var(--sd-sev-critical)",
};

function Pill({ text, color }: { text: string; color: string }) {
  return (
    <span className={PILL} style={{ color, boxShadow: `inset 0 0 0 1px ${color}` }}>
      {text}
    </span>
  );
}

function placeOf(m: EvaluationMatch): string {
  // Bed and zone names carry their parents ("GH 15 - Bed 3 - Zone 2"): show each level once.
  const gh = m.greenhouse_or_block ?? "";
  const bed = m.bed_or_row && gh && m.bed_or_row.startsWith(`${gh} - `) ? m.bed_or_row.slice(gh.length + 3) : m.bed_or_row;
  const zone = m.zone && m.bed_or_row && m.zone.startsWith(`${m.bed_or_row} - `) ? m.zone.slice(m.bed_or_row.length + 3) : m.zone;
  return [gh, bed, zone].filter(Boolean).join(" · ");
}

export function ScoutingEvaluation({ initialCrop }: { initialCrop?: string } = {}) {
  const crop = initialCrop ?? DEFAULT_CROP;
  const toast = useToast();
  const [{ from, to }, setRange] = useState(() => lastThirtyDays());
  const [scout, setScout] = useState("");
  const [evaluator, setEvaluator] = useState("");
  const [rows, setRows] = useState<EvaluationListRow[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  // Names for the pickers: kept across filtering so a chosen scout stays pickable.
  const [people, setPeople] = useState<{ scouts: Map<string, string>; evaluators: Map<string, string> }>({
    scouts: new Map(),
    evaluators: new Map(),
  });

  useEffect(() => {
    let live = true;
    setLoading(true);
    setError(null);
    listEvaluations({ crop, from_date: from, to_date: to, scout, evaluator })
      .then((r) => {
        if (!live) return;
        setRows(r);
        setPeople((p) => {
          const scouts = new Map(p.scouts);
          const evaluators = new Map(p.evaluators);
          for (const row of r) {
            evaluators.set(row.evaluator, row.evaluator_name);
            for (const s of row.scouts) scouts.set(s.scout, s.scout_name);
          }
          return { scouts, evaluators };
        });
        setSelected((cur) => (cur && r.some((x) => x.name === cur) ? cur : r[0]?.name ?? null));
      })
      .catch((e: unknown) => {
        if (!live) return;
        const msg = e instanceof Error ? e.message : String(e);
        setError(msg);
        toast.show("Could not load the evaluations.", "err", { hint: msg });
      })
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
    // toast is stable enough: a new object each render must not refetch
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [crop, from, to, scout, evaluator]);

  const pending = rows === null && !error;

  return (
    <div className="flex min-h-svh w-full min-w-0 flex-col">
      <PageHeader eyebrow="Personnel · Scouting" title="Scouting evaluation">
        <FilterSelect
          label="Evaluation scout"
          value={scout}
          onChange={setScout}
          allLabel="All scouts"
          options={[...people.scouts.keys()]}
          format={(id) => people.scouts.get(id) ?? id}
        />
        <FilterSelect
          label="Evaluator"
          value={evaluator}
          onChange={setEvaluator}
          allLabel="All evaluators"
          options={[...people.evaluators.keys()]}
          format={(id) => people.evaluators.get(id) ?? id}
        />
        <DateRangePicker label="Evaluation date range" value={{ from, to }} onChange={setRange} />
      </PageHeader>
      <div className="flex min-w-0 flex-1 flex-col gap-4 px-4 py-4 md:px-6 md:py-6">
        <LoadProgress active={loading && rows !== null} progress={null} className="self-end" />
        {error && <div className="text-xs text-[var(--sd-data-red)]">Failed to load: {error}</div>}
        <div className="grid min-w-0 gap-5 xl:grid-cols-[minmax(0,340px)_minmax(0,1fr)]" aria-busy={pending || undefined}>
          <aside className="min-w-0 xl:sticky xl:top-6 xl:self-start">
            <Card>
              <CardHeader>
                <CardTitle>Evaluations</CardTitle>
                <CardDescription>Date, evaluator, scouts picked up, accuracy.</CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-2 pt-0" data-testid="evaluation-list">
                {pending ? (
                  Array.from({ length: 4 }, (_, i) => (
                    <div key={i} aria-hidden data-skeleton="row" className="rounded-[var(--sd-radius-lg)] bg-[var(--sd-bg-soft)] px-3 py-3">
                      <TextSkeleton width="14ch" />
                      <div className="mt-1.5"><TextSkeleton width="20ch" /></div>
                    </div>
                  ))
                ) : rows && rows.length ? (
                  rows.map((r) => (
                    <button
                      key={r.name}
                      type="button"
                      data-testid={`evaluation-${r.name}`}
                      aria-pressed={selected === r.name}
                      onClick={() => setSelected(r.name)}
                      className={cn(
                        "flex w-full min-w-0 items-center gap-3 rounded-[var(--sd-radius-lg)] px-3 py-2.5 text-left transition-colors",
                        selected === r.name ? "bg-[var(--sd-bg-soft)] shadow-[inset_0_0_0_1px_var(--sd-line)]" : "hover:bg-[var(--sd-bg-soft)]",
                      )}
                    >
                      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <span className="text-[13px] font-medium tabular-nums text-[var(--sd-ink)]">{r.date}</span>
                        <span className="truncate text-[12px] text-[var(--sd-muted)]">
                          {r.evaluator_name} · {r.scouts.length} {r.scouts.length === 1 ? "scout" : "scouts"} · {r.entries} entries
                        </span>
                        {r.status !== "Finished" && <span className="text-[11px] text-[var(--sd-quiet)]">{r.status}</span>}
                      </span>
                      <span className="text-[18px] font-semibold tabular-nums text-[var(--sd-ink)]">
                        {r.status === "Open" ? "—" : fmt(r.overall_accuracy, "%")}
                      </span>
                    </button>
                  ))
                ) : (
                  <p className="text-[13px] text-[var(--sd-muted)]">No evaluations in this range.</p>
                )}
              </CardContent>
            </Card>
          </aside>
          {selected ? <EvaluationDetailView key={selected} name={selected} /> : pending ? <DetailSkeleton /> : null}
        </div>
      </div>
    </div>
  );
}

function DetailSkeleton() {
  return (
    <div className="flex min-w-0 flex-col gap-5" aria-hidden>
      <FigureRow>
        {["Overall accuracy", "Entries", "Scouts picked up"].map((l) => (
          <Figure key={l} label={l} value="" loading />
        ))}
      </FigureRow>
      <MatchesCard matches={null} />
    </div>
  );
}

function EvaluationDetailView({ name }: { name: string }) {
  const toast = useToast();
  const [subject, setSubject] = useState("");
  const [detail, setDetail] = useState<EvaluationDetail | null>(null);
  // Subjects for the picker come from the unfiltered read and stay once seen.
  const [subjects, setSubjects] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let live = true;
    setLoading(true);
    getEvaluation(name, subject || undefined)
      .then((d) => {
        if (!live) return;
        setDetail(d);
        setSubjects((s) => [...new Set([...s, ...(d.subjects ?? [])])]);
      })
      .catch((e: unknown) =>
        live && toast.show("Could not load the evaluation.", "err", { hint: e instanceof Error ? e.message : String(e) }),
      )
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name, subject]);

  const d = detail;
  return (
    <div className="flex min-w-0 flex-col gap-5" data-testid="evaluation-detail">
      <LoadProgress active={loading && !!d} progress={null} className="self-end" />
      <FigureRow>
        <Figure label="Overall accuracy" value={d?.status === "Open" ? "—" : fmt(d?.overall_accuracy)} unit={d && d.status !== "Open" ? "%" : undefined} hint={d ? (d.status === "Open" ? `${d.date} · Open — scored when the evaluator presses Finish evaluation` : `${d.date} · ${d.status}`) : ""} loading={!d} />
        <Figure label="Entries" value={d ? fmt(d.entries) : ""} hint={d ? `by ${d.evaluator_name ?? d.evaluator}` : ""} loading={!d} />
        <Figure label="Scouts picked up" value={d ? String(d.scouts.length) : ""} hint={d ? `${d.matches.length} observations compared` : ""} loading={!d} />
      </FigureRow>

      <div className="grid gap-3 sm:grid-cols-2 2xl:grid-cols-3" data-testid="scout-cards">
        {d
          ? d.scouts.map((s) => (
              <Card key={s.scout} data-testid={`scout-card-${s.scout}`}>
                <CardHeader className="pb-2">
                  <CardTitle className="text-[14px]">{s.scout_name}</CardTitle>
                  <CardDescription>
                    {s.items_compared} observations · avg gap {gapText(s.avg_time_gap_minutes)}
                  </CardDescription>
                </CardHeader>
                <CardContent className="flex items-end justify-between pt-0">
                  <span className="text-[26px] font-semibold leading-none tabular-nums text-[var(--sd-ink)]">
                    {fmt(s.accuracy, "%")}
                  </span>
                  <span className="text-[11.5px] text-[var(--sd-quiet)] tabular-nums">
                    {s.bed_matches} bed · {s.zone_matches} zone
                  </span>
                </CardContent>
              </Card>
            ))
          : [0, 1].map((i) => (
              <Card key={i} aria-hidden data-skeleton="card">
                <CardHeader className="pb-2"><TextSkeleton width="14ch" /></CardHeader>
                <CardContent className="pt-0"><TextSkeleton width="6ch" /></CardContent>
              </Card>
            ))}
      </div>

      <Card>
        <CardHeader>
          <CardTitle>3D comparison</CardTitle>
          <CardDescription>
            Scout and evaluator totals over the cells the evaluator visited; cells that differ a lot are outlined.
          </CardDescription>
          <div className="flex flex-wrap items-center gap-3 pt-1">
            <FilterSelect
              label="Subject"
              value={subject}
              onChange={setSubject}
              allLabel="All pests and diseases"
              options={subjects}
            />
            <Legend />
          </div>
        </CardHeader>
        <CardContent className="pt-0">
          {d ? <Comparison3D cells={d.cells} /> : <div className="h-[420px] animate-pulse rounded-[var(--sd-radius-lg)] bg-[var(--sd-bg-soft)]" aria-hidden data-skeleton="map" />}
        </CardContent>
      </Card>

      <MatchesCard matches={d ? d.matches : null} open={d?.status === "Open"} />
    </div>
  );
}

function Legend() {
  const item = (color: string, text: string) => (
    <span className="flex items-center gap-1.5 text-[12px] text-[var(--sd-muted)]">
      <span className="h-2.5 w-2.5 rounded-sm" style={{ background: color }} />
      {text}
    </span>
  );
  return (
    <span className="flex flex-wrap items-center gap-3">
      {item(SCOUT_COLOR, "Scout")}
      {item(EVALUATOR_COLOR, "Evaluator")}
      {item(HIGHLIGHT_COLOR, "Differs a lot")}
    </span>
  );
}

function Comparison3D({ cells }: { cells: EvaluationDetail["cells"] }) {
  const mapRef = useRef<maplibregl.Map | null>(null);
  const surfaces = useMemo(() => buildSurfaces(cells), [cells]);
  const latest = useRef(surfaces);
  latest.current = surfaces;

  const apply = useCallback(() => {
    const map = mapRef.current;
    if (!map) return;
    const s = latest.current;
    const prisms = map.getSource("eval-prisms") as maplibregl.GeoJSONSource | undefined;
    if (prisms) {
      prisms.setData(s.prisms);
      (map.getSource("eval-outlines") as maplibregl.GeoJSONSource | undefined)?.setData(s.outlines);
    } else {
      map.addSource("eval-prisms", { type: "geojson", data: s.prisms });
      map.addSource("eval-outlines", { type: "geojson", data: s.outlines });
      map.addLayer({
        id: "eval-prisms",
        type: "fill-extrusion",
        source: "eval-prisms",
        paint: {
          "fill-extrusion-color": ["get", "color"],
          "fill-extrusion-height": ["get", "height"],
          "fill-extrusion-opacity": 0.92,
        },
      });
      map.addLayer({
        id: "eval-outlines",
        type: "line",
        source: "eval-outlines",
        paint: { "line-color": HIGHLIGHT_COLOR, "line-width": 2 },
      });
    }
    if (s.bounds) {
      // Fit after the container has its final size, with room above for the prisms.
      const fit = () => {
        map.resize();
        map.fitBounds(latest.current.bounds ?? s.bounds!, {
          padding: { top: 90, bottom: 40, left: 50, right: 50 }, pitch: 45, bearing: 0, duration: 0, maxZoom: 20,
        });
      };
      fit();
      map.once("idle", fit);
    }
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (map && map.isStyleLoaded?.()) apply();
  }, [surfaces, apply]);

  if (!cells.length) {
    return (
      <p className="flex h-[200px] items-center justify-center text-[13px] text-[var(--sd-muted)]">
        No visited cells to compare{" "}for this subject.
      </p>
    );
  }
  return (
    <div className="h-[420px] overflow-hidden rounded-[var(--sd-radius-lg)]" data-testid="comparison-3d">
      <Map3D
        className="h-full w-full"
        onReady={(map) => {
          mapRef.current = map;
          if (map.isStyleLoaded?.()) apply();
          else map.once("load", apply);
        }}
      />
    </div>
  );
}

const HEAD = "text-[10px] font-semibold uppercase tracking-[0.12em] text-[var(--sd-quiet)]";

function MatchesCard({ matches, open = false }: { matches: EvaluationMatch[] | null; open?: boolean }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>What was compared</CardTitle>
        <CardDescription>
          Each evaluator observation against the scout who last covered that spot. Stale gaps are shown, not penalised.
        </CardDescription>
      </CardHeader>
      <CardContent className="pt-0">
        <Table aria-label="Matches">
          <TableHeader>
            <TableRow>
              <TableHead className={HEAD}>Subject</TableHead>
              <TableHead className={HEAD}>Place</TableHead>
              <TableHead className={HEAD}>Level</TableHead>
              <TableHead className={cn(HEAD, "text-right")}>Scout</TableHead>
              <TableHead className={cn(HEAD, "text-right")}>Evaluator</TableHead>
              <TableHead className={cn(HEAD, "text-right")}>Distance / GPS</TableHead>
              <TableHead className={cn(HEAD, "text-right")}>Time between</TableHead>
              <TableHead className={HEAD}>Outcome</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {matches === null ? (
              <TableRowsSkeleton cols={8} rows={5} />
            ) : matches.length ? (
              matches.map((m, i) => (
                <TableRow key={`${m.scout_entry ?? ""}-${m.evaluator_entry ?? ""}-${m.subject}-${i}`} data-testid="match-row">
                  <TableCell className="text-[13px]">
                    <span className="font-medium text-[var(--sd-ink)]">{m.subject_name ?? m.subject}</span>
                    <span className="block text-[11px] text-[var(--sd-quiet)]">
                      {m.subject_type}{m.stage ? ` · ${m.stage}` : ""} · {m.scout_name}
                    </span>
                  </TableCell>
                  <TableCell className="text-[12.5px] text-[var(--sd-muted)]">{placeOf(m)}</TableCell>
                  <TableCell className="text-[12.5px]">{m.match_level}</TableCell>
                  <TableCell className="text-right text-[13px] tabular-nums">{fmt(m.scout_count)}</TableCell>
                  <TableCell className="text-right text-[13px] tabular-nums">{fmt(m.evaluator_count)}</TableCell>
                  <TableCell className="whitespace-nowrap text-right text-[12.5px] tabular-nums text-[var(--sd-muted)]">
                    {m.distance_m == null
                      ? "—"
                      : `${fmt(m.distance_m, " m")} vs ±${fmt((m.evaluator_gps_accuracy ?? 0) + (m.scout_gps_accuracy ?? 0), " m")}`}
                  </TableCell>
                  <TableCell className="text-right text-[12.5px] tabular-nums text-[var(--sd-muted)]">
                    <span className="inline-flex flex-wrap items-center justify-end gap-1.5">
                      {gapText(m.time_gap_minutes)}
                      {!!m.stale && <Pill text="Stale" color="var(--sd-sev-high)" />}
                    </span>
                  </TableCell>
                  <TableCell>
                    <Pill text={m.outcome} color={OUTCOME_COLOR[m.outcome] ?? "var(--sd-muted)"} />
                  </TableCell>
                </TableRow>
              ))
            ) : (
              <TableRow>
                <TableCell colSpan={8} className="text-[13px] text-[var(--sd-muted)]">
                  {open
                    ? "Not compared yet. The entries are matched against the scouts when the evaluator presses Finish evaluation on the phone."
                    : "No observations were compared."}
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}
