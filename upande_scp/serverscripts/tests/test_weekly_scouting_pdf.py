"""The weekly scouting email as a PDF: same builders and renderer as the email, Poppins embedded."""
import unittest
from datetime import date
from unittest import mock

from upande_scp.serverscripts.notify import digest, weekly_pdf as P
from upande_scp.serverscripts.notify import email as E
from upande_scp.serverscripts.tests.test_notify_email import fig, report

DAY = date(2026, 12, 9)


def build(**kw):
    figures = [fig("B1 - KL", "above", 12)]
    with mock.patch.object(digest, "week_figures", return_value=figures) as wf, \
            mock.patch.object(digest, "week_report", return_value=report()) as wr:
        out = P.weekly_html("Avocado", DAY, kw.get("farms"))
    return out, wf, wr


class TestWeeklyScoutingPdf(unittest.TestCase):
    def test_uses_the_emails_builders_and_renderer(self):
        (subject, html), wf, wr = build(farms=["Lokitela"])
        wf.assert_called_once_with("Avocado", DAY)
        wr.assert_called_once_with("Avocado", DAY, ["Lokitela"])
        import inspect
        self.assertIn("render_email.render_summary", inspect.getsource(digest._render))
        self.assertIn("Week 50 scouting results", html)
        self.assertIn("Week 50 scouting results", subject)

    def test_pdf_html_declares_poppins(self):
        (_, html), _, _ = build()
        out = P.pdf_html(html)
        self.assertIn("font-family:'Poppins'", out)
        self.assertIn("@font-face", out)
        self.assertIn("poppins-600.ttf", out)
        self.assertIn("@page", out)
        # the email itself is unchanged: no file:// font face in it
        self.assertNotIn("file://", html)
        self.assertIn("Poppins,", html)

    def test_pdf_bytes(self):
        (_, html), _, _ = build()
        pdf = P.render_pdf(P.pdf_html(html))
        self.assertIsInstance(pdf, bytes)
        self.assertTrue(pdf.startswith(b"%PDF"))
        self.assertGreater(len(pdf), 5000)

    def test_filename(self):
        self.assertEqual(P.filename("Avocado", ["Lokitela"], DAY), "Avocado_Lokitela_weekly_report_2026-W50.pdf")
        self.assertEqual(P.filename("Avocado", [], DAY), "Avocado_all-farms_weekly_report_2026-W50.pdf")

    def test_logo_is_inlined_and_glyphs_replaced(self):
        (_, html), _, _ = build()
        html = html.replace("<title>", '<img src="https://x.invalid/assets/upande_scp/images/upande_logo.png"><title>', 1)
        out = P.pdf_safe(html)
        self.assertIn("data:image/png;base64,", out)
        self.assertNotIn("x.invalid", out)
        self.assertNotIn("&#9679;", out)

    def test_fallback_logo_is_a_local_asset(self):
        self.assertTrue(P._local_file(digest.FALLBACK_LOGO))
