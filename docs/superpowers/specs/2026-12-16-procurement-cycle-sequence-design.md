# Procurement cycle: sequence, general stores, adjust up or down

**Date:** 2026-12-16
**Status:** design. Awaiting the owner's approval.
**Amends:** `2026-08-17-chemical-procurement-cycle-design.md` and `2026-10-12-finance-procurement-cost-centre-budget-design.md`.

## Why

The owner finds the cycle opaque. An end-to-end audit on 2026-12-16 found these problems:

- **No sequence is enforced.**
  - 4 of the 9 statuses are never set.
  - Every step runs in any order. A cycle can be consolidated empty. An allocation can be published with no Material Request and nothing received.
  - A re-publish after transfer clears the `transferred` flags, which allows a double transfer.
- **No visible stage.** The page never says where the cycle is, who it waits on, or what comes next.
- **The general store is found by name.**
  - The name is `General Chemical Store - <abbr>`, and there is no setting.
  - Fertilizer is ordered into the chemical store.
  - Live has no such warehouse, so live cannot open a cycle at all.
- **Consolidation can only cut.** An increase is silently capped at the requested total. A blank or negative figure zeroes the line.
- **Anyone can approve their own request.** Any planner on a farm can approve that farm's requirement, including their own.
- **The Material Request books to no real cost centre.** Rows carry no cost centre, so they fall back to `Main - KR`.

## Decisions (owner, 2026-12-16)

| # | Decision |
|---|---|
| D1 | **Who runs it:** the existing **SCP General Manager** role opens the cycle and reviews each farm's requirement. Planners (SCP Spray Plan Creator) enter and submit their farm's figures. No planner approves a requirement. |
| D2 | **Company is not asked for:** it is taken from the GM's visible companies. A picker appears only when the GM sees more than one company. |
| D3 | **General stores are a setting, chosen in a setup step.** A new table in Scouting and Crop Protection Settings has one row per company:<br>• **One general store?** (Yes/No)<br>• **Chemical general store** (Link Warehouse)<br>• **Fertilizer general store** (Link Warehouse; may be the same as the chemical one)<br>• **Cost centre** (Link Cost Center, leaf): the purchase books here<br>Foliar and fertilizer items go to the fertilizer store; everything else goes to the chemical store. The name match is removed. A patch fills the table from the old `General Chemical Store - <abbr>` warehouses where they exist. |
| D3a | **Setup step.** Until the company has a row, the Procurement page opens on a setup card instead of the tabs. The card asks "Do you receive all chemicals into one general store?", then asks for the two stores and the cost centre. Only the SCP General Manager sees the card; others see "Procurement is not set up yet — ask your General Manager". The same fields stay editable in the settings. |
| D3b | **No general store (answer No).** Purchases deliver straight to each farm's own chemical or fertilizer store. The Allocated and Transferred steps are skipped, because stock already lands where it is used. The MR then needs one row per item × farm, which requires Buying Settings "Allow Item to be added multiple times". The setup card checks this and says so when it is off; SCP does not change it. |
| D4 | **Adjust, not reduce:** the GM can raise or cut each chemical. An increase is split across farms **in proportion to what each farm requested**, exactly as a cut is. |
| D5 | **Strict sequence**, below. Every endpoint checks the cycle's status. |

## The sequence

| # | Status | Who acts | What happens | Gate to the next step |
|---|---|---|---|---|
| 1 | **Collecting** | Planners; the GM | Planners enter their farm's figures and submit. The GM approves or rejects each farm (a rejection needs a reason; the planner then amends). | The GM clicks **Close collecting**. This is refused while any submitted requirement is undecided. Drafts are left out, and their planners are told. |
| 2 | **Consolidation** | GM | Totals per chemical, with money. The GM adjusts each line up or down and **locks** it. | **Raise order** is enabled only when every line is locked. **Reopen collecting** is allowed from this step only. |
| 3 | **Ordered** | Purchasing | **One** Material Request is raised as a draft. With one general store, there is a row per chemical, delivering to the chemical or fertilizer general store and booked to the general store's cost centre with an expense account and rate. Without one, there is a row per chemical × farm, delivering to the farm's store on the farm's cost centre. Purchasing submits it, then raises the PO. | Moves on automatically when the first Purchase Receipt against the MR is submitted, or when the GM clicks **Mark received**. |
| 4 | **Received** | GM | The received quantities come from the Purchase Receipts linked to the cycle's MRs. The `received` map that nothing used to fill is replaced. The GM sees ordered vs received per chemical. | **Publish allocation.** |
| 5 | **Allocated** | GM | The received quantities are split per farm, in whole steps. The split can be republished while nothing has been transferred. | **Transfer to farm stores.** |
| 6 | **Transferred** | GM, keepers | One Stock Entry per farm and store kind. Each entry's `transferred` flag and link are saved as it is submitted, so a failure part-way can be retried safely. | **Close.** |
| 7 | **Closed** | | Read only. The consumption-vs-allocation report runs against it. | |

Old statuses are migrated by a patch:

| Old | New |
|---|---|
| Draft, Planner Review | Collecting |
| GM Review | Consolidation |
| Approved | Ordered |

The dead statuses are removed from the select list.

**Rules that fall out of this:**
- A requirement can only be created, saved or submitted while the cycle is Collecting.
- A line can only be adjusted while the cycle is in Consolidation.
- Publishing is refused once any row is transferred.
- Consolidating with nothing approved is refused, with words that say why.
- One open cycle per company per period. The end date must not be before the start date.

## Adjust (D4)

- **Modes:**
  - **New total**: any figure of 0 or more.
  - **Percent change**: a signed percentage, e.g. +20 or −15, with a floor of −100.
  - A blank or negative new total is refused, not zeroed.
- **Server and client:**
  - `_resolve_reduction` becomes `_resolve_adjustment`, with no upper clamp.
  - The client mirror `resolveReduction` changes the same way, and its tests follow.
- **Apportionment:**
  - `apportion.py` uses the adjusted total as the distributable, instead of `min(total, basis)`. The basis supplies the ratio only.
  - Credits still conserve. An increase creates no debt, the same as a cut.
- **No requests:** a line no farm requested has no ratio, so it cannot be raised. It is refused with a message.
- **Notice:** every farm whose figure moves is told by how much, in which direction and by whom (the existing `log_change`).

## The page

- **Step bar** across the top: the 7 steps, with done and current marked. The current step says who it is waiting on and what the next action is.
- **Tabs follow the steps**, with plain names: Requirements, Review, Consolidation, Order, Allocation, General stores.
- **Disabled buttons say why**, for example "Lock every line first (3 open)".
- **Confirmations** on Close collecting, Lock, Raise order, Publish, Transfer and Close.
- **The lock button gets a label.**
- **Units on every figure.** Consolidation shows the rate and value per line.
- **List calls stop swallowing errors.** A failed load reads as a failure, not as "No cycle open".
- **New cycle dialog:**
  - The name is prefilled as "`<Month> <Year>`".
  - The date range is checked.
  - It shows the two general stores the cycle will use. If the setting is empty, it links to the settings.

## Notifications

Each stage change tells the next actor:

| Event | Who is told |
|---|---|
| Collecting opened | The planners |
| A requirement is submitted | The GM |
| Collecting closed | The planners, including which drafts were left out |
| Order raised | Purchasing users of the company |
| Received | The GM |
| Allocated | Farm planners and store keepers |
| Transferred | Receiving store keepers |

## Out of scope

- The consumption-based `suggested_qty`.
- Per-item step overrides.
- Budgets. The existing B3/B5 behaviour stays, now fed by the per-farm MRs.

## Tests

- **Pure:**
  - the adjustment resolves up and down;
  - an increase is apportioned by ratio;
  - credits conserve on an increase;
  - a line with no request is refused.
- **DB, rolled back:**
  - each out-of-order call is refused;
  - the status migration;
  - the store setting routes fertilizer;
  - one MR, booked to the general store's cost centre (one-store mode) or per farm (no-store mode);
  - the setup card appears until the company is configured;
  - received is read from the PR;
  - publish is refused after transfer;
  - a part-way transfer failure can be retried.
- **Test safety:** the endpoints commit inside themselves today, so the DB tests stub `frappe.db.commit` the way the audit run did.
- **Vitest:** the step bar's states and `resolveAdjustment`.

## Practice cycles (training on live)

Users must be able to rehearse the whole cycle on the live site without touching stock, purchasing or the ledger.

- **A practice cycle is an ordinary cycle with `is_practice = 1`**, opened from "New cycle → Practice run". The page shows a "Practice" pill on the cycle and on every step. Practice cycles never count toward the one-open-cycle-per-period rule.
- **It posts nothing to ERPNext.** The steps that would create ERPNext documents are simulated:
  - **Raise order** shows the Material Request that *would* be raised (the rows, stores, cost centre and value) and moves to Ordered. No MR is created.
  - **Received** gets a "Simulate delivery" button that receives the ordered quantities. The GM can edit them to practise a short delivery. No Purchase Receipt is read or created.
  - **Publish** computes and stores the split as usual. These are SCP rows only.
  - **Transfer** shows the Stock Entries that *would* be posted. No Stock Entry is created.
- **Every SCP record it creates is tagged** `is_practice = 1`:
  - the cycle;
  - requirements and amendments;
  - change-log rows;
  - notifications, whose subjects start with "Practice:".
  
  The carry-forward credit ledger is not written in practice.
- **Tagged records are kept out of real figures.** Consumption vs allocation, budgets, finance, insights, and pool availability all ignore practice records.
- **Ending the tutorial deletes it.**
  - **Finish practice** (on Closed, or at any step via "End practice") deletes the cycle and every record tagged to it in one transaction.
  - A daily job deletes practice cycles untouched for 14 days.
  - Deletion is refused on non-practice cycles.
- **Why simulate instead of posting then cancelling:** on a live ERPNext site, a cancelled Stock Entry or Purchase Receipt still leaves ledger entries, valuation reposts, and naming-series gaps. Deleting submitted documents is not clean. Simulating keeps the ledgers untouched.
