from frappe.model.document import Document


class SCPNotificationEvent(Document):
	pass


def on_doctype_update():
	# The summaries read one crop x type over a time window.
	import frappe

	frappe.db.add_index("SCP Notification Event", ["crop", "notification_type", "occurred_at"], "scp_ne_window")
