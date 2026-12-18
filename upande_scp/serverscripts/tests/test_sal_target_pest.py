"""Work Order custom_targets -> Spray Application Logsheet target_pests parsing."""
import unittest
from types import SimpleNamespace
from unittest import mock

from upande_scp.serverscripts.spray_plan_creator import spray_session as S

PESTS = {"Thrips", "Spidermites", "Helicoverpa"}


def _first(raw):
	wo = SimpleNamespace(custom_targets=raw)
	with mock.patch.object(S.frappe.db, "exists", side_effect=lambda dt, n: n in PESTS), \
		mock.patch.object(S.frappe.db, "get_value",
			side_effect=lambda dt, f, col: next((p for p in PESTS if p.lower() == f["name"][1].lower()), None)):
		return S._sal_first_target_pest(wo)


class TestSalTargetPest(unittest.TestCase):
	def test_json_list(self):
		self.assertEqual(_first('["Powdery Mildew", "Thrips"]'), "Thrips")

	def test_json_dicts(self):
		self.assertEqual(_first('[{"pest": "Spidermites"}, {"name": "Thrips"}]'), "Spidermites")

	def test_newline_text(self):
		self.assertEqual(_first("Thrips\nSpidermites"), "Thrips")
		self.assertEqual(_first("Powdery Mildew\nHelicoverpa"), "Helicoverpa")

	def test_comma_and_semicolon_text(self):
		self.assertEqual(_first("Powdery Mildew, Helicoverpa"), "Helicoverpa")
		self.assertEqual(_first("Powdery Mildew; thrips"), "Thrips")

	def test_case_insensitive(self):
		self.assertEqual(_first("THRIPS"), "Thrips")

	def test_no_match(self):
		self.assertIsNone(_first("Powdery Mildew"))

	def test_empty(self):
		self.assertIsNone(_first(""))
		self.assertIsNone(_first(None))
