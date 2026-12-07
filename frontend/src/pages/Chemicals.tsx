/**
 * Crop Protection > Chemicals: the spray-product catalogue (rates, codes, targets,
 * ingredients) and which products are still in use. It used to be a Settings tab;
 * Settings is configuration, and this is a working page.
 *
 * "Review unused products" lists what has not been sprayed on any farm for a year (and
 * foliars never planned) and retires it from the plan pickers: reversible, nothing deleted.
 */
import { useState } from "react";
import { Archive } from "lucide-react";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { ChemicalsTab } from "@/components/settings/ChemicalsTab";
import { UnusedProductsDialog } from "@/components/chemicals/UnusedProductsDialog";

export function Chemicals({ initialCrop }: { initialCrop?: string } = {}) {
  void initialCrop; // the catalogue is site-wide: one product list for every crop
  const [reviewOpen, setReviewOpen] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  return (
    <div className="flex min-h-svh flex-col">
      <PageHeader title="Chemicals" eyebrow="Rates · Codes · Targets · Unused products">
        <Button variant="outline" size="sm" onClick={() => setReviewOpen(true)}>
          <Archive className="h-3.5 w-3.5" />
          Review unused products
        </Button>
      </PageHeader>
      <section className="px-4 py-4 md:px-6">
        <div className="mb-3 rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
          <span className="font-medium text-foreground">Site-wide.</span> One product list serves
          every crop.
        </div>
        <ChemicalsTab reloadKey={reloadKey} />
      </section>
      <UnusedProductsDialog
        open={reviewOpen}
        onOpenChange={setReviewOpen}
        onChanged={() => setReloadKey((k) => k + 1)}
      />
    </div>
  );
}

export default Chemicals;
