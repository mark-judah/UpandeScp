/**
 * "Download PDF" of the weekly scouting report, the same report the Friday email
 * carries (per-hectare summary, highest blocks, detail, trend), set in Poppins.
 * A week and a farm are picked with the app's pills; no native selects or dates.
 */
import { useEffect, useMemo, useState } from "react";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { FilterSelect } from "@/components/FilterSelect";
import { WeekPicker, type WeekRange } from "@/components/WeekPicker";
import { call } from "@/lib/frappe";
import { ymd } from "@/lib/utils";

const NS = "upande_scp.serverscripts";
export const PDF_METHOD = `${NS}.notify.weekly_pdf.download_weekly_scouting_pdf`;

export function weeklyPdfUrl(crop: string, weekDay: string, farm: string): string {
  return (
    `/api/method/${PDF_METHOD}?crop=${encodeURIComponent(crop)}` +
    `&week_day=${encodeURIComponent(weekDay)}&farm=${encodeURIComponent(farm)}`
  );
}

/** The Monday of the week just ended. */
export function lastWeek(today = new Date()): WeekRange {
  const wd = (today.getDay() + 6) % 7;
  const mon = new Date(today.getFullYear(), today.getMonth(), today.getDate() - wd - 7);
  const sun = new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() + 6);
  return { from: ymd(mon), to: ymd(sun) };
}

export function WeeklyScoutingPdfCard({ crop }: { crop: string }) {
  const [farms, setFarms] = useState<string[]>([]);
  const [farm, setFarm] = useState("");
  const [week, setWeek] = useState<WeekRange>(() => lastWeek());

  useEffect(() => {
    let live = true;
    call<{ ready: { farm: string }[] }>(`${NS}.reports.block_weekly_report.availability`, { crop })
      .then((r) => live && setFarms((r?.ready ?? []).map((f) => f.farm)))
      .catch(() => live && setFarms([]));
    return () => {
      live = false;
    };
  }, [crop]);

  const href = useMemo(() => weeklyPdfUrl(crop, week.from, farm), [crop, week.from, farm]);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Download className="h-4 w-4" /> Weekly scouting report (PDF)
        </CardTitle>
        <CardDescription>
          The weekly report the email carries, for the week and farm you pick, as a PDF in Poppins.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <WeekPicker value={week} onChange={(w) => setWeek({ from: w.from, to: w.to })} label="Week" />
          <FilterSelect label="Farm" value={farm} onChange={setFarm} options={farms} allLabel="All farms" />
          <Button onClick={() => (window.location.href = href)} disabled={!week.from}>
            <Download className="mr-1.5 h-4 w-4" /> Download PDF
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
