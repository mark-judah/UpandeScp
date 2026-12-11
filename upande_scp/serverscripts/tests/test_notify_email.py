"""The notification summary email: pure rendering, no database."""
import re
import unittest
from datetime import date, datetime

from upande_scp.serverscripts.notify import email as E

START = datetime(2026, 12, 7, 7, 0)
END = datetime(2026, 12, 14, 7, 0)


def ev(title="Sprayed: GH 1", farm="Karen", place="GH 1", already=False, i=0, **kw):
    return {"title": title, "place": place, "farm": farm, "occurred_at": datetime(2026, 12, 8, 9, i % 60),
            "already_sent": already, "ref_doctype": "Work Order", "ref_name": f"WO-{i}", "payload": kw.get("payload", {})}


def fig(block, status, per_ha, thr=10, farm="Lokitela"):
    return {"block": block, "farm": farm, "observation": "Fruit fly", "per_ha": per_ha,
            "threshold_per_ha": thr, "status": status}


def render(sections, level="weekly"):
    return E.render_summary(crop="Avocado", level=level, window_start=START, window_end=END,
                            sections=sections, recipient="gm@example.com")


def report(**kw):
    """A two-group, three-week model: G1 (2 blocks, 4 ha each) and G2 (1 block without area)."""
    def f(b, o, v, t=1.0):
        return {"block": b, "observation": o, "per_ha": v, "threshold_per_ha": t}
    return {
        "week": 50, "year": 2026, "start": date(2026, 12, 7), "end": date(2026, 12, 13), "farm": "Lokitela",
        "logo": kw.get("logo", ""),
        "groups": [
            {"label": "56HA Section", "blocks": [{"name": "B1 - KL", "area_ha": 4}, {"name": "B2 - KL", "area_ha": 4}]},
            {"label": "Other", "blocks": [{"name": "B3 - KL", "area_ha": 0}, {"name": "B4 - KL", "area_ha": 2}]},
        ],
        "weeks": [
            {"label": "Wk 48", "figures": [f("B1 - KL", "Fruit fly", 0.2)], "scouted": ["B1 - KL"]},
            {"label": "Wk 49", "figures": [f("B1 - KL", "Fruit fly", 0.6)], "scouted": ["B1 - KL", "B2 - KL"]},
            {"label": "Wk 50", "figures": [f("B1 - KL", "Fruit fly", 2.0), f("B2 - KL", "Fruit fly", 0.6),
                                           f("B1 - KL", "Mites", 0.3, 0)], "scouted": ["B1 - KL", "B2 - KL", "B4 - KL"]},
        ],
    }


class TestRender(unittest.TestCase):
    def test_subject_by_level(self):
        sec = [{"type": "sprayed", "label": "Sprayed", "events": [ev()], "figures": []}]
        self.assertEqual(render(sec, "daily")[0], "Avocado \u00b7 Mon 14 Dec 2026 daily notices")
        self.assertIn("Roses \u00b7 Mon 7 Dec, 09:00 to 10:00 hourly notices", E.render_summary(
            crop="Roses", level="hourly", window_start=datetime(2026, 12, 7, 9), window_end=datetime(2026, 12, 7, 10),
            sections=sec, recipient="a@b.c")[0])

    def test_weekly_subject_and_header(self):
        subject, html = render([{"type": "per_ha_alert", "label": "Per ha", "events": [ev()], "figures": [],
                                 "report": report()}])
        self.assertEqual(subject, "Avocado \u00b7 Lokitela \u00b7 Week 50 scouting results \u00b7 1 above threshold")
        self.assertIn("Week 50 scouting results", html)
        self.assertIn("Upande &middot; Crop protection", html)
        self.assertIn("Powered by Upande", html)
        self.assertIn("linear-gradient(135deg", html)

    def test_logo_only_when_given(self):
        sec = lambda **k: [{"type": "p", "label": "P", "events": [], "figures": [], "report": report(**k)}]
        self.assertNotIn("<img", render(sec())[1])
        self.assertIn('<img src="https://x.test/l.png"', render(sec(logo="https://x.test/l.png"))[1])

    def test_readable_label(self):
        self.assertEqual(E.readable_label("56HA_SECTION - KL"), "56HA Section")
        self.assertEqual(E.readable_label("Lokitela - KL"), "Lokitela")
        self.assertEqual(E.readable_label("north_block 2"), "North Block 2")

    def test_weekly_report_sections(self):
        _, html = render([{"type": "p", "label": "P", "events": [], "figures": [], "report": report()}])
        for text in ("Week 50 comments", "Per hectare, block by block", "56HA Section average", "All blocks average",
                     "Last 3 weeks", "Data notes", "Wk 48", "Wk 50"):
            self.assertIn(text, html)
        # tiles: one per group, with the average per ha
        self.assertIn("Fruit fly <b", html)
        # comments: the threshold sentence and the highest block
        self.assertIn("above</b> the threshold (1/ha)", html)
        self.assertIn("1 of 2 scouted blocks above threshold (highest B1 - KL 2/ha)", html)
        # no-threshold observation says its average only
        self.assertIn("(no threshold set)", html)
        # severity colours: above, near (>=50%), not scouted
        self.assertIn("color:#c4302b;background:#f6dcda", html)
        self.assertIn("color:#8a5a10;background:#f8ead2", html)
        self.assertIn("color:#8a8780;background:#efeee9", html)
        # data notes
        self.assertIn("3 of 4</b> blocks scouted in week 50", html)
        self.assertIn("Not scouted: B3 - KL", html)
        self.assertIn("No area recorded for B3 - KL", html)
        self.assertIn("Blocks with a reading per week", html)

    def test_columns_are_capped(self):
        rep = report()
        rep["weeks"][-1]["figures"] = [
            {"block": "B1 - KL", "observation": f"Obs {i}", "per_ha": float(i + 1), "threshold_per_ha": 1.0} for i in range(9)]
        _, html = render([{"type": "p", "label": "P", "events": [], "figures": [], "report": rep}])
        self.assertIn("+3 more observations not shown", html)

    def test_escapes_user_text(self):
        rep = report()
        rep["groups"][0]["blocks"][0]["name"] = "<i>B</i>"
        rep["weeks"][-1]["scouted"].append("<i>B</i>")
        _, html = render([{"type": "x", "label": "<b>L</b>",
                           "events": [ev(title='<script>alert("x")</script>', farm="A&B", place="<i>p</i>")],
                           "figures": [], "report": rep}])
        self.assertNotIn("<script>", html)
        self.assertNotIn("<b>L</b>", html)
        self.assertNotIn("<i>B</i>", html)
        self.assertIn("&lt;script&gt;", html)
        self.assertIn("A&amp;B", html)

    def test_already_sent_pill_only_on_flagged(self):
        _, html = render([{"type": "s", "label": "S", "events": [ev(already=True), ev(title="Other", i=1)], "figures": []}])
        self.assertEqual(html.count("already sent</span>"), 1)

    def test_daily_tiles_count_notice_types(self):
        _, html = render([{"type": "s", "label": "Sprayed", "events": [ev(), ev(i=1)], "figures": []},
                          {"type": "r", "label": "Safe to re-enter", "events": [ev(i=2)], "figures": []}], "daily")
        self.assertIn(">Sprayed<", html)
        self.assertIn(">2</b> notices", html)
        self.assertIn(">1</b> notice<", html)

    def test_payload_drops_the_text_line(self):
        _, html = render([{"type": "s", "label": "S", "figures": [], "events": [
            ev(payload={"text": "Sprayed: GH 1 repeats the title", "products": ["A", "B"], "photos": 3})]}])
        self.assertNotIn("repeats the title", html)
        self.assertIn("Products: A, B", html)
        self.assertIn("Photos: 3", html)

    def test_payload_per_ha_against_threshold(self):
        _, html = render([{"type": "s", "label": "S", "figures": [], "events": [
            ev(payload={"per_ha": 2.5, "threshold_per_ha": 1})]}])
        self.assertIn("2.5/ha against a threshold of 1/ha", html)

    def test_flat_figures_list_flagged_first_and_summarise_the_rest(self):
        figs = [fig("B-low", "below", 1), fig("B-near", "near", 6), fig("B-high", "above", 25), fig("B-none", "none", None)]
        _, html = render([{"type": "per_ha_alert", "label": "Per ha", "events": [], "figures": figs}])
        self.assertLess(html.index("B-high"), html.index("B-near"))
        self.assertNotIn("B-low", html)
        self.assertIn("2 readings below threshold or without a reading, not listed", html)

    def test_groups_farm_then_place(self):
        evs = [ev(farm="Zeta", place="P2", i=1), ev(farm="Alpha", place="P9", i=2), ev(farm="Alpha", place="P1", i=3)]
        _, html = render([{"type": "s", "label": "S", "events": evs, "figures": []}], level="daily")
        self.assertLess(html.index(">Alpha<"), html.index(">Zeta<"))
        self.assertLess(html.index(">P1<"), html.index(">P9<"))

    def test_caps_at_200_rows(self):
        evs = [ev(title=f"E{i}", i=i) for i in range(260)]
        _, html = render([{"type": "s", "label": "S", "events": evs, "figures": []}])
        self.assertIn("and 60 more, see SCP", html)
        self.assertIn(">E199", html)
        self.assertNotIn(">E200", html)

    def test_no_events_says_so(self):
        _, html = render([{"type": "s", "label": "S", "events": [], "figures": []}], level="daily")
        self.assertIn("Nothing to report for this day", html)

    def test_email_safe(self):
        _, html = render([{"type": "s", "label": "S", "events": [ev(payload={"products": ["A", "B"], "n": 3})],
                           "figures": [], "report": report()}])
        for bad in ("var(--", "@media", "<select", "<script", "<svg", "border-left", "border-right:3", "prefers-color-scheme"):
            self.assertNotIn(bad, html)
        self.assertIn("font-variant-numeric:tabular-nums", html)
        self.assertIn("Poppins", html)
        self.assertIsNone(re.search("[\U0001F300-\U0001FAFF\u2600-\u27BF]", html))


if __name__ == "__main__":
    unittest.main()


class TestEmbeddedPhotos(unittest.TestCase):
    def ev(self, n, i=0):
        return {"title": f"Thrips photographed {i}", "place": "GH 1", "farm": "F", "occurred_at": START,
                "already_sent": False, "ref_doctype": "Scouting Entry", "ref_name": f"SE-{i}",
                "payload": {"photos": n, "images": [f"/private/files/p{i}-{k}.jpg" for k in range(n)]}}

    def test_photos_sit_in_the_message_capped_per_notice_and_per_email(self):
        events = [self.ev(5, i) for i in range(10)]
        html = render([{"type": "pest_photo", "label": "Pest and disease photos", "events": events, "figures": []}], "daily")[1]
        self.assertEqual(html.count("<img embed="), E.PHOTOS_PER_EMAIL)
        self.assertIn('embed="/private/files/p0-0.jpg"', html)
        self.assertNotIn('embed="/private/files/p0-3.jpg"', html)  # 3 per notice
        self.assertNotIn("Images:", html)

    def test_a_single_file_payload_shows_too_and_other_paths_do_not(self):
        ev = self.ev(0)
        ev["payload"] = {"file": "/files/x.jpg", "images": None}
        bad = self.ev(0, 1)
        bad["payload"] = {"images": ["https://elsewhere/x.jpg"]}
        html = render([{"type": "unidentified_photo", "label": "Unidentified", "events": [ev, bad], "figures": []}], "daily")[1]
        self.assertEqual(html.count("<img embed="), 1)


class TestTrapAndTreeSources(unittest.TestCase):
    def sourced(self, off_target=0):
        rep = report()
        rep["off_target"] = off_target
        rep["weeks"][-1]["figures"] = [
            {"block": "B1 - KL", "observation": "Fruit fly · traps", "per_ha": 1.12, "threshold_per_ha": 1.0},
            {"block": "B1 - KL", "observation": "Fruit fly · trees", "per_ha": 4.4, "threshold_per_ha": 0},
            {"block": "B1 - KL", "observation": "Fruit fly · total", "per_ha": 5.52, "threshold_per_ha": 0},
        ]
        return render([{"type": "p", "label": "P", "events": [], "figures": [], "report": rep}])

    def test_the_total_is_explained_and_not_listed_as_missing_a_threshold(self):
        subject, html = self.sourced()
        self.assertIn("Fruit fly · traps", html)
        self.assertIn("each judged against its own threshold", html)
        self.assertNotRegex(html, r"No threshold is set for[^<]*total")
        self.assertIn("1 above threshold", subject)   # the trap line only, never the total

    def test_off_target_readings_are_noted(self):
        self.assertIn("3 trap readings were of a pest the trap is not set for", self.sourced(3)[1])
        self.assertNotIn("trap readings were of a pest", self.sourced(0)[1])
