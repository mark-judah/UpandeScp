/**
 * One predator's profile: its stages, the pests it targets, and the kill rate of every active
 * ingredient on it. Ingredients that kill (IOBC class 3-4) are listed apart from the friendly ones
 * (class 1-2), with the share of the population killed and how long the residue stays harmful.
 * A general manager can add, change and remove rows and stages; others read.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { Trash2, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { SearchSelect } from "@/components/SearchSelect";
import { useToast } from "@/components/Toast";
import { errorText } from "@/lib/errors";
import {
  deletePredatorImpact, fetchPredatorProfile, savePredatorImpact, setPredatorStages,
  type PredatorImpact, type PredatorProfile,
} from "@/lib/biologicals-planning-api";

function ImpactTable({ title, hint, rows, canEdit, onDelete, onEdit }: {
  title: string; hint: string; rows: PredatorImpact[]; canEdit: boolean;
  onDelete: (r: PredatorImpact) => void; onEdit: (r: PredatorImpact) => void;
}) {
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm">{title} <span className="font-normal text-muted-foreground">({rows.length})</span></CardTitle>
        <CardDescription>{hint}</CardDescription>
      </CardHeader>
      <CardContent className="overflow-auto p-0">
        <table className="w-full text-xs">
          <thead>
            <tr className="text-left text-[0.65rem] uppercase tracking-wide text-muted-foreground">
              <th className="px-4 py-1.5">Active ingredient</th><th>Stage</th><th>Class</th>
              <th className="text-right">Killed</th><th className="text-right">Residue days</th><th>Checked</th><th />
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={`${r.ingredient}-${r.stage ?? ""}`} className="border-t border-border/40" data-testid="impact-row">
                <td className="px-4 py-1.5 font-medium">{r.ingredient}</td>
                <td>{r.stage || "All stages"}</td>
                <td>{r.impact_class}</td>
                <td className="text-right tabular-nums">{r.mortality_pct}%</td>
                <td className="text-right tabular-nums">{r.persistence_days || "—"}</td>
                <td>{r.verified ? "Yes" : "Estimate"}</td>
                <td className="whitespace-nowrap pr-3 text-right">
                  {canEdit && (
                    <>
                      <Button variant="ghost" size="sm" onClick={() => onEdit(r)}>Edit</Button>
                      <Button variant="ghost" size="icon" aria-label={`Remove ${r.ingredient}`} onClick={() => onDelete(r)}>
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </>
                  )}
                </td>
              </tr>
            ))}
            {!rows.length && <tr><td colSpan={7} className="px-4 py-4 text-muted-foreground">None recorded.</td></tr>}
          </tbody>
        </table>
      </CardContent>
    </Card>
  );
}

export function PredatorProfileTab({ predators }: { predators: string[] }) {
  const toast = useToast();
  const [predator, setPredator] = useState("");
  const [profile, setProfile] = useState<PredatorProfile | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({ ingredient: "", stage: "", impact_class: "", mortality: "", days: "", source: "" });

  useEffect(() => {
    if (!predator && predators.length) setPredator(predators[0]);
  }, [predators, predator]);

  const load = useCallback(() => {
    if (!predator) return;
    fetchPredatorProfile(predator).then((p) => { setProfile(p); setError(null); }).catch((e) => setError(errorText(e)));
  }, [predator]);
  useEffect(load, [load]);

  const kills = useMemo(() => (profile?.impacts ?? []).filter((i) => i.effect === "kills"), [profile]);
  const friendly = useMemo(() => (profile?.impacts ?? []).filter((i) => i.effect !== "kills"), [profile]);

  async function run(fn: () => Promise<unknown>, ok: string) {
    try {
      await fn();
      toast.show(ok, "ok");
      load();
    } catch (e) {
      toast.show(errorText(e), "err");
    }
  }

  const edit = (r: PredatorImpact) =>
    setForm({
      ingredient: r.ingredient, stage: r.stage ?? "", impact_class: r.impact_class, mortality: String(r.mortality_pct),
      days: String(r.persistence_days || ""), source: r.source ?? "",
    });
  const save = () =>
    run(async () => {
      await savePredatorImpact({
        predator, ingredient: form.ingredient, impact_class: form.impact_class, stage: form.stage || null,
        mortality_pct: form.mortality === "" ? null : Number(form.mortality),
        persistence_days: form.days === "" ? null : Number(form.days), source: form.source || null, verified: false,
      });
      setForm({ ingredient: "", stage: "", impact_class: "", mortality: "", days: "", source: "" });
    }, "Kill rate saved");

  const stageNames = profile?.stages.map((s) => s.stage) ?? [];
  const canSave = !!form.ingredient && !!form.impact_class;
  const ingredientOptions = [...new Set([...(profile?.impacts.map((i) => i.ingredient) ?? []), ...(profile?.no_data ?? [])])].sort();

  return (
    <div className="flex flex-col gap-4" data-testid="predator-profile">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="font-medium">Predator</span>
        <div className="w-64">
          <SearchSelect ariaLabel="Predator" value={predator || null} options={predators.map((p) => ({ value: p, label: p }))}
            onChange={(v) => setPredator(v ?? "")} noneLabel={null} />
        </div>
        {profile?.scientific_name && <span className="italic text-muted-foreground">{profile.scientific_name}</span>}
        {profile?.item && <Badge variant="outline" className="text-[0.6rem]">Stock item: {profile.item}</Badge>}
      </div>
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}

      {profile && (
        <>
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm">Stages</CardTitle>
              <CardDescription>Every life stage kept for this predator. Kill rates can be set per stage.</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-wrap items-center gap-2 text-xs">
              {stageNames.map((s) => (
                <span key={s} className="flex items-center gap-1 rounded-full border bg-muted px-2 py-0.5">
                  {s}
                  {profile.can_edit && (
                    <button type="button" aria-label={`Remove stage ${s}`}
                      onClick={() => run(() => setPredatorStages(predator, stageNames.filter((x) => x !== s)), "Stage removed")}>
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </span>
              ))}
              {profile.can_edit && (
                <div className="w-44">
                  <SearchSelect ariaLabel="Add stage" value={null} placeholder="Add a stage" noneLabel={null}
                    options={profile.stage_options.filter((s) => !stageNames.includes(s)).map((s) => ({ value: s, label: s }))}
                    onChange={(v) => v && run(() => setPredatorStages(predator, [...stageNames, v]), "Stage added")} />
                </div>
              )}
              {profile.targets.length > 0 && (
                <span className="ml-auto text-muted-foreground">
                  Eats: {profile.targets.map((t) => t.pest).join(", ")}
                </span>
              )}
            </CardContent>
          </Card>

          <ImpactTable title="Kills it" hint="Moderately harmful or harmful (class 3-4). The share killed is a class estimate unless a measured figure is recorded."
            rows={kills} canEdit={profile.can_edit} onEdit={edit}
            onDelete={(r) => run(() => deletePredatorImpact(predator, r.ingredient, r.stage), "Row removed")} />
          <ImpactTable title="Friendly to it" hint="Harmless or slightly harmful (class 1-2)."
            rows={friendly} canEdit={profile.can_edit} onEdit={edit}
            onDelete={(r) => run(() => deletePredatorImpact(predator, r.ingredient, r.stage), "Row removed")} />

          {profile.can_edit && (
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm">Add or change a kill rate</CardTitle>
                <CardDescription>
                  {profile.no_data.length} active ingredients have no kill rate for this predator yet. Saving here marks the row as an estimate.
                </CardDescription>
              </CardHeader>
              <CardContent className="grid gap-2 text-xs sm:grid-cols-3">
                <SearchSelect ariaLabel="Active ingredient" value={form.ingredient || null} placeholder="Active ingredient" noneLabel={null}
                  options={ingredientOptions.map((i) => ({ value: i, label: i }))} onChange={(v) => setForm({ ...form, ingredient: v ?? "" })} />
                <SearchSelect ariaLabel="Stage" value={form.stage || null} placeholder="All stages" noneLabel="All stages"
                  options={stageNames.map((s) => ({ value: s, label: s }))} onChange={(v) => setForm({ ...form, stage: v ?? "" })} />
                <SearchSelect ariaLabel="Class" value={form.impact_class || null} placeholder="Class" noneLabel={null}
                  options={profile.classes.map((c) => ({ value: c, label: c }))} onChange={(v) => setForm({ ...form, impact_class: v ?? "" })} />
                <Input aria-label="Percent killed" placeholder="Percent killed (blank = class estimate)" inputMode="decimal" value={form.mortality}
                  onChange={(e) => setForm({ ...form, mortality: e.target.value })} />
                <Input aria-label="Residue days" placeholder="Residue harmful for (days)" inputMode="numeric" value={form.days}
                  onChange={(e) => setForm({ ...form, days: e.target.value })} />
                <Input aria-label="Source" placeholder="Source" value={form.source} onChange={(e) => setForm({ ...form, source: e.target.value })} />
                <div className="sm:col-span-3"><Button size="sm" disabled={!canSave} onClick={save}>Save kill rate</Button></div>
              </CardContent>
            </Card>
          )}
        </>
      )}
    </div>
  );
}
