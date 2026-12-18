"""The weekly scouting report email (``notify.email.render_summary``, the Friday
per-ha summary) as a downloadable PDF.

The HTML is the email's own: the same builders (``digest.week_figures``,
``digest.week_report``) and the same renderer, so the PDF cannot drift from what
goes out. The only change is a ``<style>`` block added for the PDF render: Poppins
is embedded from the app's bundled font files with ``@font-face`` (WeasyPrint
reads them straight from disk and subsets them into the file) and the page is set
to A4. The email keeps its own font stack; nothing here touches it.

WeasyPrint is used rather than wkhtmltopdf because wkhtmltopdf ignores
``@font-face`` and would need Poppins installed on the server as a system font.
If WeasyPrint cannot be imported, ``frappe.utils.pdf.get_pdf`` renders the same
HTML (Poppins then resolves only if installed as a system font).
"""
from __future__ import annotations

import os
import re
from datetime import datetime, timedelta

import frappe

from upande_scp.serverscripts.common import crop_scope
from upande_scp.serverscripts.notify import digest, levels
from upande_scp.serverscripts.notify import email as render_email
from upande_scp.serverscripts.scouting import cumulative_per_ha as C

FONT_WEIGHTS = (400, 500, 600, 700)
FIGURE_TYPE = "per_ha_alert"


def fonts_dir() -> str:
	return frappe.get_app_path("upande_scp", "public", "fonts")


def font_face_css() -> str:
	"""``@font-face`` rules pointing at the bundled Poppins files on disk."""
	out = []
	for w in FONT_WEIGHTS:
		path = os.path.join(fonts_dir(), f"poppins-{w}.ttf")
		if os.path.exists(path):
			out.append(
				f"@font-face{{font-family:'Poppins';font-style:normal;font-weight:{w};"
				f"src:url('file://{path}') format('truetype');}}"
			)
	return "".join(out)


PDF_CSS = (
	"@page{size:A4;margin:8mm;}"
	"html,body{-webkit-print-color-adjust:exact;print-color-adjust:exact;}"
	"body,table,td,div,span,a,b{font-family:'Poppins',sans-serif;}"
	# WeasyPrint ignores the width attribute the email's tables rely on: restore it so the
	# banner, tiles and tables span the A4 content width like the email.
	"table{border-collapse:separate;}"
	"tr{page-break-inside:avoid;}"
	"table[width='100%']{width:100%;}"
	"body>table,body>table>tbody>tr>td>table{width:100%;max-width:none;}"
	"td[width='25%']{width:25%;}"
	# even tile grid: equal width, equal height per row, figure and unit kept together
	"table.tilegrid,table.tilegrid>tbody{display:block;width:100%;}"
	"tr.tiles{display:flex;width:100%;}"
	"td[width='25%']{display:flex;flex:1 1 0;min-width:0;box-sizing:border-box;}"
	".tile{flex:1 1 auto;box-sizing:border-box;background:#ffffff;border:1px solid #e9e8e3;border-radius:14px;padding:14px;}"
	".nw{white-space:nowrap;}"
	".dot{display:inline-block;width:7px;height:7px;border-radius:50%;margin-right:5px;vertical-align:1px;}"
)

_TILE_OPEN = re.compile(
	r'(<td width="25%" valign="top" style="padding:4px;">)<table [^>]*><tr><td valign="top" style="padding:14px;">(.*?)</td></tr></table></td>', re.S)

_DOT = re.compile(r'<div style="([^"]*?)color:(#[0-9a-fA-F]{3,6});([^"]*)">&#9679;&nbsp;')
_FIGURE = re.compile(r'(<b style="[^"]*">[^<]*</b>/ha)')


_IMG = re.compile(r'(<img src=")([^"]+)(")')


def _local_file(url: str) -> str | None:
	"""The disk path behind a site URL (``/assets/<app>/...``, ``/files/...``, ``/private/files/...``)."""
	from urllib.parse import urlparse

	path = urlparse(url).path
	if path.startswith("/assets/"):
		app, _, rest = path[len("/assets/"):].partition("/")
		cand = frappe.get_app_path(app, "public", rest) if rest else None
	elif path.startswith("/files/"):
		cand = frappe.get_site_path("public", path.lstrip("/"))
	elif path.startswith("/private/files/"):
		cand = frappe.get_site_path(path.lstrip("/"))
	else:
		cand = None
	return cand if cand and os.path.isfile(cand) else None


def inline_images(html: str) -> str:
	"""Local images become data URIs, so the PDF never fetches over the network."""
	import base64
	import mimetypes

	def sub(m):
		path = _local_file(m.group(2))
		if not path:
			return m.group(0)
		mime = mimetypes.guess_type(path)[0] or "image/png"
		with open(path, "rb") as fh:
			return f'{m.group(1)}data:{mime};base64,{base64.b64encode(fh.read()).decode()}{m.group(3)}'

	return _IMG.sub(sub, html)


def pdf_safe(html: str) -> str:
	"""PDF-only tidying of the email HTML: glyphs Poppins lacks become drawn shapes, and
	a figure stays with its unit. The email itself is not changed."""
	html = inline_images(html)
	# tile cards: tables do not stretch to a row's height in WeasyPrint, divs in a flex row do
	html = html.replace('<tr><td width="25%"', '<tr class="tiles"><td width="25%"')
	html = html.replace('style="table-layout:fixed;"><tr class="tiles">', 'class="tilegrid" style="table-layout:fixed;"><tr class="tiles">')
	html = _TILE_OPEN.sub(r'\1<div class="tile">\2</div></td>', html)
	html = _DOT.sub(
		lambda m: f'<div style="{m.group(1)}color:{m.group(2)};{m.group(3)}">'
		f'<span class="dot" style="background:{m.group(2)};"></span>', html)
	html = html.replace("&#9679;&nbsp;", "")
	return _FIGURE.sub(r'<span class="nw">\1</span>', html)


def weekly_html(crop: str, week_day, farms=None, recipient: str = "") -> tuple[str, str]:
	"""``(subject, html)`` of the weekly scouting email for the ISO week holding
	``week_day``, limited to ``farms`` (all the crop's blocks when empty). Built the
	way ``digest._send_crop`` builds a farm person's weekly email."""
	week_day = frappe.utils.getdate(week_day)
	start, end = levels_week(week_day)
	figures = digest.week_figures(crop, week_day)
	if farms:
		figures = [f for f in figures if f.get("farm") in set(farms)]
	section = {"type": FIGURE_TYPE, "label": levels.TYPES[FIGURE_TYPE], "events": [], "figures": figures}
	report = digest.week_report(crop, week_day, farms)
	if report:
		section["report"] = report
	return render_email.render_summary(
		crop=crop, level="weekly", window_start=start, window_end=end,
		sections=[section], recipient=recipient or frappe.session.user,
	)


def levels_week(day) -> tuple[datetime, datetime]:
	"""Monday 00:00 to the next Monday 00:00 around ``day``."""
	monday = datetime.combine(day - timedelta(days=day.weekday()), datetime.min.time())
	return monday, monday + timedelta(days=7)


def pdf_html(html: str) -> str:
	"""The email HTML with the PDF-only ``<style>`` (Poppins embedded, A4) in its head."""
	style = f"<style>{font_face_css()}{PDF_CSS}</style>"
	html = pdf_safe(html)
	return html.replace("</head>", style + "</head>", 1) if "</head>" in html else style + html


def render_pdf(html: str) -> bytes:
	try:
		from weasyprint import HTML
	except Exception:
		from frappe.utils.pdf import get_pdf

		return get_pdf(html, options={"page-size": "A4"})
	return HTML(string=html, base_url=fonts_dir()).write_pdf()


def _farms_for_user(crop: str, farm) -> list[str]:
	allowed = crop_scope.scoped_farms(crop, frappe.session.user)
	names = [f for f in frappe.parse_json(farm) if f] if isinstance(farm, str) and farm.startswith("[") else (
		[f.strip() for f in str(farm or "").split(",") if f.strip()]
	)
	if allowed is not None:
		bad = [f for f in names if f not in allowed]
		if bad:
			frappe.throw(f"{bad[0]} is not a farm you have access to for {crop}.", frappe.PermissionError)
		if not names:
			names = sorted(allowed)
	return names


def filename(crop: str, farms, week_day) -> str:
	y, w, _ = frappe.utils.getdate(week_day).isocalendar()
	who = farms[0] if len(farms) == 1 else "all-farms"
	return f"{crop}_{who}_weekly_report_{y}-W{w:02d}.pdf".replace(" ", "_")


@frappe.whitelist()
def download_weekly_scouting_pdf(crop: str, week_day=None, farm=None):
	"""The weekly scouting email for ``crop`` as a PDF download. ``week_day`` is any
	day of the ISO week (default: the week just ended); ``farm`` one farm, several
	(comma or JSON list), or empty for every farm the user may see."""
	crop_scope.assert_crop(crop)
	if not C.is_block_crop(crop):
		frappe.throw(f"{crop} has no weekly per-hectare report.")
	farms = _farms_for_user(crop, farm)
	day = frappe.utils.getdate(week_day) if week_day else frappe.utils.getdate() - timedelta(days=7)
	_subject, html = weekly_html(crop, day, farms)
	pdf = render_pdf(pdf_html(html))
	frappe.local.response.filename = filename(crop, farms, day)
	frappe.local.response.filecontent = pdf
	frappe.local.response.type = "download"
