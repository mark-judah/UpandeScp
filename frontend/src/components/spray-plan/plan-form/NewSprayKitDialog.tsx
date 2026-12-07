/**
 * "New spray kit" from the plan form's "+": a kit name and the warehouse its work
 * orders issue to (a Work In Progress store of the farm). The warehouse starts as the
 * one the farm's other kits use. Saves through `create_spray_kit` and hands the kit
 * back so the plan can pick it.
 */
import { useEffect, useState } from "react";
import { Loader2, Save, Wrench } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { FilterSelect } from "@/components/FilterSelect";
import {
  createSprayKit, fetchKitWarehouseOptions, type CreatorKit, type KitWarehouseOptions,
} from "@/lib/spray-plan-creator-api";

export function NewSprayKitDialog({
  open,
  onOpenChange,
  farm,
  crop,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  farm: string;
  crop?: string;
  onCreated: (kit: CreatorKit) => void;
}) {
  const [name, setName] = useState("");
  const [warehouse, setWarehouse] = useState("");
  const [options, setOptions] = useState<KitWarehouseOptions | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setName("");
    setWarehouse("");
    setError(null);
    setOptions(null);
    fetchKitWarehouseOptions(farm, crop)
      .then((o) => {
        if (!alive) return;
        setOptions(o);
        setWarehouse(o.default || (o.warehouses.length === 1 ? o.warehouses[0] : ""));
      })
      .catch((e) => {
        if (!alive) return;
        setOptions({ warehouses: [], default: null });
        setError((e as Error)?.message || "Could not load the farm's warehouses");
      });
    return () => {
      alive = false;
    };
  }, [open, farm, crop]);

  const problem = !name.trim() ? "Give the kit a name." : !warehouse ? "Pick the warehouse." : null;

  const save = async () => {
    if (problem) return;
    setSaving(true);
    setError(null);
    try {
      const kit = await createSprayKit(name.trim(), warehouse, farm, crop);
      onCreated(kit);
      onOpenChange(false);
    } catch (e) {
      setError((e as Error)?.message || "Could not create the kit");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !saving && onOpenChange(v)}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Wrench className="h-4 w-4 text-muted-foreground" />
            New spray kit
          </DialogTitle>
          <DialogDescription>
            A sprayer set-up of {farm}. The warehouse is where its work orders issue the tank mix.
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-1">
            <Label htmlFor="new-kit-name" className="text-xs">Kit name</Label>
            <Input id="new-kit-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Knapsack kit 3" />
          </div>
          <div className="flex flex-col gap-1">
            <Label className="text-xs">Warehouse</Label>
            {options ? (
              options.warehouses.length ? (
                <FilterSelect label="Warehouse" value={warehouse} onChange={setWarehouse} options={options.warehouses} />
              ) : (
                <p className="text-xs text-muted-foreground">{farm} has no warehouse a kit can issue to yet.</p>
              )
            ) : (
              <Skeleton className="h-9 w-48 rounded-full" aria-busy="true" data-skeleton="kit-warehouse" />
            )}
          </div>
        </div>
        {error && (
          <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={saving} onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="button" disabled={!!problem || saving} title={problem || undefined} onClick={save}>
            {saving ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Save className="mr-1.5 h-3.5 w-3.5" />}
            Create kit
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
