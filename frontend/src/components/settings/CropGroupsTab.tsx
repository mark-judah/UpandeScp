/**
 * Settings ▸ Crop groups. Which crops sit together behind one section of the app
 * (server: common/crop_groups.py, doctype SCP Crop Group).
 *
 * * The groups: rename, switch on/off, reorder, pick crops, delete a manual one.
 *   Each crop shows its scouting unit and the group it is in; a crop already in
 *   another group, or (once a group has a unit) on another unit, is disabled,
 *   saying why (the server refuses both too).
 * * Copy from Production (only where upande_production is installed): pick
 *   Production Sections or Production Crop Groups, preview what would change,
 *   then apply. Rerunnable; manual groups are never touched.
 * * Production crop links: which Production crop each scouted crop is — what
 *   Copy from Production groups by. Crops are never matched by name.
 *
 * Saving refreshes the app's group store, so the switcher and routes follow at once.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  Copy,
  Layers,
  Link2,
  Plus,
  Trash2,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { FilterSelect } from "@/components/FilterSelect";
import { RowsSkeleton } from "@/components/Loading";
import { useToast } from "@/components/Toast";
import { errorText } from "@/lib/errors";
import { cn } from "@/lib/utils";
import {
  cropGroupsApi,
  cropBlockReason,
  refreshCropGroups,
  unitWord,
  type CopyPlan,
  type CopySource,
  type CropGroup,
  type CropGroupSettings,
  type SettingsCrop,
} from "@/lib/crop-groups";
import { useConfirm } from "@/components/Confirm";

const SOURCES: CopySource[] = ["Production Section", "Production Crop Group"];

/** The crops of a group, as a pill opening a checklist with each crop's unit. */
export function GroupCropPicker({
  crops,
  value,
  onChange,
  disabled,
  groupName = null,
}: {
  crops: SettingsCrop[];
  value: string[];
  onChange: (next: string[]) => void;
  disabled?: boolean;
  /** The group being edited (null for a new one): its own crops stay pickable. */
  groupName?: string | null;
}) {
  const chosen = crops.filter((c) => value.includes(c.crop));
  const text = chosen.length ? chosen.map((c) => c.label).join(", ") : "Pick crops";
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          aria-label="Crops in this group"
          className="inline-flex h-9 w-full min-w-0 items-center justify-between gap-2 rounded-md border bg-background px-3 text-left text-sm disabled:opacity-50"
        >
          <span className={cn("truncate", !chosen.length && "text-muted-foreground")}>{text}</span>
          <ChevronDown className="h-4 w-4 shrink-0 opacity-50" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 p-1.5">
        <div role="listbox" aria-multiselectable aria-label="Crops" className="max-h-72 overflow-y-auto">
          {crops.map((c) => {
            const on = value.includes(c.crop);
            const reason = cropBlockReason(c, chosen, groupName);
            const elsewhere = c.group && c.group !== groupName ? c.group : "";
            return (
              <div
                key={c.crop}
                role="option"
                aria-selected={on}
                aria-disabled={reason ? true : undefined}
                title={reason ?? undefined}
                data-testid={`group-crop-${c.slug}`}
                onClick={() => {
                  if (reason) return;
                  onChange(on ? value.filter((x) => x !== c.crop) : [...value, c.crop]);
                }}
                className={cn(
                  "flex items-center gap-2 rounded-md px-2 py-1.5 text-sm",
                  reason ? "cursor-not-allowed opacity-45" : "cursor-pointer hover:bg-muted",
                )}
              >
                <Checkbox checked={on} disabled={!!reason} tabIndex={-1} aria-hidden className="pointer-events-none" />
                <span className="min-w-0 flex-1 truncate">{c.label}</span>
                <span className="shrink-0 text-[11px] text-muted-foreground">
                  {elsewhere ? `in ${elsewhere} · ` : ""}
                  {c.primary_unit ? unitWord(c.primary_unit) : "unit not known yet"}
                </span>
              </div>
            );
          })}
        </div>
      </PopoverContent>
    </Popover>
  );
}

function SourceBadge({ group }: { group: CropGroup }) {
  if (group.source === "Manual") return <Badge variant="outline">Manual</Badge>;
  return (
    <Badge variant="secondary" title={`${group.source}: ${group.source_name}`}>
      From {group.source === "Production Section" ? "section" : "crop group"} {group.source_name}
    </Badge>
  );
}

interface Draft {
  group_name: string;
  crops: string[];
  enabled: boolean;
  rate_basis: RateBasis;
}

type RateBasis = "" | "Hectarage" | "Water";

const RATE_BASIS_FARM_RULE = "Farm rule (blocks by area, greenhouses by water)";

function GroupRow({
  group,
  crops,
  first,
  last,
  busy,
  onSave,
  onMove,
  onDelete,
}: {
  group: CropGroup;
  crops: SettingsCrop[];
  first: boolean;
  last: boolean;
  busy: boolean;
  onSave: (d: Draft) => void;
  onMove: (dir: -1 | 1) => void;
  onDelete: () => void;
}) {
  const [draft, setDraft] = useState<Draft>({
    group_name: group.group_name,
    crops: group.crops,
    enabled: !!group.enabled,
    rate_basis: group.rate_basis ?? "",
  });
  useEffect(() => {
    setDraft({
      group_name: group.group_name,
      crops: group.crops,
      enabled: !!group.enabled,
      rate_basis: group.rate_basis ?? "",
    });
  }, [group]);
  const dirty =
    draft.group_name.trim() !== group.group_name ||
    draft.enabled !== !!group.enabled ||
    draft.rate_basis !== (group.rate_basis ?? "") ||
    draft.crops.join("|") !== group.crops.join("|");
  const unit = crops.find((c) => draft.crops.includes(c.crop) && c.primary_unit)?.primary_unit;

  return (
    <div
      data-testid="crop-group-row"
      className="grid grid-cols-1 items-center gap-2 rounded-lg border bg-card p-3 md:grid-cols-[auto_minmax(10rem,14rem)_1fr_auto]"
    >
      <div className="flex items-center gap-1">
        <Button size="icon" variant="ghost" className="h-7 w-7" disabled={first || busy} onClick={() => onMove(-1)} aria-label="Move up">
          <ArrowUp className="h-3.5 w-3.5" />
        </Button>
        <Button size="icon" variant="ghost" className="h-7 w-7" disabled={last || busy} onClick={() => onMove(1)} aria-label="Move down">
          <ArrowDown className="h-3.5 w-3.5" />
        </Button>
        <Checkbox
          checked={draft.enabled}
          onCheckedChange={(v) => setDraft({ ...draft, enabled: !!v })}
          aria-label={`${group.group_name} enabled`}
          className="ml-1"
        />
      </div>
      <div className="flex min-w-0 flex-col gap-1">
        <Input
          value={draft.group_name}
          onChange={(e) => setDraft({ ...draft, group_name: e.target.value })}
          aria-label="Group name"
          className="h-9"
        />
        <div className="flex flex-wrap items-center gap-1.5">
          <SourceBadge group={group} />
          {unit ? <span className="text-[11px] text-muted-foreground">scouted by {unitWord(unit).slice(0, -1)}</span> : null}
        </div>
        <div className="flex flex-col gap-0.5 text-[11px] text-muted-foreground">
          Dose chemicals by
          <FilterSelect
            label="Dose chemicals by"
            value={draft.rate_basis}
            onChange={(v) => setDraft({ ...draft, rate_basis: v as RateBasis })}
            options={["Hectarage", "Water"]}
            allLabel={RATE_BASIS_FARM_RULE}
            format={(o) => (o === "Hectarage" ? "Area" : o)}
            className="w-full"
          />
        </div>
      </div>
      <GroupCropPicker
        crops={crops}
        value={draft.crops}
        groupName={group.group_name}
        onChange={(next) => setDraft({ ...draft, crops: next })}
      />
      <div className="flex items-center justify-end gap-1.5">
        <Button size="sm" disabled={!dirty || busy || !draft.group_name.trim()} onClick={() => onSave(draft)}>
          Save
        </Button>
        {group.source === "Manual" ? (
          <Button size="icon" variant="ghost" className="h-8 w-8" disabled={busy} onClick={onDelete} aria-label={`Delete ${group.group_name}`}>
            <Trash2 className="h-4 w-4" />
          </Button>
        ) : null}
      </div>
    </div>
  );
}

const ACTION_WORD: Record<CopyPlan["groups"][number]["action"], string> = {
  create: "New",
  update: "Update",
  unchanged: "No change",
  conflict: "Skipped",
};

export function CopyPreview({ plan, labelOf }: { plan: CopyPlan; labelOf: (crop: string) => string }) {
  const names = (list: string[]) => list.map(labelOf).join(", ");
  return (
    <div className="flex flex-col gap-2" data-testid="copy-preview">
      {plan.groups.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          Nothing to copy: no {plan.source} holds a Production crop linked to a scouted crop.
        </p>
      ) : (
        plan.groups.map((g) => (
          <div key={`${g.source_name}|${g.group_name}`} className="rounded-md border bg-[var(--sd-bg-soft)] px-3 py-2 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant={g.action === "conflict" ? "destructive" : g.action === "unchanged" ? "outline" : "secondary"}>
                {ACTION_WORD[g.action]}
              </Badge>
              <span className="font-medium">{g.group_name}</span>
              {g.unit ? <span className="text-[11px] text-muted-foreground">{unitWord(g.unit)}</span> : null}
            </div>
            <div className="mt-1 text-xs text-muted-foreground">
              {names(g.crops)}
              {g.added.length && g.action === "update" ? ` · adds ${names(g.added)}` : ""}
              {g.removed.length ? ` · removes ${names(g.removed)}` : ""}
            </div>
            {g.note ? <div className="mt-1 text-xs text-muted-foreground">{g.note}</div> : null}
          </div>
        ))
      )}
      {plan.unmapped.length ? (
        <div className="rounded-md border border-dashed px-3 py-2 text-xs text-muted-foreground">
          <span className="font-medium text-foreground">Unmapped Production crops</span> (no scouted crop is
          linked to them, so they are left out):{" "}
          {plan.unmapped.map((u) => `${u.source_name}: ${u.field_crops.join(", ")}`).join(" · ")}
        </div>
      ) : null}
      {plan.skipped?.length ? (
        <div className="rounded-md border border-dashed px-3 py-2 text-xs text-muted-foreground" data-testid="copy-skipped">
          <span className="font-medium text-foreground">Already in another group</span> (a crop is in one group
          only, so these stay where they are):{" "}
          {plan.skipped.map((s) => `${labelOf(s.crop)} in ${s.group_name}`).join(" · ")}
        </div>
      ) : null}
      {plan.stale.length ? (
        <div className="text-xs text-muted-foreground">
          No longer in Production, will be switched off: {plan.stale.map((s) => s.group_name).join(", ")}
        </div>
      ) : null}
      {Object.keys(plan.autolinked).length ? (
        <div className="text-xs text-muted-foreground">
          Production links filled from the items:{" "}
          {Object.entries(plan.autolinked).map(([c, fc]) => `${labelOf(c)} → ${fc}`).join(", ")}
        </div>
      ) : null}
    </div>
  );
}

export function CropGroupsTab() {
  const confirm = useConfirm();
  const toast = useToast();
  const [data, setData] = useState<CropGroupSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [newDraft, setNewDraft] = useState<Draft | null>(null);
  const [source, setSource] = useState<CopySource>("Production Section");
  const [plan, setPlan] = useState<CopyPlan | null>(null);

  const load = useCallback(() => {
    setError(null);
    return cropGroupsApi
      .load()
      .then(setData)
      .catch((e) => setError(errorText(e, "Failed to load crop groups")));
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const labelOf = useMemo(() => {
    const m = new Map((data?.crops ?? []).map((c) => [c.crop, c.label]));
    return (c: string) => m.get(c) ?? c;
  }, [data]);

  const run = async (what: string, fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
      await load();
      await refreshCropGroups();
      toast.show(what);
    } catch (e) {
      toast.show(errorText(e, "That did not save"), "err");
    } finally {
      setBusy(false);
    }
  };

  if (error) return <p className="text-sm text-destructive">{error}</p>;
  if (!data)
    return (
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Crop groups</CardTitle>
        </CardHeader>
        <CardContent>
          <RowsSkeleton rows={4} />
        </CardContent>
      </Card>
    );

  const groups = data.groups;
  const manage = data.can_manage;
  const move = (i: number, dir: -1 | 1) => {
    const order = groups.map((g) => g.name);
    const [g] = order.splice(i, 1);
    order.splice(i + dir, 0, g);
    void run("Order saved", () => cropGroupsApi.reorder(order));
  };

  return (
    <div className="flex flex-col gap-4">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Layers className="h-4 w-4 text-muted-foreground" />
            Crop groups
          </CardTitle>
          <CardDescription>
            Crops that sit together behind one section of the app, with a crop dropdown on every page.
            With no enabled group each crop has its own section, as before; a crop in no group always
            keeps its own. Crops scouted on different units (zones, triads, trees) cannot share a group.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-2">
          {groups.length === 0 && !newDraft ? (
            <p className="text-xs text-muted-foreground">No crop groups yet.</p>
          ) : null}
          {groups.map((g, i) => (
            <GroupRow
              key={g.name}
              group={g}
              crops={data.crops}
              first={i === 0}
              last={i === groups.length - 1}
              busy={busy || !manage}
              onMove={(dir) => move(i, dir)}
              onSave={(d) =>
                void run(`${d.group_name.trim()} saved`, () =>
                  cropGroupsApi.save({ name: g.name, group_name: d.group_name.trim(), crops: d.crops, enabled: d.enabled, rate_basis: d.rate_basis }),
                )
              }
              onDelete={async () => {
                const ok = await confirm({
                  title: `Delete the crop group ${g.group_name}?`,
                  body: "Its crops keep their own sections.",
                  action: "Delete group",
                });
                if (!ok) return;
                void run(`${g.group_name} deleted`, () => cropGroupsApi.remove(g.name));
              }}
            />
          ))}
          {newDraft ? (
            <div className="grid grid-cols-1 items-center gap-2 rounded-lg border border-dashed p-3 md:grid-cols-[minmax(10rem,14rem)_1fr_auto]">
              <Input
                autoFocus
                placeholder="Group name, e.g. Pivots"
                value={newDraft.group_name}
                onChange={(e) => setNewDraft({ ...newDraft, group_name: e.target.value })}
                aria-label="New group name"
                className="h-9"
              />
              <GroupCropPicker crops={data.crops} value={newDraft.crops} onChange={(next) => setNewDraft({ ...newDraft, crops: next })} />
              <div className="flex gap-1.5">
                <Button
                  size="sm"
                  disabled={busy || !newDraft.group_name.trim() || !newDraft.crops.length}
                  onClick={() =>
                    void run(`${newDraft.group_name.trim()} added`, async () => {
                      await cropGroupsApi.save({ group_name: newDraft.group_name.trim(), crops: newDraft.crops, enabled: true });
                      setNewDraft(null);
                    })
                  }
                >
                  Add
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setNewDraft(null)}>
                  Cancel
                </Button>
              </div>
            </div>
          ) : manage ? (
            <div>
              <Button size="sm" variant="outline" onClick={() => setNewDraft({ group_name: "", crops: [], enabled: true, rate_basis: "" })}>
                <Plus className="h-4 w-4" />
                New group
              </Button>
            </div>
          ) : null}
        </CardContent>
      </Card>

      {data.production_available && manage ? (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Copy className="h-4 w-4 text-muted-foreground" />
              Copy from Production
            </CardTitle>
            <CardDescription>
              One group per Production Section (Phases, Pivots) or per Production Crop Group, holding the
              scouted crops linked to its Production crops. Run it again whenever Production changes: it
              updates the groups it made and never touches the ones made here by hand.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <FilterSelect
                label="Copy from"
                value={source}
                onChange={(v) => {
                  setSource((v as CopySource) || "Production Section");
                  setPlan(null);
                }}
                options={SOURCES}
                format={(o) => (o === "Production Section" ? "Production Sections" : "Production Crop Groups")}
              />
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    setPlan(await cropGroupsApi.copy(source, false));
                  } catch (e) {
                    toast.show(errorText(e, "Preview failed"), "err");
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                Preview
              </Button>
              <Button
                size="sm"
                disabled={busy || !plan || plan.source !== source}
                onClick={() =>
                  void run("Copied from Production", async () => {
                    setPlan(await cropGroupsApi.copy(source, true));
                  })
                }
              >
                Apply
              </Button>
            </div>
            {plan ? <CopyPreview plan={plan} labelOf={labelOf} /> : (
              <p className="text-xs text-muted-foreground">Preview first: nothing changes until you apply.</p>
            )}
          </CardContent>
        </Card>
      ) : null}

      {data.production_available ? (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Link2 className="h-4 w-4 text-muted-foreground" />
              Production crop of each scouted crop
            </CardTitle>
            <CardDescription>
              What Copy from Production groups by. Filled from the items where they decide it; set the
              rest here. Crops are never matched by name.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-1.5">
            {data.crops.map((c) => (
              <div key={c.crop} className="grid grid-cols-[1fr_auto_auto] items-center gap-3 rounded-md border bg-[var(--sd-bg-soft)] px-3 py-1.5">
                <span className="truncate text-sm font-medium">{c.label}</span>
                <span className="text-[11px] text-muted-foreground">{c.primary_unit ? unitWord(c.primary_unit) : "unit not known yet"}</span>
                <FilterSelect
                  label={`${c.label} Production crop`}
                  value={c.production_field_crop}
                  allLabel="Not linked"
                  options={data.field_crops}
                  disabled={busy || !manage}
                  onChange={(v) =>
                    void run(`${c.label} linked`, () => cropGroupsApi.setProductionCrop(c.crop, v))
                  }
                />
              </div>
            ))}
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
