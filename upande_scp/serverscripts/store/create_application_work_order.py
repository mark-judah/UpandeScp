import frappe
from upande_scp.serverscripts.common import site_capabilities

from upande_scp.serverscripts.common.crop_protection import to_stock_qty
import json
from frappe import _

from upande_scp.serverscripts.common.crop_protection import get_product_rate
from upande_scp.serverscripts.common.farm_map import farm_for_warehouse as _greenhouse_farm
from upande_scp.serverscripts.common.tank_mix import resolve_company


def _validate_chemical_rate_limits(chemicals):
    """Reject the request if any chemical's ``application_rate`` falls
    outside the Item-level ``custom_lower_rate_limit`` / ``custom_upper_rate_limit``.

    The limits live on Item, in the *Scouting and Crop Protection* tab,
    and are stored per 1000L — same unit as the rates sent in by both the
    WWW page and the React app. Limits of 0 (unset) are skipped, so legacy
    chemicals without limits keep working unchanged.
    """
    if not chemicals:
        return
    by_name = {}
    for c in chemicals:
        name = (c.get("chemical") or "").strip()
        if not name:
            continue
        rate = float(c.get("application_rate") or 0)
        if rate <= 0:
            continue
        by_name.setdefault(name, rate)
    if not by_name:
        return

    rows = frappe.get_all(
        "Item",
        filters={"item_name": ["in", list(by_name.keys())], "disabled": 0},
        fields=["name", "item_name"],
    )
    code_by_name = {r.item_name: r.name for r in rows}

    for name, rate in by_name.items():
        code = code_by_name.get(name)
        if not code:
            continue
        _lower, _upper = get_product_rate(code)
        lower = float(_lower or 0)
        upper = float(_upper or 0)
        if lower and rate < lower:
            frappe.throw(
                _(
                    "Rate {0} for <b>{1}</b> is below the configured lower limit "
                    "of {2} per 1000L."
                ).format(rate, name, lower)
            )
        if upper and rate > upper:
            frappe.throw(
                _(
                    "Rate {0} for <b>{1}</b> exceeds the configured upper limit "
                    "of {2} per 1000L."
                ).format(rate, name, upper)
            )


@frappe.whitelist()
@site_capabilities.requires("spraying")
def createApplicationWorkOrder():
    try:
        # -------------------------------------------------- 1. Parse payload (ROBUST)
        payload = frappe.form_dict.get("payload")
        if not payload:
            frappe.throw(_("Payload is missing."))

        if isinstance(payload, str):
            try:
                payload = json.loads(payload)
            except json.JSONDecodeError as e:
                frappe.throw(_("Invalid JSON: {0}").format(str(e)))

        if not isinstance(payload, dict):
            frappe.throw(_("Payload must be a JSON object."))

        raw_data = payload.get("raw_data") or payload

        # -------------------------------------------------- 2. Extract required fields
        bom_name = raw_data.get("production_item")
        greenhouse = raw_data.get("custom_greenhouse")
        area_ha = float(raw_data.get("custom_area") or 0)
        water_volume_l = float(raw_data.get("custom_water_volume") or 0)
        chemicals = raw_data.get("chemicals", [])
        kit_warehouse = raw_data.get("custom_kit_warehouse", "").strip()

        # Log warehouse values for traceability
        frappe.log_error(
            title="Work Order Warehouse Debug",
            message=frappe.as_json({
                "greenhouse": raw_data.get("custom_greenhouse"),
                "kit_warehouse": kit_warehouse,
                "chemical_warehouses": [
                    {"chemical": c.get("chemical"), "source_warehouse": c.get("source_warehouse")}
                    for c in raw_data.get("chemicals", [])
                ]
            })
        )
        wip_warehouse = kit_warehouse if kit_warehouse else "Work In Progress - KR"
        scheduled_application_time = raw_data.get("custom_scheduled_application_time") or None
        from upande_scp.serverscripts.spray_plan_creator import lateness
        lateness.assert_not_in_past(scheduled_application_time)

        if not bom_name:
            frappe.throw(_("BOM is required. 'production_item' not found."))
        if not greenhouse:
            frappe.throw(_("Greenhouse is required."))
        if area_ha <= 0:
            frappe.throw(_("Area must be > 0."))
        if water_volume_l <= 0:
            frappe.throw(_("Water volume must be > 0."))

        # ── Rate-limit guard ──────────────────────────────────────────────
        # Mirror the check in create_bom.createBOM so that both the BOM
        # dialog and the spray-plan submit flow reject out-of-range rates.
        # Reads the per-item Lower/Upper Rate Limit (per 1000L) from the
        # Item master; unset limits (0) mean "no bound on that side".
        _validate_chemical_rate_limits(chemicals)

        # -------------------------------------------------- 3. Load BOM (safe)
        if not frappe.db.exists("BOM", bom_name):
            frappe.throw(_("BOM {0} does not exist.").format(bom_name))

        template_bom = frappe.get_doc("BOM", bom_name)
        if not template_bom.is_active:
            frappe.throw(_("BOM {0} is not active.").format(bom_name))
        # The plan and its BOM must belong to the same company. This was a
        # literal check against "Karen Roses", which rejected every BOM on every
        # other site — including the one the operator had just created.
        plan_company = resolve_company(_greenhouse_farm(greenhouse))
        if plan_company and template_bom.company != plan_company:
            frappe.throw(
                _("BOM {0} belongs to {1}, not {2}.").format(
                    bom_name, template_bom.company, plan_company
                )
            )

        production_item = template_bom.item

        # -------------------------------------------------- 4. Work Order qty = number of 1000L tanks
        wo_qty = round(water_volume_l / 1000.0, 2)

        # -------------------------------------------------- 5. Always use the template BOM
        # Per the Spray Plan Creator workflow design (Part A §3.9), we no longer
        # create dynamic BOMs from rate overrides. The user-entered application
        # rates land only on the Work Order's required_items below. A boolean
        # `custom_rate_overridden` flag is set when any rate diverges from the
        # template so the change is auditable downstream.
        bom_to_use = bom_name
        template_rates = {
            i.item_name: float(i.custom_application_rate or 0)
            for i in template_bom.get("items", [])
        }
        rate_overridden = False
        for chem in chemicals:
            template_rate = template_rates.get(chem.get("chemical"), 0)
            user_rate = float(chem.get("application_rate") or 0)
            if round(template_rate, 4) != round(user_rate, 4):
                rate_overridden = True
                break

        # -------------------------------------------------- 5.5. Get BOM UOM for Work Order
        bom_doc = frappe.get_doc("BOM", bom_to_use)
        bom_uom = bom_doc.uom

        # -------------------------------------------------- 6. Build required_items with valuation rates
        # Get valuation rates directly from Item master
        required_items = []
        for chem in chemicals:
            name = chem["chemical"]
            application_rate = float(chem.get("application_rate") or 0)
            source_wh = (chem.get("source_warehouse") or "").strip()
            if not source_wh:
                frappe.throw(_(
                    "Source warehouse not selected for chemical <b>{0}</b>. "
                    "Please select a source warehouse in the floor plan before submitting."
                ).format(name))

            # Get item details
            item = frappe.db.get_value(
                "Item", {"item_name": name, "disabled": 0},
                ["name", "item_name", "stock_uom", "valuation_rate"], as_dict=1
            )
            if not item:
                frappe.throw(f"Item not found: {name}")

            # Calculate required quantity (rounded to 2dp to match wo_qty).
            #
            # The operator may have entered the rate in an alternate UOM the Item
            # allows (bottles, grams, ...). Convert to the stock UOM using the
            # Item's OWN ERPNext conversion factor — never a constant in this
            # app, which would drift from whatever the user maintains on the Item.
            chosen_uom = (chem.get("uom") or "").strip()
            rate_in_stock_uom = to_stock_qty(item.name, application_rate, chosen_uom)
            required_qty = round(rate_in_stock_uom * wo_qty, 2)
            
            # Get valuation rate (use item's standard valuation rate)
            val_rate = item.valuation_rate or 0.0

            required_items.append({
                "item_code": item.name,
                "item_name": name,
                "required_qty": required_qty,
                # required_qty is now in the stock UOM, so the row must say so —
                # labelling it with the entered UOM would misstate the quantity.
                "uom": item.stock_uom,
                "source_warehouse": source_wh,
                "rate": val_rate,
                "amount": round(required_qty * val_rate, 2),
                "include_item_in_manufacturing": 1  # CRITICAL: Enable material transfer
            })

        # -------------------------------------------------- 7. Format team
        team_str = format_spray_team(raw_data.get("custom_spray_team"))

        # -------------------------------------------------- 8. Create Work Order
        wo_data = {
            "doctype": "Work Order",
            "production_item": production_item,
            "bom_no": bom_to_use,
            "qty": wo_qty,
            "stock_uom": bom_uom,
            "company": template_bom.company,
            "wip_warehouse": wip_warehouse,
            "fg_warehouse": greenhouse,
            "custom_type": raw_data.get("custom_type"),
            "custom_greenhouse": greenhouse,
            "custom_variety": raw_data.get("custom_variety"),
            "custom_targets": "\n".join(raw_data.get("custom_targets", [])),
            "custom_spray_type": raw_data.get("custom_spray_type"),
            "custom_kit": raw_data.get("custom_kit"),
            "custom_scope": raw_data.get("custom_scope"),
            "custom_scope_details": raw_data.get("custom_scope_details"),
            "custom_water_ph": raw_data.get("custom_water_ph"),
            "custom_water_hardness": raw_data.get("custom_water_hardness"),
            "custom_water_volume": water_volume_l,
            "custom_area": area_ha,
            "custom_spray_team": team_str,
            "custom_scheduled_application_time": scheduled_application_time,
            "required_items": required_items,
            "custom_rate_overridden": 1 if rate_overridden else 0,
        }
        # Mirror the user-picked scheduled time into the native
        # planned_start_date so ERPNext's stock-entry / scheduling logic
        # uses the same date the operator sees on the form.
        if scheduled_application_time:
            wo_data["planned_start_date"] = scheduled_application_time

        wo = frappe.get_doc(wo_data)
        wo.insert(ignore_permissions=True)

        # Fallback-mirror planned_start_date into custom_scheduled_application_time
        # when the payload didn't provide one, so Spray Plan Approval can filter/sort.
        if not wo.get("custom_scheduled_application_time") and wo.planned_start_date:
            wo.custom_scheduled_application_time = wo.planned_start_date

        # -------------------------------------------------- 8.5. Replace auto-generated items with ours
        # ERPNext auto-populated required_items from BOM during insert.
        # Clear them and set our custom ones instead.
        wo.set("required_items", [])
        for ri in required_items:
            wo.append("required_items", ri)

        wo.save(ignore_permissions=True)
        frappe.db.commit()

        return {
            "status": "success",
            "work_order_name": wo.name,
            "bom_used": bom_to_use,
            "work_order_qty": wo_qty,
            "message": f"Work Order {wo.name} created for {water_volume_l:.1f} L ({wo_qty:.2f} tanks)"
        }

    except Exception as e:
        frappe.log_error(frappe.get_traceback(), "Work Order Creation Failed")
        return {"status": "error", "message": str(e)}



# ----------------------------------------------------------------------
# HELPER: Format spray team
# ----------------------------------------------------------------------
def format_spray_team(team_name):
    if not team_name:
        return ""
    try:
        team = frappe.get_doc("Spray Team", team_name)
        lines = []
        for m in team.get("team", []):
            emp = m.name1
            role = m.role
            if emp and role:
                name = frappe.db.get_value("Employee", emp, "employee_name") or emp
                lines.append(f"{name} - {role}")
        return "\n".join(lines)
    except Exception:
        return ""