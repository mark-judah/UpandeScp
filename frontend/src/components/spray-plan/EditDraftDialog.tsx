/**
 * Edit a saved draft in the shared plan form (the one both planners use), then save
 * it back with update_draft_plan. Opened from the draft batch, mainly for a plan an
 * approver sent back: the approver's note sits at the top while the planner works.
 *
 * The form opens on the plan's own BOM so the saved chemicals stay as they are; picking
 * another tank mix replaces them, as it does when planning. The draft's own stock
 * reservation is left out of the Available figures. Saving re-runs every check a new
 * plan gets; the plan stays a draft until the batch is submitted again.
 */

import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, Loader2, Save } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { SprayPlanForm } from "@/components/spray-plan/plan-form/SprayPlanForm";
import { useSprayPlanForm } from "@/components/spray-plan/plan-form/useSprayPlanForm";
import {
  fetchCreatorBootstrap,
  fetchDraftPlan,
  updateDraftPlan,
  type CreatorBootstrap,
  type DraftPlanDetail,
  type SentBack,
} from "@/lib/spray-plan-creator-api";
import { fetchSprayProductRates } from "@/lib/spray-rates";
import type { RateLimit } from "@/lib/scouting-api";
import { draftToPlan, placeKindOf, planToUpdate } from "@/lib/draft-edit";
import type { BlockPlan } from "@/lib/open-field";
import { errorText } from "@/lib/errors";
import { cn } from "@/lib/utils";

type Toast = (kind: "ok" | "err" | "loading" | "warn", text: string, autoMs?: number) => number;

interface Loaded {
  detail: DraftPlanDetail;
  boot: CreatorBootstrap;
  plan: BlockPlan;
}

export function EditDraftDialog({
  name,
  sentBack,
  onClose,
  onSaved,
  onToast,
}: {
  /** the draft to edit; null = closed */
  name: string | null;
  sentBack?: SentBack | null;
  onClose: () => void;
  onSaved: () => void;
  onToast: Toast;
}) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!name) return;
    let cancelled = false;
    setLoaded(null);
    setError(null);
    (async () => {
      const detail = await fetchDraftPlan(name);
      const [boot, rates] = await Promise.all([
        fetchCreatorBootstrap(detail.crop || undefined),
        fetchSprayProductRates(
          detail.chemicals.map((c) => c.item_code),
          detail.crop,
        ).catch(() => ({})),
      ]);
      if (!cancelled) setLoaded({ detail, boot, plan: draftToPlan(detail, rates) });
    })().catch((e) => {
      if (!cancelled) setError(errorText(e, "Could not open this draft."));
    });
    return () => {
      cancelled = true;
    };
  }, [name]);

  return (
    <Dialog open={!!name} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90svh] max-w-3xl overflow-y-auto" data-testid="edit-draft-dialog">
        <DialogHeader>
          <DialogTitle className="text-sm">
            Edit {loaded ? loaded.detail.custom_greenhouse : "draft"}
          </DialogTitle>
          <DialogDescription className="text-xs">
            <span className="font-mono">{name}</span> · saving keeps it a draft; submit the
            batch to send it for approval again.
          </DialogDescription>
        </DialogHeader>
        {sentBack && (
          <div className="rounded-md bg-amber-500/10 px-3 py-2 text-xs" data-testid="edit-sent-back-note">
            <div className="text-[0.65rem] font-medium text-amber-800 dark:text-amber-200">
              Sent back by {sentBack.by_name || sentBack.by}
            </div>
            <div className="whitespace-pre-wrap">{sentBack.note}</div>
          </div>
        )}
        {error && (
          <div className="flex items-start gap-1 text-xs text-destructive">
            <AlertTriangle className="mt-[1px] h-3 w-3" />
            <span>{error}</span>
          </div>
        )}
        {!loaded && !error && (
          <div className="flex flex-col gap-3" aria-busy="true" data-skeleton="plan">
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-9 w-full rounded-md" />
            ))}
          </div>
        )}
        {loaded && name && (
          <EditForm
            key={name}
            name={name}
            loaded={loaded}
            onCancel={onClose}
            onSaved={onSaved}
            onToast={onToast}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function EditForm({
  name,
  loaded,
  onCancel,
  onSaved,
  onToast,
}: {
  name: string;
  loaded: Loaded;
  onCancel: () => void;
  onSaved: () => void;
  onToast: Toast;
}) {
  const { detail, boot } = loaded;
  const [plan, setPlan] = useState<BlockPlan>(loaded.plan);
  const [saving, setSaving] = useState(false);
  const [tried, setTried] = useState(false);
  const kind = placeKindOf(detail);
  const farm = detail.farm || "";
  const typedArea = parseFloat(plan.area);
  const areaHa = Number.isFinite(typedArea) && typedArea > 0 ? typedArea : Number(detail.custom_area) || 0;

  const state = useSprayPlanForm({
    place: detail.custom_greenhouse,
    placeKind: kind,
    crop: detail.crop,
    farm,
    areaHa,
    stores: (farm && boot.farm_stores?.[farm]) || null,
    rateLimits: boot.rate_limits as Record<string, RateLimit>,
    value: plan,
    onChange: setPlan,
    defaultScheduledAt: detail.custom_scheduled_application_time || undefined,
    excludePlan: name,
  });

  const forFarm = <T extends { custom_farm?: string | null }>(rows: T[] | undefined) =>
    (rows || []).filter((r) => !farm || !r.custom_farm || r.custom_farm === farm);
  const teams = useMemo(() => forFarm(boot.spray_teams), [boot, farm]); // eslint-disable-line react-hooks/exhaustive-deps
  const kits = useMemo(() => forFarm(boot.kits), [boot, farm]); // eslint-disable-line react-hooks/exhaustive-deps
  // The plan's own BOM first, so the picker shows what the draft was saved with.
  const boms = useMemo(() => {
    const list = forFarm(boot.tank_mixes);
    const own = detail.bom_no;
    return own && !list.some((b) => b.name === own)
      ? [{ name: own, item_name: "This plan's mix, as saved" }, ...list]
      : list;
  }, [boot, farm, detail.bom_no]); // eslint-disable-line react-hooks/exhaustive-deps

  const targetOptions = useMemo(() => {
    const all = new Set<string>([
      ...plan.targets,
      ...(boot.pest_catalog || []).map((p) => p.name),
      ...(boot.disease_catalog || []).map((d) => d.name),
    ]);
    // Chosen targets first, then the rest alphabetically.
    return [...all].sort((a, b) => Number(plan.targets.includes(b)) - Number(plan.targets.includes(a)) || a.localeCompare(b));
  }, [boot, plan.targets]);

  const problems = state.problems;

  const save = async () => {
    setTried(true);
    if (problems.length || saving) return;
    setSaving(true);
    try {
      const r = await updateDraftPlan(name, planToUpdate(detail, plan));
      onToast("ok", `${name} saved. Submit the batch to send it for approval.`);
      for (const w of r?.warnings || []) onToast("warn", w, 8000);
      if (r?.compliance?.status === "Awaiting Override") {
        onToast("warn", "Saved. An SCP General Manager must override before approval.", 8000);
      }
      window.dispatchEvent(new Event("spray-plan:draft-added"));
      onSaved();
    } catch (e) {
      onToast("err", errorText(e, "Could not save this draft."));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <SprayPlanForm
        compact
        state={state}
        teams={teams}
        crop={detail.crop || undefined}
        kits={kits}
        farm={farm || undefined}
        farms={boot.scope?.farms}
        showMethod
        boms={boms}
        showErrors={tried}
        targetsSlot={
          plan.classification ? (
            <div className="flex flex-col gap-1">
              <Label className="text-xs">Targets</Label>
              <div className="flex max-h-32 flex-wrap gap-1.5 overflow-y-auto">
                {targetOptions.map((t) => {
                  const on = plan.targets.includes(t);
                  return (
                    <button
                      key={t}
                      type="button"
                      aria-pressed={on}
                      onClick={() => state.setTargets((cur) => (cur.includes(t) ? cur.filter((x) => x !== t) : [...cur, t]))}
                      className={cn(
                        "rounded-full border px-2 py-0.5 text-[0.7rem] transition-colors",
                        on ? "border-primary bg-primary text-primary-foreground" : "bg-muted hover:bg-muted/70",
                      )}
                    >
                      {t}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null
        }
      />
      {tried && problems.length > 0 && (
        <ul className="text-xs text-[var(--sd-data-red)]" role="alert" data-testid="edit-problems">
          {problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}
      <div className="sticky bottom-0 -mx-6 -mb-6 flex justify-end gap-2 border-t bg-background px-6 py-3">
        <Button type="button" variant="outline" size="sm" onClick={onCancel} disabled={saving}>
          Cancel
        </Button>
        <Button type="button" size="sm" onClick={() => void save()} disabled={saving} data-testid="save-draft">
          {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
          Save changes
        </Button>
      </div>
    </div>
  );
}
