import unittest
from unittest import mock

from upande_scp.serverscripts.sprayers import api


def R(*pairs):
    return [{"employee": e, "role": r} for e, r in pairs]


class TestApplyChange(unittest.TestCase):
    def test_add_new_and_existing(self):
        out = api.apply_change(R(("E1", "Supervisor")), "add", "E2", "Sprayer")
        self.assertEqual([r["employee"] for r in out], ["E1", "E2"])
        out = api.apply_change(R(("E1", "")), "add", "E1", "Sprayer")
        self.assertEqual(out, R(("E1", "Sprayer")))

    def test_remove(self):
        out = api.apply_change(R(("E1", ""), ("E2", "")), "remove", "E2")
        self.assertEqual(out, R(("E1", "")))

    def test_remove_last_member_refused(self):
        with self.assertRaises(ValueError):
            api.apply_change(R(("E1", "")), "remove", "E1")

    def test_role_change(self):
        out = api.apply_change(R(("E1", "Sprayer")), "role", "E1", "Pump Operator")
        self.assertEqual(out, R(("E1", "Pump Operator")))
        with self.assertRaises(ValueError):
            api.apply_change(R(("E1", "Sprayer")), "role", "E9", "Sprayer")

    def test_bad_input(self):
        for args in (("zap", "E1", ""), ("add", "", ""), ("add", "E1", "Boss")):
            with self.assertRaises(ValueError):
                api.apply_change([], *args)

    def test_input_not_mutated(self):
        rows = R(("E1", "Sprayer"))
        api.apply_change(rows, "role", "E1", "Supervisor")
        self.assertEqual(rows, R(("E1", "Sprayer")))


class TestCanEditTeam(unittest.TestCase):
    def test_farm_team_needs_the_farm(self):
        sc = {"manager": False, "farms": {"Main"}}
        self.assertTrue(api.can_edit_team(sc, "Main", True))
        self.assertFalse(api.can_edit_team(sc, "Other", True))

    def test_unfarmed_team_open_to_creators_not_supervisors(self):
        sc = {"manager": False, "farms": {"Main"}}
        self.assertTrue(api.can_edit_team(sc, None, True))
        self.assertFalse(api.can_edit_team(sc, None, False))
        self.assertTrue(api.can_edit_team({"manager": True, "farms": None}, None, False))


class TestChangeTeamMember(unittest.TestCase):
    def _doc(self, farm, rows):
        d = mock.MagicMock()
        d.get.side_effect = lambda k, default=None: {"custom_farm": farm, "team": rows}.get(k, default)
        d.name = "T"
        return d

    def _run(self, farm, rows, emp_info, **kw):
        row = lambda e, r: mock.Mock(name1=e, role=r)
        doc = self._doc(farm, [row(*x) for x in rows])
        fr = mock.MagicMock()
        fr.PermissionError = PermissionError
        fr.throw.side_effect = lambda msg, *a: (_ for _ in ()).throw(Exception(msg))
        fr.get_doc.return_value = doc
        fr.get_roles.return_value = [api.CREATOR_ROLE]
        fr.db.get_value.side_effect = lambda dt, n, f=None, **k: emp_info if dt == "Employee" else "Co"
        with mock.patch.object(api, "scope", return_value={"manager": False, "farms": {"Main"}}), \
             mock.patch.object(api, "frappe", fr), \
             mock.patch.object(api, "get_spray_teams_one", return_value={"name": "T"}):
            api.change_team_member("T", **kw)
        return doc

    def test_unfarmed_team_adds_without_company_check(self):
        info = mock.Mock(status="Active", company="Whatever")
        doc = self._run(None, [("E1", "")], info, action="add", employee="E2", role="Sprayer")
        doc.set.assert_called_with("team", [{"name1": "E1", "role": ""}, {"name1": "E2", "role": "Sprayer"}])
        doc.save.assert_called_once()

    def test_farm_team_add_checks_company_and_status(self):
        with self.assertRaises(Exception):
            self._run("Main", [("E1", "")], mock.Mock(status="Active", company="Elsewhere"),
                      action="add", employee="E2")
        with self.assertRaises(Exception):
            self._run(None, [("E1", "")], mock.Mock(status="Left", company="Co"),
                      action="add", employee="E2")

    def test_other_farm_refused(self):
        with self.assertRaises(Exception):
            self._run("Other", [("E1", "")], mock.Mock(), action="remove", employee="E1")
