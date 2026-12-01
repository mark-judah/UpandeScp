"""Start CSU batch claims (spray_plan_creator.batch_claims) from this moment.

Only transfers posted from now on claim their batches: hundreds of old plans were transferred
and never recorded a mix, and letting them claim would lock batches everywhere. Idempotent:
an existing go-live moment is kept.
"""

import frappe
from frappe.utils import now_datetime

from upande_scp.serverscripts.spray_plan_creator.batch_claims import CLAIMS_SINCE_KEY


def execute():
	if not frappe.db.get_default(CLAIMS_SINCE_KEY):
		frappe.db.set_default(CLAIMS_SINCE_KEY, now_datetime().isoformat(sep=" ", timespec="seconds"))
