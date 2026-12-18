"""Pest confirmation: finds that must be checked before the entry is final.

A manager lists, per pest (and optionally per stage), what a find needs: a photo,
a lab/microscope check and the identifying features the scout ticks. That is one
**Pest Confirmation Rule** (a desk form, keyed by pest).

A Scouting Entry is submittable. An entry with no matching find is submitted when
it syncs. An entry with a matching find stays a draft and gets one **Pest
Confirmation** per find (Pending). Those follow the *Pest Confirmation* Workflow:

    Pending --Submit Lab Check (scout)--> Awaiting Verification
            --Verify / Reject (manager)--> Verified / Rejected

When the last assignment of an entry is decided the entry is submitted: the
record is then fixed whatever the verdict (a rejected find stays on the entry
with its assignment, so the disagreement is on record).

Handset contract: ``get_confirmation_rules``, ``get_my_confirmations``,
``submit_confirmation``. Web (managers): ``get_confirmations_for_review``,
``verify_confirmation``.
"""
from __future__ import annotations

import frappe
from frappe import _
from frappe.utils import cint, now_datetime

DOCTYPE = "Pest Confirmation"
RULE = "Pest Confirmation Rule"
WORKFLOW = "Pest Confirmation"

PENDING = "Pending"
AWAITING = "Awaiting Verification"
VERIFIED = "Verified"
REJECTED = "Rejected"
OPEN_STATES = (PENDING, AWAITING)

#: Who may verify. Matches the audience the manager emails go to.
MANAGER_ROLES = (
    "SCP General Manager", "SCP Farm Manager", "SCP Spray Plan Creator", "System Manager",
)
RECENT_DAYS = 7


# -- rules ---------------------------------------------------------------------


def _load_rules() -> dict:
    """``{pest: {photo_required, lab_required, stages, features}}`` for enabled rules."""
    rules = frappe.get_all(
        RULE, filters={"enabled": 1},
        fields=["name", "pest", "photo_required", "lab_required"], limit_page_length=0,
    )
    out = {}
    for r in rules:
        doc = frappe.get_doc(RULE, r.name)
        out[doc.pest] = {
            "photo_required": bool(doc.photo_required),
            "lab_required": bool(doc.lab_required),
            "stages": [s.stage for s in doc.stages if s.stage],
            "features": [
                {"feature": f.feature, "description": f.description or None}
                for f in doc.features if f.feature
            ],
        }
    return out


@frappe.whitelist(methods=["GET"])
def get_confirmation_rules():
    """What the scout app asks for, per pest. Empty ``stages`` = every stage."""
    frappe.response["data"] = _load_rules()


def rule_applies(rule, stage) -> bool:
    stages = rule.get("stages") or []
    return not stages or (stage or "") in stages


def matching_finds(doc, rules=None) -> list:
    """``[(pest, stage, rule)]`` for the finds on this entry that need confirming.

    A find is a pest row with a count above zero. One assignment per pest and
    stage, however many plant sections reported it."""
    if doc.get("is_evaluation"):
        return []  # an evaluator's finds need no confirmation duty
    rules = _load_rules() if rules is None else rules
    if not rules:
        return []
    seen, out = set(), []
    for row in doc.get("pests_scouting_entry") or []:
        rule = rules.get(row.pest)
        if not rule or (row.count or 0) <= 0 or not rule_applies(rule, row.stage):
            continue
        key = (row.pest, row.stage or "")
        if key in seen:
            continue
        seen.add(key)
        out.append((row.pest, row.stage or None, rule))
    return out


# -- assignments ---------------------------------------------------------------


def create_for_entry(doc, finds=None) -> list:
    """Create the assignments for an inserted draft entry; names in order."""
    finds = matching_finds(doc) if finds is None else finds
    if not finds:
        return []
    owner = doc.owner or frappe.session.user
    scout_name = frappe.db.get_value("Employee", doc.scouts_name, "employee_name") if doc.scouts_name else None
    names = []
    for pest, stage, rule in finds:
        pc = frappe.get_doc({
            "doctype": DOCTYPE,
            "scouting_entry": doc.name,
            "pest": pest, "stage": stage,
            "status": PENDING,
            "scout_user": owner, "scout_name": scout_name or doc.scouts_name,
            "captured_on": f"{doc.date_of_capture} {doc.time_of_capture}",
            "greenhouse": doc.greenhouse, "bed": doc.bed, "block": doc.block,
            "photo_required": 1 if rule["photo_required"] else 0,
            "lab_required": 1 if rule["lab_required"] else 0,
            "features": [
                {"feature": f["feature"], "description": f["description"], "present": 0}
                for f in rule["features"]
            ],
        })
        pc.insert(ignore_permissions=True)
        names.append(pc.name)
    return names


def _photos_of(entry, pest, stage=None) -> list:
    """Photo urls on the entry whose subject is this pest (stage-matched when both name one)."""
    rows = frappe.get_all(
        "Scouting Entry Photo",
        filters={"parent": entry, "parenttype": "Scouting Entry", "subject": pest},
        fields=["image", "stage"], order_by="idx", limit_page_length=0,
    )
    return [
        r.image for r in rows
        if r.image and (not stage or not r.stage or r.stage == stage)
    ]


def _shape(pc) -> dict:
    return {
        "name": pc.name,
        "scouting_entry": pc.scouting_entry,
        "pest": pc.pest,
        "stage": pc.stage or None,
        "greenhouse": pc.greenhouse or None,
        "bed": pc.bed or None,
        "block": pc.block or None,
        "captured_on": str(pc.captured_on or "")[:19],
        "photo_required": bool(pc.photo_required),
        "lab_required": bool(pc.lab_required),
        "features": [
            {"feature": f.feature, "description": f.description or None} for f in pc.features
        ],
        "status": pc.status,
        "photos": _photos_of(pc.scouting_entry, pc.pest, pc.stage),
    }


@frappe.whitelist(methods=["GET"])
def get_my_confirmations():
    """The logged-in scout's assignments: everything pending, plus the last 7 days."""
    since = frappe.utils.add_days(now_datetime(), -RECENT_DAYS)
    names = frappe.get_all(
        DOCTYPE,
        filters={"scout_user": frappe.session.user},
        or_filters=[["status", "=", PENDING], ["modified", ">=", since]],
        pluck="name", order_by="creation desc", limit_page_length=500,
    )
    frappe.response["data"] = [_shape(frappe.get_doc(DOCTYPE, n)) for n in names]


def _is_manager(user=None) -> bool:
    return bool(set(MANAGER_ROLES) & set(frappe.get_roles(user or frappe.session.user)))


def _body() -> dict:
    data = frappe.request.get_json(silent=True) if getattr(frappe, "request", None) else None
    return data if isinstance(data, dict) else dict(frappe.form_dict)


def _answer(status, message, **extra):
    frappe.response["data"] = {"status": status, "message": message, **extra}


@frappe.whitelist(methods=["POST"])
def submit_confirmation():
    """The scout records the lab check. Idempotent on ``client_id``."""
    body = _body()
    name = body.get("name")
    client_id = body.get("client_id")
    if not name or not client_id or not frappe.db.exists(DOCTYPE, name):
        return _answer("error", "Unknown confirmation.")
    present = body.get("features_present") or []
    if isinstance(present, str):
        present = frappe.parse_json(present)
    notes = (body.get("lab_notes") or "").strip()

    pc = frappe.get_doc(DOCTYPE, name)
    if pc.scout_user != frappe.session.user and not _is_manager():
        return _answer("error", "This confirmation belongs to another scout.")
    if pc.check_client_id == client_id:
        return _answer("duplicate", "Lab check already recorded.", name=pc.name, state=pc.status)
    if pc.status != PENDING:
        # Another submission got there first (the handset lost the reply).
        return _answer("duplicate", f"Already {pc.status.lower()}.", name=pc.name, state=pc.status)

    photos = _photos_of(pc.scouting_entry, pc.pest, pc.stage)
    if pc.photo_required and not photos:
        # The photo travels separately from this call and may not have arrived.
        return _answer("error", "The photo has not reached the server yet.", retry=True)
    if pc.lab_required and not (notes or present):
        return _answer("error", "Record what the lab check found: tick a feature or add a note.")

    wanted = {str(p) for p in present}
    for c in pc.features:
        c.present = 1 if c.feature in wanted else 0
    pc.lab_notes = notes or None
    pc.checked_on = now_datetime()
    pc.check_client_id = client_id
    # apply_workflow re-reads the document from the database, so what the scout
    # recorded is saved first.
    pc.save(ignore_permissions=True)

    from frappe.model.workflow import apply_workflow

    apply_workflow(pc, "Submit Lab Check")
    frappe.db.commit()
    mailed = False
    try:
        from upande_scp.serverscripts.scouting import pest_mail

        mailed = pest_mail.send_verification_request(pc, photos)
        frappe.db.commit()
    except Exception:
        frappe.log_error(frappe.get_traceback(), f"verification email: {pc.name}")
    _answer("success", "Sent for verification.", name=pc.name, state=AWAITING, notified=mailed)


# -- manager side --------------------------------------------------------------


def _assert_manager():
    if not _is_manager():
        frappe.throw(_("Only a manager can verify a confirmation."), frappe.PermissionError)


@frappe.whitelist()
def get_confirmations_for_review(status=AWAITING):
    """Assignments for the Confirmations page, with photos, ticked features and notes."""
    _assert_manager()
    if status not in (PENDING, AWAITING, VERIFIED, REJECTED):
        status = AWAITING
    names = frappe.get_all(
        DOCTYPE, filters={"status": status}, pluck="name",
        order_by="modified desc", limit_page_length=200,
    )
    out = []
    for n in names:
        pc = frappe.get_doc(DOCTYPE, n)
        row = _shape(pc)
        row["scout"] = pc.scout_name
        row["lab_notes"] = pc.lab_notes
        row["checked_on"] = str(pc.checked_on or "")[:19]
        row["verified_by"] = pc.verified_by
        row["verdict_note"] = pc.verdict_note
        row["features"] = [
            {"feature": f.feature, "description": f.description or None, "present": bool(f.present)}
            for f in pc.features
        ]
        out.append(row)
    # Returned (the web app reads `message`) and mirrored in `data`.
    frappe.response["data"] = out
    return out


@frappe.whitelist(methods=["POST"])
def verify_confirmation(name, verdict, note=None):
    """A manager decides: ``verdict`` is "Verified" or "Rejected"."""
    _assert_manager()
    if verdict not in (VERIFIED, REJECTED):
        frappe.throw(_("Verdict must be Verified or Rejected."))
    pc = frappe.get_doc(DOCTYPE, name)
    if pc.status != AWAITING:
        frappe.throw(_("This confirmation is {0}, not awaiting verification.").format(pc.status))
    pc.verified_by = frappe.session.user
    pc.verified_on = now_datetime()
    pc.verdict_note = (note or "").strip() or None
    pc.save(ignore_permissions=True)

    from frappe.model.workflow import apply_workflow

    apply_workflow(pc, "Verify" if verdict == VERIFIED else "Reject")
    out = {"name": pc.name, "status": verdict, "entry_submitted": entry_is_final(pc.scouting_entry)}
    frappe.response["data"] = out
    return out


# -- the entry follows its assignments -----------------------------------------


def entry_is_final(entry) -> bool:
    return frappe.db.get_value("Scouting Entry", entry, "docstatus") == 1


def on_assignment_update(doc, method=None) -> None:
    """doc_events on Pest Confirmation: a decided assignment may complete its entry."""
    if doc.status not in (VERIFIED, REJECTED):
        return
    if not doc.has_value_changed("status") and not doc.is_new():
        return
    close_entry_if_done(doc.scouting_entry, doc)


def close_entry_if_done(entry, deciding=None) -> bool:
    """Submit the entry once none of its assignments is still open."""
    open_left = frappe.db.count(
        DOCTYPE,
        {"scouting_entry": entry, "status": ["in", OPEN_STATES], "name": ["!=", deciding.name if deciding else ""]},
    )
    if open_left:
        return False
    se = frappe.get_doc("Scouting Entry", entry)
    if se.docstatus != 0:
        return False
    se.flags.ignore_permissions = True
    se.submit()
    if deciding is not None:
        se.add_comment(
            "Info",
            f"{deciding.pest}{' (' + deciding.stage + ')' if deciding.stage else ''} {deciding.status.lower()} "
            f"by {deciding.verified_by or 'a manager'} ({deciding.name}).",
        )
    return True


# -- workflow ------------------------------------------------------------------


def ensure_workflow() -> str:
    """Create or refresh the Pest Confirmation workflow. Idempotent."""
    for state, style in ((PENDING, "Warning"), (AWAITING, "Primary"), (VERIFIED, "Success"), (REJECTED, "Danger")):
        if not frappe.db.exists("Workflow State", state):
            frappe.get_doc({"doctype": "Workflow State", "workflow_state_name": state, "style": style}).insert(
                ignore_permissions=True
            )
    for action in ("Submit Lab Check", "Verify", "Reject"):
        if not frappe.db.exists("Workflow Action Master", action):
            frappe.get_doc({"doctype": "Workflow Action Master", "workflow_action_name": action}).insert(
                ignore_permissions=True
            )
    scouts = ("SCP Scout", "SCP Scouting User")
    mgrs = MANAGER_ROLES
    transitions = []
    for role in scouts:
        transitions.append({"state": PENDING, "action": "Submit Lab Check", "next_state": AWAITING,
                            "allowed": role, "allow_self_approval": 1})
    for role in mgrs:
        transitions.append({"state": AWAITING, "action": "Verify", "next_state": VERIFIED,
                            "allowed": role, "allow_self_approval": 1})
        transitions.append({"state": AWAITING, "action": "Reject", "next_state": REJECTED,
                            "allowed": role, "allow_self_approval": 1})
    states = [
        {"state": PENDING, "doc_status": "0", "allow_edit": "SCP Scout"},
        {"state": AWAITING, "doc_status": "0", "allow_edit": "SCP General Manager"},
        {"state": VERIFIED, "doc_status": "0", "allow_edit": "System Manager"},
        {"state": REJECTED, "doc_status": "0", "allow_edit": "System Manager"},
    ]
    if frappe.db.exists("Workflow", WORKFLOW):
        wf = frappe.get_doc("Workflow", WORKFLOW)
        wf.set("states", [])
        wf.set("transitions", [])
    else:
        wf = frappe.new_doc("Workflow")
        wf.workflow_name = WORKFLOW
    wf.document_type = DOCTYPE
    wf.workflow_state_field = "status"
    wf.is_active = 1
    wf.send_email_alert = 0
    for s in states:
        wf.append("states", s)
    for t in transitions:
        wf.append("transitions", t)
    wf.save(ignore_permissions=True)
    return wf.name
