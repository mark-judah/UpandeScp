/**
 * The one-off question before a company can run a cycle: where do the chemicals
 * land? One general store (then which two stores, and which cost centre the
 * purchase books to), or straight into each farm's own store.
 *
 * Pure rules are exported (`setupProblems`, `setupPayload`) so they are tested
 * without drawing anything.
 */
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { FilterSelect } from "@/components/FilterSelect";
import { SearchSelect, type SearchOption } from "@/components/SearchSelect";
import { TogglePill } from "@/components/TogglePill";
import { errorText } from "@/lib/errors";
import {
  saveSetup,
  setupOptions,
  type SetupCompany,
  type SetupOptions,
} from "@/lib/procurement-api";

export interface SetupDraft {
  single: boolean;
  chemical: string;
  /** "" = the same store as the chemical one. */
  fertilizer: string;
  costCenter: string;
}

/** What is still missing before Save can run; [] when it can. */
export function setupProblems(d: SetupDraft): string[] {
  if (!d.single) return [];
  const out: string[] = [];
  if (!d.chemical) out.push("Choose the chemical general store.");
  if (!d.costCenter) out.push("Choose the cost centre the purchase books to.");
  return out;
}

export function setupPayload(company: string, d: SetupDraft) {
  if (!d.single) return { company, single_general_store: false };
  return {
    company,
    single_general_store: true,
    chemical_general_store: d.chemical,
    fertilizer_general_store: d.fertilizer || d.chemical,
    cost_center: d.costCenter,
  };
}

export function draftFrom(row?: SetupCompany | null): SetupDraft {
  if (!row) return { single: true, chemical: "", fertilizer: "", costCenter: "" };
  const chem = row.chemical_general_store || "";
  const fert = row.fertilizer_general_store || "";
  return {
    single: !!row.single_general_store || !row.configured,
    chemical: chem,
    fertilizer: fert && fert !== chem ? fert : "",
    costCenter: row.cost_center || "",
  };
}

export function SetupCard({
  companies,
  company,
  onCompanyChange,
  allowMultipleItems,
  onSaved,
  onCancel,
}: {
  companies: SetupCompany[];
  company: string;
  onCompanyChange: (c: string) => void;
  allowMultipleItems: boolean;
  onSaved: () => void | Promise<void>;
  onCancel?: () => void;
}) {
  const row = companies.find((c) => c.company === company) || null;
  const [draft, setDraft] = useState<SetupDraft>(() => draftFrom(row));
  const [opts, setOpts] = useState<SetupOptions | null>(null);
  const [optsError, setOptsError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    setDraft(draftFrom(companies.find((c) => c.company === company)));
    setSaveError(null);
  }, [company, companies]);

  useEffect(() => {
    if (!company) return;
    let alive = true;
    setOpts(null);
    setOptsError(null);
    setupOptions(company)
      .then((o) => alive && setOpts(o))
      .catch((e) => alive && setOptsError(errorText(e)));
    return () => {
      alive = false;
    };
  }, [company]);

  const problems = setupProblems(draft);
  // Searchable: every greenhouse is a warehouse and has a cost centre, so a
  // company has hundreds of each — far too many to scroll.
  const warehouses: SearchOption[] = (opts?.warehouses || []).map((w) => ({
    value: w.name,
    label: w.name,
    hint: w.farm || undefined,
  }));
  const costCenters: SearchOption[] = (opts?.cost_centers || []).map((c) => ({ value: c.name, label: c.name }));

  async function save() {
    setSaving(true);
    setSaveError(null);
    try {
      await saveSetup(setupPayload(company, draft));
      await onSaved();
    } catch (e) {
      setSaveError(errorText(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card>
      <CardContent className="flex flex-col gap-4 py-5">
        <div>
          <h2 className="text-base font-medium">General stores</h2>
          <p className="text-sm text-muted-foreground">
            Where received chemicals land, and the cost centre a purchase books to. Procurement
            needs this answered before the first cycle; you can change it here at any time.
          </p>
        </div>

        {companies.length > 1 && (
          <div className="flex items-center gap-2">
            <span className="text-sm text-muted-foreground">Company</span>
            <FilterSelect
              label="Company"
              value={company}
              onChange={onCompanyChange}
              options={companies.map((c) => c.company)}
            />
          </div>
        )}
        {companies.length === 1 && <p className="text-sm font-medium">{company}</p>}

        <div className="flex flex-col gap-2">
          <p id="setup-question" className="text-sm font-medium">
            Do you receive all chemicals into one general store?
          </p>
          <div role="group" aria-labelledby="setup-question" className="flex gap-2">
            <TogglePill pressed={draft.single} onPressedChange={() => setDraft((d) => ({ ...d, single: true }))}>
              Yes
            </TogglePill>
            <TogglePill pressed={!draft.single} onPressedChange={() => setDraft((d) => ({ ...d, single: false }))}>
              No
            </TogglePill>
          </div>
        </div>

        {draft.single ? (
          <div className="flex flex-col gap-3">
            {optsError && (
              <p role="alert" className="text-sm text-destructive">
                Couldn't load the stores and cost centres: {optsError}
              </p>
            )}
            <Field label="Chemical general store">
              <SearchSelect
                ariaLabel="Chemical general store"
                className="w-80"
                value={draft.chemical || null}
                onChange={(v) => setDraft((d) => ({ ...d, chemical: v || "" }))}
                options={warehouses}
                placeholder="Choose a store"
                noneLabel={null}
                disabled={!opts}
              />
            </Field>
            <Field label="Fertilizer general store">
              <SearchSelect
                ariaLabel="Fertilizer general store"
                className="w-80"
                value={draft.fertilizer || null}
                onChange={(v) => setDraft((d) => ({ ...d, fertilizer: v || "" }))}
                options={warehouses}
                placeholder="Same as the chemical store"
                noneLabel="Same as the chemical store"
                disabled={!opts}
              />
            </Field>
            <Field label="Cost centre">
              <SearchSelect
                ariaLabel="Cost centre"
                className="w-80"
                value={draft.costCenter || null}
                onChange={(v) => setDraft((d) => ({ ...d, costCenter: v || "" }))}
                options={costCenters}
                placeholder="Choose a cost centre"
                noneLabel={null}
                disabled={!opts}
              />
            </Field>
            <p className="text-xs text-muted-foreground">
              Foliar and fertilizer items are ordered into the fertilizer store;
              everything else into the chemical store. The purchase books to the cost
              centre.
            </p>
          </div>
        ) : (
          <div className="flex flex-col gap-2 text-sm">
            <p>
              Stock goes straight to each farm's own store when it is received, so the
              Allocation and Transfer steps are skipped.
            </p>
            {!allowMultipleItems && (
              <p role="alert" className="text-amber-700 dark:text-amber-400">
                The order needs one row per chemical per farm. Buying Settings must allow
                the same item more than once — ask your accounts or ERPNext administrator
                to turn it on.
              </p>
            )}
          </div>
        )}

        {saveError && (
          <p role="alert" className="text-sm text-destructive">
            {saveError}
          </p>
        )}
        {problems.length > 0 && <p className="text-xs text-muted-foreground">{problems[0]}</p>}

        <div className="flex gap-2">
          <Button disabled={saving || problems.length > 0 || !company} onClick={() => void save()}>
            Save
          </Button>
          {onCancel && (
            <Button variant="outline" onClick={onCancel}>
              Cancel
            </Button>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="w-44 text-sm text-muted-foreground">{label}</span>
      {children}
    </div>
  );
}
