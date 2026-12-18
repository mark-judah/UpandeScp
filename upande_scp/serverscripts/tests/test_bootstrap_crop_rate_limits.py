"""The creator bootstrap's rate limits follow the page's crop.

A product with an avocado rate per 100 L and no default limit came through with
no limit at all, so the tank-mix dialog's "Dose / 1000 L" box stayed empty.
"""

import frappe
import unittest

from upande_scp.serverscripts.spray_plan_creator.bootstrap import _fetch_rate_limits


class TestBootstrapCropRateLimits(unittest.TestCase):
	def setUp(self):
		found = frappe.db.sql("""select sp.name from `tabSpray Product` sp join tabItem i on i.name = sp.item
		                         where sp.disabled = 0 and sp.category = 'Chemical' limit 1""")
		name = found[0][0] if found else None
		if not name:
			self.skipTest("no Spray Product on this site")
		self.sp = frappe.get_doc("Spray Product", name)
		self.sp.default_lower_rate_limit = 0
		self.sp.default_upper_rate_limit = 0
		self.sp.set("crop_rates", [])
		self.crops = frappe.get_all("Crop Scouted", pluck="name", limit=2)
		if len(self.crops) < 2:
			self.skipTest("needs two crops")

	def tearDown(self):
		frappe.db.rollback()

	def _save(self):
		self.sp.save(ignore_permissions=True)
		return _fetch_rate_limits

	def test_crop_row_per_100_l_is_rescaled_to_per_1000_l(self):
		self.sp.append("crop_rates", {"crop": self.crops[0], "basis": "Water", "per_qty": 100,
		                              "per_uom": "Litre", "lower_rate_limit": 0.04, "upper_rate_limit": 0.05})
		self._save()
		got = _fetch_rate_limits(self.crops[0])[self.sp.item]
		self.assertAlmostEqual(got["lower"], 0.4)
		self.assertAlmostEqual(got["upper"], 0.5)

	def test_other_crop_row_is_ignored(self):
		self.sp.append("crop_rates", {"crop": self.crops[0], "basis": "Water", "per_qty": 100,
		                              "per_uom": "Litre", "lower_rate_limit": 0.04, "upper_rate_limit": 0.04})
		self._save()
		self.assertNotIn(self.sp.item, _fetch_rate_limits(self.crops[1]))
		self.assertNotIn(self.sp.item, _fetch_rate_limits(None))

	def test_crop_row_beats_default_and_default_still_serves_other_crops(self):
		self.sp.default_lower_rate_limit = 1
		self.sp.default_upper_rate_limit = 2
		self.sp.append("crop_rates", {"crop": self.crops[0], "basis": "Water", "per_qty": 1000,
		                              "per_uom": "Litre", "lower_rate_limit": 3, "upper_rate_limit": 4})
		self._save()
		self.assertEqual(_fetch_rate_limits(self.crops[0])[self.sp.item], {"lower": 3, "upper": 4})
		self.assertEqual(_fetch_rate_limits(self.crops[1])[self.sp.item], {"lower": 1, "upper": 2})

	def test_crop_row_beats_no_crop_row(self):
		self.sp.append("crop_rates", {"crop": None, "basis": "Water", "per_qty": 1000,
		                              "per_uom": "Litre", "lower_rate_limit": 7, "upper_rate_limit": 8})
		self.sp.append("crop_rates", {"crop": self.crops[0], "basis": "Water", "per_qty": 1000,
		                              "per_uom": "Litre", "lower_rate_limit": 3, "upper_rate_limit": 4})
		self._save()
		self.assertEqual(_fetch_rate_limits(self.crops[0])[self.sp.item], {"lower": 3, "upper": 4})
		self.assertEqual(_fetch_rate_limits(self.crops[1])[self.sp.item], {"lower": 7, "upper": 8})

	def test_area_rows_are_not_a_dose_per_1000_l(self):
		self.sp.append("crop_rates", {"crop": self.crops[0], "basis": "Hectarage", "per_qty": 1,
		                              "per_uom": "Hectare", "lower_rate_limit": 2, "upper_rate_limit": 2})
		self._save()
		self.assertNotIn(self.sp.item, _fetch_rate_limits(self.crops[0]))
