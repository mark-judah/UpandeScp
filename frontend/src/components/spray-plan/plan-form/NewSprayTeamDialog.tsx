/**
 * "New spray team" from the plan form's "+": a team name, its farm (prefilled with the
 * plan's), and the people, found with the same leave-aware employee search the team
 * editor uses. The first person added becomes the Supervisor (each can be re-roled);
 * a team needs one. Saves a real Spray Team through `create_spray_team`, which checks
 * the user may manage that farm, and hands the team back so the plan can pick it.
 */
import { useEffect, useState } from "react";
import { Loader2, Save, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { FilterSelect } from "@/components/FilterSelect";
import { TeamMembersEditor } from "@/components/teams/TeamMembersEditor";
import { createSprayTeam, type SprayTeam, type TeamMember } from "@/lib/teams-api";

export function NewSprayTeamDialog({
  open,
  onOpenChange,
  farm,
  farms,
  crop,
  onDate,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** the plan's farm: the team's farm to start with */
  farm?: string;
  /** farms the user may put a team on (the farm pill shows when there is a choice) */
  farms?: string[];
  crop?: string;
  /** yyyy-mm-dd plan date: members' leave is shown from it */
  onDate?: string;
  onCreated: (team: SprayTeam) => void;
}) {
  const [name, setName] = useState("");
  const [teamFarm, setTeamFarm] = useState(farm || "");
  const [members, setMembers] = useState<TeamMember[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setName("");
      setTeamFarm(farm || "");
      setMembers([]);
      setError(null);
    }
  }, [open, farm]);

  const farmOptions = [...new Set([...(farms || []), ...(farm ? [farm] : [])])];
  const supervisor = members.find((m) => m.role === "Supervisor");
  const problem = !name.trim()
    ? "Give the team a name."
    : !teamFarm
      ? "Pick the farm."
      : !supervisor
        ? "Add a supervisor: the first person you add becomes one."
        : null;

  const save = async () => {
    if (problem) return;
    setSaving(true);
    setError(null);
    try {
      const saved = await createSprayTeam(
        name.trim(),
        teamFarm,
        members.map((m) => ({ employee: m.employee, role: m.role })),
        crop,
      );
      onCreated(saved);
      onOpenChange(false);
    } catch (e) {
      setError((e as Error)?.message || "Could not create the team");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !saving && onOpenChange(v)}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Users className="h-4 w-4 text-muted-foreground" />
            New spray team
          </DialogTitle>
          <DialogDescription>
            The team is saved for every future plan on the farm and picked for this one.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-wrap items-end gap-3">
          <div className="flex min-w-[12rem] flex-1 flex-col gap-1">
            <Label htmlFor="new-team-name" className="text-xs">Team name</Label>
            <Input id="new-team-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. North block team" />
          </div>
          <div className="flex flex-col gap-1">
            <Label className="text-xs">Farm</Label>
            <FilterSelect
              label="Farm"
              value={teamFarm}
              onChange={(v) => {
                if (v !== teamFarm) setMembers([]); // employees come from the farm's company
                setTeamFarm(v);
              }}
              options={farmOptions}
              disabled={farmOptions.length <= 1}
            />
          </div>
        </div>

        <p className="text-xs text-muted-foreground" data-testid="team-supervisor">
          Supervisor:{" "}
          <span className="font-medium text-foreground">{supervisor ? supervisor.employee_name : "none yet"}</span>
        </p>

        <TeamMembersEditor
          members={members}
          onChange={setMembers}
          farm={teamFarm || null}
          crop={crop}
          onDate={onDate}
          newMemberRole={(cur) => (cur.some((m) => m.role === "Supervisor") ? "Sprayer" : "Supervisor")}
        />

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
            Create team
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
