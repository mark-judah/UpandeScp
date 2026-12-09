"""One greenhouse's declared layout: where the entrance is, which hand is A, the
measurements and the partitions (sections) of beds. ``Generate`` lays the beds
and zones out in the greenhouse's outline (geo.greenhouse_layout_api)."""

from frappe.model.document import Document


class SCPGreenhouseLayout(Document):
	def validate(self):
		# Fail on save, not only on Generate: a layout that cannot fit is caught
		# while the person is still looking at the numbers.
		from upande_scp.serverscripts.geo import greenhouse_layout_api

		greenhouse_layout_api.check(self)
