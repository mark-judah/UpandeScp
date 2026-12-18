/**
 * Settings → Zero tolerance.
 *
 * A pest or disease marked here must never go unnoticed or unverified, per crop:
 *  - any find at all counts (a count above zero, or any disease record);
 *  - the scout app will not save it without a photo, and the server refuses an
 *    entry that declares none;
 *  - managers get an instant alert that carries the photo, so the find is
 *    verified before anyone reacts.
 *
 * Also here: which trap pests need a photo (moved off the General tab), and the
 * per-pest confirmation rules, read-only (they are edited on their desk form).
 * The flag is a column on each crop's Pest Filter / Disease Filter row, so a
 * crop only lists what it already scouts.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { Bug, Camera, ClipboardCheck, Loader2, Save, ShieldAlert } from "lucide-react";
import { RowsSkeleton } from "@/components/Loading";
import { useToast } from "@/components/Toast";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { TrapPhotoCard, type TrapPhotoRule } from "@/components/settings/TrapPhotoCard";
import { errorText } from "@/lib/errors";
import { saveTrapPhotoRules } from "@/lib/settings-api";
import {
  changesBetween,
  fetchZeroTolerance,
  saveZeroTolerance,
  type ZeroToleranceCrop,
  type ZeroToleranceItem,
  type ZeroToleranceSettings,
} from "@/lib/zero-tolerance-api";

/** `draft` with the one row switched. */
export function withFlag(
  draft: ZeroToleranceCrop[],
  crop: string,
  kind: "pest" | "disease",
  row: string,
  on: boolean,
): ZeroToleranceCrop[] {
  const flip = (items: ZeroToleranceItem[]) =>
    items.map((i) => (i.row === row ? { ...i, zero_tolerance: on ? 1 : 0 } : i));
  return draft.map((c) =>
    c.crop !== crop
      ? c
      : kind === "pest"
        ? { ...c, pests: flip(c.pests) }
        : { ...c, diseases: flip(c.diseases) },
  );
}

function FlagGrid({
  title,
  items,
  idPrefix,
  onToggle,
}: {
  title: string;
  items: ZeroToleranceItem[];
  idPrefix: string;
  onToggle: (row: string, on: boolean) => void;
}) {
  if (items.length === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      <p className="text-xs font-semibold text-muted-foreground">{title}</p>
      <div className="grid grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-3">
        {items.map((i) => {
          const id = `${idPrefix}_${i.row}`;
          return (
            <div key={i.row} className="flex items-center gap-3 rounded-lg border bg-card p-3">
              <Checkbox id={id} checked={i.zero_tolerance !== 0} onCheckedChange={(v) => onToggle(i.row, Boolean(v))} />
              <Label htmlFor={id} className="cursor-pointer truncate text-xs font-semibold">
                {i.name}
              </Label>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** `crop` is the route crop: on a crop's page only its list shows. */
export function ZeroToleranceTab({
  crop,
  trapPests,
  trapRules,
  onTrapRulesSaved,
}: {
  crop?: string;
  trapPests: string[];
  trapRules: TrapPhotoRule[];
  onTrapRulesSaved?: (rules: TrapPhotoRule[]) => void;
}) {
  const toast = useToast();
  const [loaded, setLoaded] = useState<ZeroToleranceSettings | null>(null);
  const [draft, setDraft] = useState<ZeroToleranceCrop[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [rules, setRules] = useState<TrapPhotoRule[]>(trapRules);
  // The settings bundle may land after this tab is drawn, or change after a save.
  const savedRules = JSON.stringify(trapRules);
  useEffect(() => setRules(JSON.parse(savedRules)), [savedRules]);
  const [savingRules, setSavingRules] = useState(false);

  const load = useCallback(() => {
    setLoadError(null);
    fetchZeroTolerance(crop || undefined)
      .then((s) => {
        setLoaded(s);
        setDraft(s.crops);
      })
      .catch((e) => setLoadError(errorText(e, "Could not load zero tolerance settings")));
  }, [crop]);

  useEffect(load, [load]);

  const changes = useMemo(() => (loaded ? changesBetween(loaded.crops, draft) : []), [loaded, draft]);
  const rulesDirty = JSON.stringify(rules) !== JSON.stringify(trapRules);

  const save = async () => {
    setSaving(true);
    try {
      await saveZeroTolerance(changes);
      toast.show("Zero tolerance saved", "ok");
      setLoaded((l) => (l ? { ...l, crops: draft } : l));
    } catch (e) {
      toast.show(errorText(e, "Could not save zero tolerance"), "err");
    } finally {
      setSaving(false);
    }
  };

  const saveRules = async () => {
    setSavingRules(true);
    try {
      await saveTrapPhotoRules(rules);
      toast.show("Trap photo rules saved", "ok");
      onTrapRulesSaved?.(rules);
    } catch (e) {
      toast.show(errorText(e, "Could not save the trap photo rules"), "err");
    } finally {
      setSavingRules(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <ShieldAlert className="h-4 w-4 text-muted-foreground" />
            Zero tolerance
          </CardTitle>
          <CardDescription>
            Any find of these counts, whatever its size: the scout must photograph it before the
            observation can be saved, and managers get an instant alert with the photo so the find
            is verified before anyone reacts. It replaces setting a per-hectare line of 0.01 to mean
            &ldquo;alert on any&rdquo;.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-5">
          {loadError ? (
            <div role="alert" className="flex items-center gap-3 text-sm text-destructive">
              {loadError}
              <Button variant="outline" size="sm" onClick={load}>
                Retry
              </Button>
            </div>
          ) : !loaded ? (
            <div aria-busy="true">
              <RowsSkeleton rows={4} />
            </div>
          ) : draft.length === 0 ? (
            <p className="text-xs text-muted-foreground">No pests or diseases are set up for this crop yet.</p>
          ) : (
            draft.map((c) => (
              <section key={c.crop} className="flex flex-col gap-3" aria-label={`${c.crop} zero tolerance`}>
                {draft.length > 1 || !crop ? <h3 className="text-sm font-semibold">{c.crop}</h3> : null}
                <FlagGrid
                  title="Pests"
                  items={c.pests}
                  idPrefix={`zt_pest_${c.crop}`}
                  onToggle={(row, on) => setDraft((d) => withFlag(d, c.crop, "pest", row, on))}
                />
                <FlagGrid
                  title="Diseases"
                  items={c.diseases}
                  idPrefix={`zt_disease_${c.crop}`}
                  onToggle={(row, on) => setDraft((d) => withFlag(d, c.crop, "disease", row, on))}
                />
              </section>
            ))
          )}
          {loaded && draft.length > 0 ? (
            <div className="flex justify-end">
              <Button onClick={() => void save()} disabled={saving || changes.length === 0}>
                {saving ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <Save className="mr-1 h-4 w-4" />}
                Save zero tolerance
              </Button>
            </div>
          ) : null}
        </CardContent>
      </Card>

      <div className="flex flex-col gap-2">
        <TrapPhotoCard pests={trapPests} rules={rules} onChange={setRules} />
        {rulesDirty ? (
          <div className="flex justify-end">
            <Button onClick={() => void saveRules()} disabled={savingRules}>
              {savingRules ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <Camera className="mr-1 h-4 w-4" />}
              Save trap photo rules
            </Button>
          </div>
        ) : null}
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <ClipboardCheck className="h-4 w-4 text-muted-foreground" />
            Confirmation rules
          </CardTitle>
          <CardDescription>
            Pests whose finds are held as a draft until the scout records a lab check and a manager
            verifies it. Zero tolerance never holds an entry back, so a count is always recorded. Edit
            the rules on their{" "}
            <a className="underline" href="/app/pest-confirmation-rule">
              desk form
            </a>
            .
          </CardDescription>
        </CardHeader>
        <CardContent>
          {!loaded ? (
            <RowsSkeleton rows={2} />
          ) : loaded.confirmation_rules.length === 0 ? (
            <p className="text-xs text-muted-foreground">No confirmation rules yet.</p>
          ) : (
            <ul className="grid grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-3">
              {loaded.confirmation_rules.map((r) => (
                <li key={r.pest} className="flex flex-col gap-0.5 rounded-lg border bg-card p-3 text-xs">
                  <span className="flex items-center gap-1.5 font-semibold">
                    <Bug className="h-3.5 w-3.5 text-muted-foreground" />
                    {r.pest}
                  </span>
                  <span className="text-muted-foreground">
                    {[r.photo_required ? "Photo" : "", r.lab_required ? "Lab check" : ""].filter(Boolean).join(" + ") ||
                      "No requirement"}
                    {r.enabled ? "" : " · off"}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
