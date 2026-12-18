"""Shared validation helpers used by every draft-plan endpoint.

Each function raises `frappe.ValidationError` with a human-readable message
on failure, else returns `None`. They are pure (no DB writes) so they're
also called from `submit_drafts_for_approval` to re-validate at the lock
boundary.
"""
from __future__ import annotations

import re
from typing import Iterable

import frappe
from frappe.utils import add_days, now_datetime

from upande_scp.serverscripts.common import crop_catalog


PREVENTIVE_REASON_MIN_CHARS = 20

# Normalisation key for fuzzy cost-center matching: lower-case, strip every
# whitespace character, then drop leading zeros from any digit run that
# follows a non-digit so "Simotwo GH 07 - KR" collapses onto "Simotwo GH7
# - KR". `\b0+(\d)` does NOT work here because `\b` requires a word/non-word
# transition and both letter and digit are word characters — use a negative
# lookbehind for a digit instead. Trailing zeros (e.g. "GH10") are
# preserved because the preceding char IS a digit.
_LEADING_ZERO_RE = re.compile(r"(?<!\d)0+(\d)")
# Collapse a trailing repeated hyphen-token like "-kr-kr" → "-kr" so
# Cost Centers with an accidentally-duplicated suffix (e.g.
# "Kapkolia GH18 - KR - KR") still match their warehouse counterpart.
# Anchored at end-of-string to keep mid-name dashes untouched.
_TRAILING_DUP_SUFFIX_RE = re.compile(r"(-[a-z0-9]+)(?:\1)+$")


def _normalise_name_key(name: str) -> str:
    if not name:
        return ""
    lowered = (name or "").lower()
    no_space = re.sub(r"\s+", "", lowered)
    no_zeros = _LEADING_ZERO_RE.sub(r"\1", no_space)
    return _TRAILING_DUP_SUFFIX_RE.sub(r"\1", no_zeros)


def match_cost_center(greenhouse_warehouse: str) -> str | None:
    """Return the Cost Center for a greenhouse warehouse, or None.

    Resolution order:
      1. ``Warehouse.custom_cost_center`` — explicit, authoritative.
      2. Exact-name match against ``Cost Center`` (legacy).
      3. Whitespace-, leading-zero-, and case-insensitive name match (legacy).

    The fallback exists so warehouses where the new field hasn't been set
    yet keep resolving via the original name convention. Set
    ``custom_cost_center`` on the warehouse to opt out of the fallback.
    """
    if not greenhouse_warehouse:
        return None
    explicit = frappe.db.get_value(
        "Warehouse", greenhouse_warehouse, "custom_cost_center"
    )
    if explicit:
        return explicit
    cc = frappe.db.get_value("Cost Center", greenhouse_warehouse, "name")
    if cc:
        return cc
    target_key = _normalise_name_key(greenhouse_warehouse)
    if not target_key:
        return None
    candidates = frappe.get_all(
        "Cost Center", filters={"disabled": 0}, pluck="name"
    )
    for candidate in candidates:
        if _normalise_name_key(candidate) == target_key:
            return candidate
    return None


def derive_cost_center(greenhouse_warehouse: str) -> str:
    """Return the Cost Center whose name matches the greenhouse warehouse name.

    Throws ValidationError when no match exists. See ``match_cost_center``
    for the non-throwing equivalent used by previews.
    """
    if not greenhouse_warehouse:
        frappe.throw("Greenhouse warehouse is required to derive Cost Center.")
    cc = match_cost_center(greenhouse_warehouse)
    if cc:
        return cc
    frappe.throw(
        f"No Cost Center named '{greenhouse_warehouse}' exists "
        "(checked exact match and whitespace-tolerant fallback). "
        "Create a Cost Center with the same name as the greenhouse warehouse, "
        "then retry.",
        title="Cost Center missing",
    )


@frappe.whitelist()
def list_cost_centers(company: str | None = None) -> list[dict]:
    """Return all active, non-group Cost Centers — used by the application
    floor-plan pages to drive the override picker.

    Optionally filter to a single company. Output rows are
    ``{name, company}`` so the UI can group/badge them. `custom_farm` is not
    selected — see the note in ``bootstrap.fetch_creator_bootstrap``.
    """
    filters: dict = {"disabled": 0, "is_group": 0}
    if company:
        filters["company"] = company
    return frappe.get_all(
        "Cost Center",
        filters=filters,
        fields=["name", "company"],
        order_by="name asc",
        limit_page_length=0,
    )


@frappe.whitelist()
def resolve_warehouse_cost_center(warehouse: str) -> dict:
    """Lazy lookup: return the Cost Center for `warehouse` via the same
    resolver chain the React page uses.

    Used by the www `new_application_floor_plan` page on greenhouse-select so
    the upfront page-load cost of resolving every warehouse is avoided.
    Returns ``{"cost_center": str|None, "source": "explicit"|"exact"|"fuzzy"|None}``
    so the UI can label why a value was chosen if needed.
    """
    if not warehouse:
        return {"cost_center": None, "source": None}
    explicit = frappe.db.get_value("Warehouse", warehouse, "custom_cost_center")
    if explicit:
        return {"cost_center": explicit, "source": "explicit"}
    if frappe.db.exists("Cost Center", {"name": warehouse, "disabled": 0}):
        return {"cost_center": warehouse, "source": "exact"}
    target_key = _normalise_name_key(warehouse)
    if not target_key:
        return {"cost_center": None, "source": None}
    for candidate in frappe.get_all(
        "Cost Center", filters={"disabled": 0}, pluck="name"
    ):
        if _normalise_name_key(candidate) == target_key:
            return {"cost_center": candidate, "source": "fuzzy"}
    return {"cost_center": None, "source": None}


def validate_preventive_reason(classification: str, reason: str | None) -> None:
    if classification != "Preventive":
        return
    if not reason or len(reason.strip()) < PREVENTIVE_REASON_MIN_CHARS:
        frappe.throw(
            f"Preventive spray plans require a reason of at least "
            f"{PREVENTIVE_REASON_MIN_CHARS} characters.",
            title="Preventive Reason required",
        )


def validate_rate_in_limits(
    item_code: str, rate: float | None, limits: dict | None
) -> None:
    if not item_code or not rate or rate <= 0:
        return
    limits = limits or {}
    lim = limits.get(item_code) or {}
    lower = lim.get("lower")
    upper = lim.get("upper")
    if lower is not None and rate < lower:
        frappe.throw(
            f"{item_code}: rate {rate} is below the configured lower limit of {lower}.",
            title="Rate out of range",
        )
    if upper is not None and rate > upper:
        frappe.throw(
            f"{item_code}: rate {rate} is above the configured upper limit of {upper}.",
            title="Rate out of range",
        )


def validate_targets_in_scope(
    classification: str,
    targets: Iterable[str],
    *,
    greenhouse: str | None = None,
    days: int = 60,
    crop: str | None = None,
) -> None:
    """Targets must belong to the plan's crop (spec D6); Curative targets must
    also have been observed in the greenhouse. With no crop the old catalog
    check applies."""
    targets = [t for t in (targets or []) if t]
    if not targets:
        frappe.throw("At least one target is required.")

    if crop:
        allowed = set(crop_catalog.targets_for_crop(crop))
        off_crop = [t for t in targets if t not in allowed]
        if off_crop:
            frappe.throw(
                f"These targets are not {crop} pests or diseases: {', '.join(off_crop)}.",
                title="Target not for this crop",
            )

    if classification == "Curative":
        # Every target must appear in a Scouting Entry for this greenhouse in
        # the last `days` days. Greenhouse name is the warehouse name; the
        # parent Scouting Entry's `zone` field is a string that starts with
        # the greenhouse name (e.g. "Kaptumbo GH 12 - Bed 5").
        cutoff = add_days(now_datetime(), -days)
        observed_pests = set(_observed_targets(greenhouse, cutoff, kind="pest"))
        observed_diseases = set(_observed_targets(greenhouse, cutoff, kind="disease"))
        observed = observed_pests | observed_diseases
        unknown = [t for t in targets if t not in observed]
        if unknown:
            frappe.throw(
                f"These targets have not been observed in {greenhouse} in the last "
                f"{days} days: {', '.join(unknown)}.",
                title="Targets not observed",
            )
    elif not crop:
        # Preventive, no crop: each target must exist in the Pest or Plant Disease catalog.
        for t in targets:
            if not (frappe.db.exists("Pest", t) or frappe.db.exists("Plant Disease", t)):
                frappe.throw(
                    f"Target '{t}' is not in the Pest or Plant Disease catalog.",
                    title="Unknown target",
                )


def _observed_targets(greenhouse: str | None, cutoff, kind: str) -> Iterable[str]:
    # Greenhouse entries name the place in `zone`; open-field entries carry the `block`.
    if not greenhouse:
        return []
    table = "tabPests Scouting Entry" if kind == "pest" else "tabDiseases Scouting Entry"
    field = "pest" if kind == "pest" else "disease"
    rows = frappe.db.sql(
        f"""SELECT DISTINCT child.{field} AS target
            FROM `{table}` AS child
            INNER JOIN `tabScouting Entry` AS parent ON parent.name = child.parent
            WHERE parent.is_evaluation = 0 AND (parent.zone LIKE %s OR parent.block = %s)
              AND parent.date_of_capture >= %s""",
        (f"{greenhouse}%", greenhouse, cutoff),
        as_dict=True,
    )
    return [r["target"] for r in rows if r.get("target")]
