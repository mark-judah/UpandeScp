/**
 * The greenhouse risk profile on the Reports page: one card per profile set up for the crop
 * (profiles are data, so a crop without one shows nothing). Company, farm and week are
 * FilterSelect pills; Excel and PDF download the grid, Email sends it to you, and "Enter
 * scores" opens the grid of by-hand parameters.
 */
import { useEffect, useMemo, useState } from "react";
import { Download, FileSpreadsheet, Mail, PenLine } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { FilterSelect } from "@/components/FilterSelect";
import { RiskScoresDialog } from "@/components/risk/RiskScoresDialog";
import { useToast } from "@/components/Toast";
import { errorText } from "@/lib/errors";
import {
  emailRiskReport, riskDownloadUrl, riskOptions, riskProfiles,
  type RiskOptions, type RiskProfile,
} from "@/lib/risk-api";

/** One link per request: a navigation to a download endpoint keeps the page. */
function startDownload(url: string) {
  const a = document.createElement("a");
  a.href = url;
  a.download = "";
  document.body.appendChild(a);
  a.click();
  a.remove();
}

export function RiskProfileCard({ crop }: { crop: string }) {
  const toast = useToast();
  const [profiles, setProfiles] = useState<RiskProfile[] | null>(null);
  const [opts, setOpts] = useState<RiskOptions | null>(null);
  const [company, setCompany] = useState("");
  const [farm, setFarm] = useState("");
  const [week, setWeek] = useState("");
  const [scores, setScores] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!crop) return;
    let live = true;
    riskProfiles(crop).then((p) => live && setProfiles(p)).catch(() => live && setProfiles([]));
    riskOptions(crop)
      .then((o) => {
        if (!live) return;
        setOpts(o);
        setCompany(o.companies[0] || "");
        setWeek(o.default_week);
      })
      .catch(() => {});
    return () => { live = false; };
  }, [crop]);

  const farms = useMemo(
    () => (opts?.farms || []).filter((f) => !company || f.company === company).map((f) => f.farm),
    [opts, company],
  );
  useEffect(() => {
    if (farms.length && !farms.includes(farm)) setFarm(farms[0]);
  }, [farms, farm]);

  if (!profiles?.length) return null;
  const profile = profiles[0];
  const weekLabels = Object.fromEntries((opts?.weeks || []).map((w) => [w.value, w.label]));
  const ready = !!(farm && week);

  const email = async () => {
    setBusy(true);
    try {
      const r = await emailRiskReport(crop, farm, week);
      toast.show(`${profile.title} sent to ${r.to}.`, "ok");
    } catch (e) {
      toast.show(errorText(e, "Email failed."), "err");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="p-4 flex flex-col gap-3" data-testid="risk-profile-card">
      <CardHeader className="p-0">
        <CardTitle>{profile.title}</CardTitle>
        <CardDescription>
          Each greenhouse scored on traps, scouting, spraying and the checks entered by hand, with its risk band.
          Pick a farm and week.
        </CardDescription>
      </CardHeader>
      <CardContent className="p-0 flex flex-col gap-2 mt-auto">
        <div className="flex flex-wrap items-center gap-2">
          {(opts?.companies.length || 0) > 1 && (
            <FilterSelect label="Company" value={company} onChange={setCompany} options={opts?.companies || []} />
          )}
          <FilterSelect label="Farm" value={farm} onChange={setFarm} options={farms} disabled={!farms.length} />
          <FilterSelect
            label="Week"
            value={week}
            onChange={setWeek}
            options={(opts?.weeks || []).map((w) => w.value)}
            format={(v) => weekLabels[v] || v}
            disabled={!opts}
          />
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" disabled={!ready} onClick={() => startDownload(riskDownloadUrl("xlsx", crop, farm, week))}>
            <FileSpreadsheet className="h-3.5 w-3.5" />Excel
          </Button>
          <Button size="sm" variant="outline" disabled={!ready} onClick={() => startDownload(riskDownloadUrl("pdf", crop, farm, week))}>
            <Download className="h-3.5 w-3.5" />PDF
          </Button>
          <Button size="sm" variant="outline" disabled={!ready || busy} onClick={email}>
            <Mail className="h-3.5 w-3.5" />Email me
          </Button>
          <Button size="sm" disabled={!ready || !profile.manual.length} onClick={() => setScores(true)}>
            <PenLine className="h-3.5 w-3.5" />Enter scores
          </Button>
        </div>
        <Label className="text-[0.7rem] font-normal text-muted-foreground">
          Sent automatically to a company&apos;s people when scheduled in Settings, Scheduled reports.
        </Label>
      </CardContent>
      <RiskScoresDialog open={scores} onOpenChange={setScores} crop={crop} farm={farm} week={week} />
    </Card>
  );
}
