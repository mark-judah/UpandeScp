/**
 * Biologicals (predators): whether this site uses them, and which Item Groups hold them.
 *
 * The Biologicals pages are listed only once the switch is on, at least one Item Group is
 * linked here and a Predator has a stock item inside it; Biological Applicators also needs
 * population for the crop (releases, requests, duties or predator counts on its farms).
 * Server: serverscripts/biologicals/availability.py. Saved on its own: it does not travel
 * with the settings bundle.
 */
import { useEffect, useMemo, useState } from "react";
import { Bug } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { SearchInput } from "@/components/SearchInput";
import { TextSkeleton } from "@/components/Loading";
import { useToast } from "@/components/Toast";
import { fetchBiologicalSetup, saveBiologicalSetup, type BiologicalSetup } from "@/lib/biologicals-planning-api";
import { errorText } from "@/lib/errors";
import { cn } from "@/lib/utils";

/** Where the setup stands, in words (pure, for the card and its test). */
export function setupStatus(s: Pick<BiologicalSetup, "uses_predators" | "groups" | "predators_linked" | "crops">): string {
  if (!s.uses_predators) return "Predators are switched off: the Biological pages are hidden.";
  if (!s.groups.length) return "Link an Item Group to show the Biological pages.";
  if (!s.predators_linked) return "No predator has a stock item in the linked groups yet: the pages stay hidden.";
  if (!s.crops.length) return "Set up. Biological Applicators appears for a crop once it has a request, release or predator count.";
  return `Set up. Biological Applicators is listed for ${s.crops.join(", ")}.`;
}

export function BiologicalsCard() {
  const toast = useToast();
  const [data, setData] = useState<BiologicalSetup | null>(null);
  const [uses, setUses] = useState(true);
  const [groups, setGroups] = useState<string[]>([]);
  const [term, setTerm] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const apply = (d: BiologicalSetup) => {
    setData(d);
    setUses(d.uses_predators);
    setGroups(d.groups);
  };

  useEffect(() => {
    fetchBiologicalSetup().then(apply).catch((e) => setError(errorText(e)));
  }, []);

  const dirty = !!data && (uses !== data.uses_predators || groups.join("|") !== data.groups.join("|"));
  const shown = useMemo(() => {
    const q = term.trim().toLowerCase();
    return (data?.item_groups ?? []).filter((g) => !q || g.toLowerCase().includes(q) || groups.includes(g));
  }, [data, term, groups]);

  const toggle = (g: string) => setGroups((cur) => (cur.includes(g) ? cur.filter((x) => x !== g) : [...cur, g]));

  const save = async () => {
    setSaving(true);
    try {
      apply(await saveBiologicalSetup(uses, groups));
      toast.show("Biological setup saved.", "ok");
    } catch (e) {
      toast.show(errorText(e, "Could not save the biological setup."), "err");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base">
          <Bug className="h-4 w-4 text-muted-foreground" />
          Biologicals (predators)
        </CardTitle>
        <CardDescription>
          If this site releases predators, link them to an Item Group. The Biological pages appear once
          a predator's stock item sits in a linked group, and Biological Applicators for each crop that
          has population, whether its places are beds, trees or hexas.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4 pt-0">
        {error ? <div className="text-xs text-destructive">{error}</div> : null}
        {!data && !error ? <TextSkeleton width="30ch" /> : null}
        {data ? (
          <>
            <div className="flex items-center gap-3">
              <Checkbox id="bio_uses_predators" checked={uses} onCheckedChange={(v) => setUses(Boolean(v))} />
              <Label htmlFor="bio_uses_predators" className="cursor-pointer text-xs font-semibold">
                This site uses predators
              </Label>
            </div>
            <div className={cn("flex flex-col gap-2", !uses && "pointer-events-none opacity-50")}>
              <span className="text-[10px] font-medium uppercase tracking-[0.14em] text-[var(--sd-quiet)]">
                Biological Item Groups
              </span>
              <SearchInput value={term} onChange={setTerm} placeholder="Find an Item Group…" aria-label="Find an Item Group" />
              <div className="flex max-h-48 flex-wrap gap-1.5 overflow-y-auto" role="group" aria-label="Biological Item Groups">
                {shown.map((g) => {
                  const on = groups.includes(g);
                  return (
                    <button
                      key={g}
                      type="button"
                      aria-pressed={on}
                      onClick={() => toggle(g)}
                      className={cn(
                        "rounded-full px-2.5 py-1 text-[12px] font-medium transition-colors",
                        on
                          ? "bg-[var(--sd-ink)] text-[var(--sd-paper,white)]"
                          : "text-[var(--sd-muted)] shadow-[inset_0_0_0_1px_var(--sd-line)] hover:text-[var(--sd-ink)]",
                      )}
                    >
                      {g}
                    </button>
                  );
                })}
                {!shown.length ? <span className="text-xs text-muted-foreground">No Item Group matches.</span> : null}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <Button size="sm" onClick={save} disabled={!dirty || saving}>
                {saving ? "Saving…" : "Save"}
              </Button>
              <span className="text-[12.5px] text-[var(--sd-muted)]">
                {data.predators} predators, {data.predators_linked} in the linked groups.{" "}
                {setupStatus({ uses_predators: data.uses_predators, groups: data.groups, predators_linked: data.predators_linked, crops: data.crops })}
              </span>
            </div>
          </>
        ) : null}
      </CardContent>
    </Card>
  );
}
