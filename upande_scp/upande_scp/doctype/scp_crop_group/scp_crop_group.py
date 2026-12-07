# Copyright (c) 2026, Upande and contributors
# For license information, please see license.txt

from frappe.model.document import Document


class SCPCropGroup(Document):
	"""Several scouted crops behind one section of the app (common/crop_groups)."""

	def validate(self):
		from upande_scp.serverscripts.common import crop_groups

		crop_groups.validate_group(self)
