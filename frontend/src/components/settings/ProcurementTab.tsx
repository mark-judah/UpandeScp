/**
 * Settings → Procurement: where the company's chemicals land (the general
 * stores) and which cost centre a purchase books to. Moved off the Procurement
 * page, which now only points here until it is set up.
 *
 * Reuses `SetupCard` and the `procurement_setup` endpoints as they were; this
 * tab owns the company choice and the reload after a save.
 */

import { useCallback, useEffect, useState } from "react";
import { RowsSkeleton } from "@/components/Loading";
import { SetupCard } from "@/components/procurement/SetupCard";
import { useToast } from "@/components/Toast";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { errorText } from "@/lib/errors";
import { getSetup, type ProcurementSetup } from "@/lib/procurement-api";

export function ProcurementTab() {
  const toast = useToast();
  const [setup, setSetup] = useState<ProcurementSetup | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [company, setCompany] = useState("");

  const load = useCallback(async () => {
    setError(null);
    try {
      const s = await getSetup();
      setSetup(s);
      setCompany((prev) =>
        prev && s.companies.some((c) => c.company === prev)
          ? prev
          : (s.companies.find((c) => !c.configured) || s.companies[0])?.company || "",
      );
    } catch (e) {
      setError(errorText(e, "Could not load the procurement settings"));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (error && !setup) {
    return (
      <Card>
        <CardContent className="flex items-center gap-3 py-5 text-sm text-destructive" role="alert">
          {error}
          <Button variant="outline" size="sm" onClick={() => void load()}>
            Retry
          </Button>
        </CardContent>
      </Card>
    );
  }
  if (!setup) {
    return (
      <Card>
        <CardContent className="py-5" aria-busy="true">
          <p className="mb-3 text-base font-medium">General stores</p>
          <RowsSkeleton rows={4} />
        </CardContent>
      </Card>
    );
  }
  if (setup.companies.length === 0) {
    return (
      <Card>
        <CardContent className="py-5 text-sm text-muted-foreground">
          No company has procurement yet, so there are no general stores to set up.
        </CardContent>
      </Card>
    );
  }
  return (
    <SetupCard
      companies={setup.companies}
      company={company}
      onCompanyChange={setCompany}
      allowMultipleItems={setup.allow_multiple_items}
      onSaved={async () => {
        toast.show("General stores saved", "ok");
        await load();
      }}
    />
  );
}
