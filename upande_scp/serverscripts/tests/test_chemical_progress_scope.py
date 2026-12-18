"""Daily chemical progress email: each person gets their own companies' farms only,
sectioned company → farm → crop. (Lokitela, a Kaitet Ltd. farm, reached Karen Roses
general managers because every GM was sent every farm.)"""
import unittest
from unittest import mock

from upande_scp.serverscripts.reports import send_chemical_progress_email as E

ROLES = {
	"SCP General Manager": ["roses.gm@x", "group.gm@x"],
	"System Manager": [],
	"SCP Spray Plan Approver": [],
	"SCP Spray Plan Creator": [],
}
ALLOWED = {"roses.gm@x": {"Torongo", "Kapkolia"}, "group.gm@x": None}


class TestRecipients(unittest.TestCase):
	def test_a_gm_gets_only_their_companys_farms(self):
		with mock.patch.object(E, "_role_user_names", lambda r: ROLES.get(r, [])), \
			mock.patch("upande_scp.serverscripts.common.crop_scope.allowed_farms", lambda u: ALLOWED[u]):
			out = E._recipient_farms({"Torongo", "Lokitela"})
		self.assertEqual(out["roses.gm@x"], {"Torongo"})
		self.assertEqual(out["group.gm@x"], {"Torongo", "Lokitela"})

	def test_a_gm_with_nothing_scheduled_on_their_farms_gets_no_email(self):
		with mock.patch.object(E, "_role_user_names", lambda r: ROLES.get(r, [])), \
			mock.patch("upande_scp.serverscripts.common.crop_scope.allowed_farms", lambda u: ALLOWED[u]):
			out = E._recipient_farms({"Lokitela"})
		self.assertNotIn("roses.gm@x", out)


class TestSections(unittest.TestCase):
	def test_sections_read_company_then_farm_then_crop(self):
		companies = {"Torongo": "Karen Roses", "Lokitela": "Kaitet Ltd.", "Mixed": "Kaitet Ltd."}
		crops = {"Torongo": ["Rose"], "Lokitela": ["Avocado"], "Mixed": ["Avocado", "Coffee"]}
		with mock.patch("upande_scp.serverscripts.reports.report_sender.company_of_farm", lambda f: companies[f]), \
			mock.patch.object(E, "_farm_crops", lambda f: crops[f]), \
			mock.patch.object(E, "_greenhouse_crop", lambda gh, cs: {"B1": "Avocado", "C1": "Coffee"}.get(gh)):
			out = E.sectioned({
				"Torongo": [{"custom_greenhouse": "GH 1"}],
				"Lokitela": [{"custom_greenhouse": "B9"}],
				"Mixed": [{"custom_greenhouse": "B1"}, {"custom_greenhouse": "C1"}],
			})
		self.assertEqual(sorted(out), [
			"Kaitet Ltd. · Lokitela",
			"Kaitet Ltd. · Mixed · Avocado",
			"Kaitet Ltd. · Mixed · Coffee",
			"Karen Roses · Torongo",
		])
