# Pest confirmation and the submittable Scouting Entry: migration note

## What changes on `bench migrate`

* `Scouting Entry` becomes submittable (`is_submittable = 1`; SCP General Manager and
  System Manager get submit and cancel, scouts get submit). Existing rows keep
  `docstatus = 0`. Nothing mass-updates them. No column is added to the entry table
  (`docstatus` already exists), so the 4.5M-row table is not rebuilt.
* `Scouting Entry Photo` gains `stage`, `kind` and `notice` (small child table).
* New doctypes: Pest Confirmation Rule (+ Stage, Feature child tables), Pest
  Confirmation (+ Check child table).
* Post-model-sync patch `create_pest_confirmation_workflow` creates the Workflow
  (Pending, Awaiting Verification, Verified, Rejected) and its states and actions.
  Idempotent; `confirmation.ensure_workflow()` can be re-run.
* Scheduler: `pest_mail.notify_observation_photos` every 5 minutes.
* Restart web and workers after migrate (hooks and doctype meta).

## Rules for readers and writers

* Treat `docstatus` 0 and 1 the same. Exclude only 2 (cancelled) if you filter at all.
  Nothing in the app filters Scouting Entry on `docstatus = 0` or `= 1`.
* New entries: submitted at sync when no pest row (count above 0) matches an enabled
  Pest Confirmation Rule; otherwise they stay draft until every assignment is Verified
  or Rejected, then they are submitted.
* A submitted entry cannot be saved again. Code that must add to one writes the child
  row directly (as `pest_image._record_on_entry` already does) or uses `db_set`.
  `frappe.delete_doc` on a submitted entry needs cancel first (or `force=True`).
* Seeds and migration scripts that `insert` entries still create drafts; that is fine.

## Rollout order

1. Deploy server, migrate, restart.
2. Managers create Pest Confirmation Rules (desk: Pest Confirmation Rule) for the pests
   to confirm. Until a rule exists every entry is submitted at sync, as before.
3. Release the scout app that reads `get_confirmation_rules` / `get_my_confirmations`.
