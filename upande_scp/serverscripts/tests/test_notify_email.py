"""The notification summary email: pure rendering, no database."""
import re
import unittest
from datetime import datetime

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


class TestRender(unittest.TestCase):
    def test_subject_and_header(self):
        subject, html = render([{"type": "sprayed", "label": "Sprayed", "events": [ev()], "figures": []}])
        self.assertIn("Avocado weekly summary", subject)
        self.assertIn("7 Dec to 14 Dec 2026", subject)
        self.assertIn("Weekly summary", html)

    def test_escapes_user_text(self):
        _, html = render([{"type": "x", "label": "<b>L</b>",
                           "events": [ev(title='<script>alert("x")</script>', farm="A&B", place="<i>p</i>")],
                           "figures": []}])
        self.assertNotIn("<script>", html)
        self.assertNotIn("<b>L</b>", html)
        self.assertIn("&lt;script&gt;", html)
        self.assertIn("A&amp;B", html)

    def test_already_sent_pill_only_on_flagged(self):
        _, html = render([{"type": "s", "label": "S", "events": [ev(already=True), ev(title="Other", i=1)], "figures": []}])
        self.assertEqual(html.count("already sent</span>"), 1)

    def test_figures_worst_first_with_pills(self):
        figs = [fig("B-low", "below", 1), fig("B-near", "near", 6), fig("B-high", "above", 25), fig("B-none", "none", None)]
        _, html = render([{"type": "per_ha_alert", "label": "Per ha", "events": [], "figures": figs}])
        order = [html.index(x) for x in ("B-high", "B-near", "B-low", "B-none")]
        self.assertEqual(order, sorted(order))
        for fg, bg in (("#c2412d", "#fbe4de"), ("#b7791f", "#fdf0d6"), ("#2f7d55", "#dff1e6"), ("#8a918d", "#eeede8")):
            self.assertIn(f"color:{fg};background:{bg}", html)

    def test_above_within_status_ranks_by_ratio(self):
        figs = [fig("A-small", "above", 11), fig("A-big", "above", 40)]
        _, html = render([{"type": "t", "label": "T", "events": [], "figures": figs}])
        self.assertLess(html.index("A-big"), html.index("A-small"))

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
        subject, html = render([{"type": "s", "label": "S", "events": [], "figures": []}], level="daily")
        self.assertIn("Nothing to report for this day", html)
        self.assertIn("nothing new", subject)

    def test_weekly_leads_with_totals_daily_does_not(self):
        sec = [{"type": "s", "label": "Sprayed", "events": [ev(), ev(i=1)], "figures": []}]
        
        self.assertIn(">Totals<", render(sec, "weekly")[1])
        self.assertNotIn(">Totals<", render(sec, "daily")[1])

    def test_email_safe(self):
        _, html = render([{"type": "s", "label": "S", "events": [ev(payload={"products": ["A", "B"], "n": 3})],
                           "figures": [fig("B1", "above", 20)]}])
        for bad in ("var(--", "@media", "<select", "<script", "border-left", "border-right:3", "prefers-color-scheme"):
            self.assertNotIn(bad, html)
        self.assertIn("font-variant-numeric:tabular-nums", html)
        # no emoji / pictographs
        self.assertIsNone(re.search("[\U0001F300-\U0001FAFF☀-➿]", html))
        self.assertIn("Products: A, B", html)

    def test_hourly_window_label(self):
        subject, _ = E.render_summary(crop="Roses", level="hourly", window_start=datetime(2026, 12, 8, 9),
                                      window_end=datetime(2026, 12, 8, 10), sections=[], recipient="a@b.c")
        self.assertIn("Roses hourly summary", subject)
        self.assertIn("09:00 to 10:00", subject)


if __name__ == "__main__":
    unittest.main()
