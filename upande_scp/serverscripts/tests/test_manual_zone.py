import contextlib
"""Who decides the zone of a scouting entry: GPS, or the scout.

Setting: Scouting and Crop Protection Settings -> "Zone from".

  GPS only (default)               the zone is matched from the GPS point; an
                                   entry whose zone cannot be resolved is refused;
                                   a zone the client sends is ignored.
  Scout's pick, checked by GPS     the zone the scout chose is kept even when GPS
                                   cannot resolve one, and GPS only checks it.

The endpoint tests drive ``createScoutingEntry`` with every database touchpoint
replaced by a fake, so they need no schema change and write nothing: they run
against any site, in either mode, and prove the behaviour of the code itself.
"""

import types
import unittest
from unittest import mock

import frappe

from upande_scp.serverscripts.mobile import create_scouting_entry as ce
from upande_scp.serverscripts.mobile import geo_utils
from upande_scp.serverscripts.scouting import zone_source

GPS = zone_source.GPS_ONLY
PICK = zone_source.SCOUT_PICK
BED = "GH 01 - X - Bed 1"


class TestDistanceToNamedZone(unittest.TestCase):
    def test_unmeasurable_is_none_not_zero(self):
        """0.0 would read as a perfect fix. A farm with no surveyed beds would
        look flawlessly accurate, which is the opposite of the truth."""
        self.assertIsNone(geo_utils.get_distance_to_zone(None, None, "any"))
        self.assertIsNone(geo_utils.get_distance_to_zone("1.0", "36.0", ""))
        self.assertIsNone(geo_utils.get_distance_to_zone("bad", "36.0", "z"))

    def test_zone_with_no_geometry_is_none(self):
        with mock.patch.object(geo_utils, "_get_cached_zones", return_value=[]):
            self.assertIsNone(geo_utils.get_distance_to_zone("1.0", "36.0", "no-such-zone"))

    def test_measures_metres_to_the_named_zone_only(self):
        from shapely.geometry import LineString
        from shapely.ops import transform
        from pyproj import Transformer

        epsg = geo_utils.get_dynamic_utm_epsg(-5.0, -150.0)
        to_utm = Transformer.from_crs("EPSG:4326", epsg, always_xy=True).transform
        zones = [
            {"name": "near", "bed": "b", "line_utm": transform(to_utm, LineString([(-150.0, -5.001), (-150.0, -4.999)]))},
            {"name": "far", "bed": "b", "line_utm": transform(to_utm, LineString([(-149.99, -5.001), (-149.99, -4.999)]))},
        ]
        with mock.patch.object(geo_utils, "_get_cached_zones", return_value=zones):
            d_near = geo_utils.get_distance_to_zone(-5.0, -150.0, "near")
            d_far = geo_utils.get_distance_to_zone(-5.0, -150.0, "far")
        self.assertAlmostEqual(d_near, 0.0, places=1)
        # 0.01 degrees of longitude at the equator is ~1.1 km
        self.assertGreater(d_far, 1000)


class TestZoneSourceSetting(unittest.TestCase):
    def _with(self, mode, tol=None):
        values = {"zone_from": mode, "zone_mismatch_distance_m": tol}
        patches = [
            mock.patch.object(zone_source, "_single", side_effect=values.get),
            mock.patch.object(zone_source, "_stored", side_effect=values.get),
        ]
        stack = contextlib.ExitStack()
        for p in patches:
            stack.enter_context(p)
        return stack

    def test_unset_means_gps_only(self):
        """A site that never saved the setting must behave as before."""
        with self._with(None):
            self.assertEqual(zone_source.zone_from(), GPS)
            self.assertFalse(zone_source.scout_picks_zone())

    def test_blank_or_unknown_value_means_gps_only(self):
        for junk in ("", "Manual", "gps"):
            with self._with(junk):
                self.assertFalse(zone_source.scout_picks_zone())

    def test_zone_walk_is_off_unless_the_scout_picks(self):
        for mode in (None, "", GPS):
            with self._with(mode):
                self.assertFalse(zone_source.walk_enabled())
        with self._with(PICK):
            self.assertTrue(zone_source.walk_enabled())

    def test_scout_pick_mode(self):
        with self._with(PICK):
            self.assertTrue(zone_source.scout_picks_zone())

    def test_tolerance_default_zero_and_negative(self):
        with self._with(PICK, None):
            self.assertEqual(zone_source.tolerance_m(), zone_source.DEFAULT_TOLERANCE_M)
        with self._with(PICK, 0):
            self.assertEqual(zone_source.tolerance_m(), 0.0)
        with self._with(PICK, 40):
            self.assertEqual(zone_source.tolerance_m(), 40.0)
        with self._with(PICK, -3):
            self.assertEqual(zone_source.tolerance_m(), zone_source.DEFAULT_TOLERANCE_M)

    def test_verdicts(self):
        v = zone_source.verdict
        self.assertEqual(v(None, False, 5, 15), "No Fix")
        self.assertEqual(v(None, True, 5, 15), "No Geometry")
        self.assertEqual(v(19.9, True, 5, 15), "Verified")
        self.assertEqual(v(20.1, True, 5, 15), "Far")
        # the fix's own accuracy widens the allowance
        self.assertEqual(v(40, True, 30, 15), "Verified")


class _FakeDoc:
    """Stands in for Scouting Entry / Scouting Entry Metadata."""

    created = []

    def __init__(self, doctype):
        self.doctype = doctype
        self.name = f"{doctype}-1"
        self.flags = types.SimpleNamespace()
        _FakeDoc.created.append(self)

    def insert(self, *a, **k):
        return self

    def append(self, *a, **k):
        return None


def _run(payload, mode, *, geo_zone=None, zone_bed=BED, distance=None):
    """Drive the endpoint; returns (response data, http status, docs made)."""
    _FakeDoc.created = []
    resp = frappe._dict()
    request = types.SimpleNamespace(get_json=lambda: payload)
    geo = (geo_zone, 0.9, {"distance": "1.0", "buffer": "2.0", "fallback": False}) if geo_zone else (
        None, 0.0, {"distance": "0.0", "buffer": "0.0", "fallback": False})
    with mock.patch.object(ce.frappe, "request", request, create=True), \
            mock.patch.object(ce.frappe, "response", resp, create=True), \
            mock.patch.object(ce.frappe, "log_error", side_effect=lambda *a, **k: None), \
            mock.patch.object(ce.frappe, "new_doc", side_effect=lambda dt: _FakeDoc(dt)), \
            mock.patch.object(ce.frappe, "get_all", return_value=[types.SimpleNamespace(name="EMP-1")]), \
            mock.patch.object(ce.frappe.db, "get_value", return_value=zone_bed), \
            mock.patch.object(ce.frappe.db, "set_value"), \
            mock.patch.object(ce.frappe.db, "get_single_value", return_value=0), \
            mock.patch.object(ce.frappe.db, "commit"), \
            mock.patch.object(ce.frappe.db, "rollback"), \
            mock.patch.object(ce.greenhouse_alias, "apply_to_batch", side_effect=lambda d: d), \
            mock.patch.object(ce.confirmation, "matching_finds", return_value=[]), \
            mock.patch.object(ce.evaluation_scope, "is_evaluator", return_value=False), \
            mock.patch.object(ce.zero_tolerance, "refusal", return_value=None), \
            mock.patch.object(ce.zero_tolerance, "register"), \
            mock.patch.object(ce, "clamp_future_capture", side_effect=lambda d, t: (d, t, False)), \
            mock.patch.object(ce, "_is_duplicate_by_client_id", return_value=None), \
            mock.patch.object(ce, "_is_duplicate_by_time_window", return_value=False), \
            mock.patch.object(ce, "get_zone_from_coordinates", return_value=geo), \
            mock.patch.object(ce, "get_distance_to_zone", return_value=distance), \
            mock.patch.object(zone_source, "_single", side_effect={"zone_from": mode}.get):
        ce.createScoutingEntry()
    docs = {d.doctype: d for d in _FakeDoc.created}
    return resp["data"], resp.http_status_code, docs


def _payload(**over):
    base = {
        "client_id": "t-1", "scouts_name": "scout@example.com",
        "greenhouse": "GH 01 - X", "bed": BED,
        "latitude": "-5.0", "longitude": "-150.0", "accuracy": 5,
        "date_of_capture": "2026-08-25", "time_of_capture": "10:00:00",
    }
    base.update(over)
    return base


class TestGpsOnlyModeIsUnchanged(unittest.TestCase):
    def test_gps_zone_is_used_and_client_zone_is_ignored(self):
        data, status, docs = _run(
            _payload(zone="Z-picked"), GPS, geo_zone="Z-gps", distance=3.0)
        self.assertEqual(status, 200)
        self.assertEqual(data[0]["determined_zone"], "Z-gps")
        self.assertEqual(docs["Scouting Entry"].zone, "Z-gps")
        self.assertEqual(data[0]["zone_source"], "GPS")
        self.assertIsNone(data[0]["zone_verification"])
        self.assertFalse(hasattr(docs["Scouting Entry Metadata"], "selected_zone"))

    def test_old_app_zone_fields_raise_no_verdict_when_off(self):
        """An old handset still sends its pick and zone_source; with the walk off
        neither is stored, measured or flagged."""
        with mock.patch.object(zone_source, "verdict") as verdict:
            data, status, docs = _run(
                _payload(zone="Z-picked", zone_source="Manual", selected_zone="Z-picked"),
                GPS, geo_zone="Z-gps", distance=500.0)
        verdict.assert_not_called()
        self.assertEqual(status, 200)
        self.assertEqual(docs["Scouting Entry"].zone_source, "GPS")
        self.assertIsNone(data[0]["zone_verification"])
        self.assertIsNone(data[0]["selected_zone_distance"])

    def test_unresolvable_zone_is_refused(self):
        data, status, _ = _run(_payload(zone="Z-picked"), GPS, geo_zone=None)
        self.assertEqual(status, 400)
        self.assertEqual(data[0]["status"], "error")
        self.assertIn("Could not determine zone", data[0]["message"])

    def test_a_missing_fix_is_refused_even_with_a_zone(self):
        data, status, _ = _run(
            _payload(zone="Z-picked", latitude=None, longitude=None), GPS)
        self.assertEqual(status, 400)
        self.assertEqual(data[0]["message"], "Latitude and longitude are required.")


class TestScoutsPickMode(unittest.TestCase):
    def test_pick_is_accepted_when_gps_cannot_resolve_a_zone(self):
        """The site whose beds were never surveyed: every entry used to be refused."""
        data, status, docs = _run(
            _payload(zone="Z-picked"), PICK, geo_zone=None, distance=None)
        self.assertEqual(status, 200)
        self.assertEqual(docs["Scouting Entry"].zone, "Z-picked")
        self.assertEqual(docs["Scouting Entry"].zone_source, "Manual")
        self.assertEqual(data[0]["zone_verification"], "No Geometry")
        meta = docs["Scouting Entry Metadata"]
        self.assertEqual(meta.selected_zone, "Z-picked")
        self.assertIsNone(meta.selected_zone_distance)

    def test_calculated_zone_keeps_what_gps_thought(self):
        data, status, docs = _run(
            _payload(zone="Z-10"), PICK, geo_zone="Z-1", distance=34.0)
        self.assertEqual(docs["Scouting Entry"].zone, "Z-10")
        self.assertEqual(docs["Scouting Entry Metadata"].calculated_zone, "Z-1")
        self.assertEqual(docs["Scouting Entry Metadata"].selected_zone_distance, 34.0)
        self.assertEqual(data[0]["zone_verification"], "Far")
        self.assertEqual(data[0]["zone_source"], "Manual")

    def test_close_pick_is_verified(self):
        data, _, _ = _run(_payload(zone="Z-1"), PICK, geo_zone="Z-1", distance=4.0)
        self.assertEqual(data[0]["zone_verification"], "Verified")

    def test_missing_fix_with_a_pick_still_saves(self):
        data, status, docs = _run(
            _payload(zone="Z-picked", latitude=None, longitude=None), PICK)
        self.assertEqual(status, 200)
        self.assertEqual(data[0]["zone_verification"], "No Fix")
        self.assertEqual(docs["Scouting Entry"].zone, "Z-picked")

    def test_missing_fix_and_no_pick_is_refused(self):
        data, status, _ = _run(
            _payload(latitude=None, longitude=None), PICK)
        self.assertEqual(status, 400)
        self.assertIn("when no zone is selected", data[0]["message"])

    def test_no_pick_falls_back_to_gps(self):
        data, status, docs = _run(_payload(), PICK, geo_zone="Z-gps", distance=None)
        self.assertEqual(status, 200)
        self.assertEqual(docs["Scouting Entry"].zone, "Z-gps")
        self.assertEqual(docs["Scouting Entry"].zone_source, "GPS")

    def test_no_pick_and_no_gps_zone_is_refused(self):
        data, status, _ = _run(_payload(), PICK, geo_zone=None)
        self.assertEqual(status, 400)
        self.assertIn("No zone was selected", data[0]["message"])

    def test_unknown_zone_name_falls_back_to_gps(self):
        data, status, docs = _run(
            _payload(zone="nope"), PICK, geo_zone="Z-gps", zone_bed=None)
        self.assertEqual(docs["Scouting Entry"].zone, "Z-gps")
        self.assertEqual(data[0]["zone_source"], "GPS")
        self.assertEqual(data[0]["zone_detection_details"]["selected_zone_unknown"], "nope")

    def test_zone_from_another_bed_falls_back_to_gps(self):
        data, status, docs = _run(
            _payload(zone="Z-other"), PICK, geo_zone="Z-gps", zone_bed="Other - Bed 9")
        self.assertEqual(docs["Scouting Entry"].zone, "Z-gps")


class TestSchema(unittest.TestCase):
    """Reads the doctype json, so it holds before the site is migrated."""

    def _fields(self, doctype_dir):
        import json
        import os
        root = os.path.join(os.path.dirname(ce.__file__), "..", "..", "upande_scp", "doctype")
        with open(os.path.join(root, doctype_dir, doctype_dir + ".json")) as fh:
            return {f["fieldname"]: f for f in json.load(fh)["fields"]}

    def test_setting_defaults_to_gps_only(self):
        f = self._fields("scouting_and_crop_protection_settings")["zone_from"]
        self.assertEqual(f["default"], "GPS only")
        self.assertEqual(f["options"].split("\n"), [GPS, PICK])

    def test_zone_source_is_on_the_scouting_entry(self):
        f = self._fields("scouting_entry")
        self.assertIn("zone_source", f)
        self.assertEqual(f["zone_source"]["options"].split("\n"), ["", "GPS", "Manual"])

    def test_fix_is_not_mandatory_at_doctype_level(self):
        """The sync endpoint enforces the fix (see the missing-fix tests);
        the doctype stays open so block entries and no-fix sites can save."""
        f = self._fields("scouting_entry")
        for name in ("latitude", "longitude"):
            self.assertFalse(f[name].get("mandatory_depends_on"))
            self.assertFalse(f[name].get("reqd"))

    def test_distance_field_warns_it_is_meaningless_without_its_verdict(self):
        """A Float coerces None to 0, so the column alone cannot say 'no reading'."""
        f = self._fields("scouting_entry_metadata")
        self.assertIn("Verified or Far", f["selected_zone_distance"]["description"])
        self.assertEqual(
            f["zone_verification"]["options"].split("\n"),
            ["", "Verified", "Far", "No Fix", "No Geometry"])
