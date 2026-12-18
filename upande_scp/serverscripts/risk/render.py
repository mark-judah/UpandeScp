"""Greenhouse risk profile: the workbook, the PDF and the email, from ``data.build_grid``.

The workbook mirrors the farm's sheet (title, farm and week, then Sr No / Parameter /
Criteria / one column per greenhouse / Farm Score, the Total Risk Score row and the
interpretation). Cells hold the points scored, as the sheet's do; a second sheet per
farm holds what was actually observed (catches, incidences, days since the last
spray). The PDF and email are dressed like the other SCP report emails: ink and
paper, Poppins, hairlines, pills for the bands, no strips, no emoji.
"""
from __future__ import annotations

import io
from html import escape as esc

from upande_scp.serverscripts.risk import scoring as S

# Band colours, restrained: (text, tint) for light grounds, and a fill for the workbook.
BAND_COLOURS = {
    S.LOW: ("#3f6b2d", "#e6efdf", "C6DDB8"),
    S.MEDIUM: ("#8a6508", "#f4ead0", "F3DC9C"),
    S.HIGH: ("#9c3024", "#f3dcd8", "EDB4AC"),
}
INK, PAPER, MUTED, LINE, CARD = "#161514", "#f4f3ef", "#6f6a61", "#e4e1d9", "#ffffff"
FONT = "Poppins,'Avenir Next',Avenir,'Century Gothic','Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif"


def criteria(row) -> str:
    """The sheet's criteria text: '0 = 0, 1≥ = 7'."""
    return f"0 = 0, {row['threshold']:g}\u2265 = {row['weight']:g}"


def week_text(g) -> str:
    return f"Week {g['week']}, {g['year']} ({g['start']:%d %b} to {g['end']:%d %b})"


def interpretation(profile) -> list[str]:
    lo, mid = profile["low_max"], profile["medium_max"]
    return [f"0\u2013{lo:g} = Low", f"{lo + 1:g} to {mid:g} = Medium", f"\u2265{mid + 1:g} = High"]


def basis_note(profile, max_points) -> str:
    if profile["basis"] == S.BASIS_SCALED:
        return f"Total Risk Score = sum of the parameter points, scaled to 10 (of {max_points:g} possible)"
    return f"Total Risk Score = sum of the parameter points (up to {max_points:g}); bands apply to the points"


# ── workbook ────────────────────────────────────────────────────────────────


def workbook_bytes(grids: list[dict]) -> bytes:
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
    from openpyxl.utils import get_column_letter

    wb = Workbook()
    wb.remove(wb.active)
    bold = Font(name="Poppins", bold=True)
    plain = Font(name="Poppins")
    thin = Side(style="thin", color="D9D6CC")
    box = Border(left=thin, right=thin, top=thin, bottom=thin)
    ink = PatternFill("solid", fgColor="161514")
    head = PatternFill("solid", fgColor="E9E7DF")
    centre = Alignment(horizontal="center", vertical="center", wrap_text=True)

    def fill(band):
        return PatternFill("solid", fgColor=BAND_COLOURS[band][2])

    for g in grids:
        profile, ghs = g["profile"], g["greenhouses"]
        ws = wb.create_sheet(g["farm"][:31])
        n = len(ghs)
        last = 3 + n + 1
        ws.merge_cells(start_row=1, start_column=2, end_row=1, end_column=last)
        c = ws.cell(1, 2, profile["title"].upper())
        c.font, c.fill, c.alignment = Font(name="Poppins", bold=True, size=16, color="F4F3EF"), ink, centre
        ws.row_dimensions[1].height = 30
        ws.cell(2, 2, f"Farm: {g['farm']}").font = bold
        ws.cell(2, 3, "Week").font = bold
        ws.cell(2, 4, week_text(g)).font = plain
        heads = ["Sr No", "Parameter", "Criteria"] + [x["label"] for x in ghs] + ["Farm Score"]
        for i, h in enumerate(heads, 1):
            c = ws.cell(3, i, h)
            c.font, c.fill, c.alignment, c.border = bold, head, centre, box
        r = 4
        for row in g["rows"]:
            if row["group"] and row["letter"] == "a)":
                ws.cell(r, 1, int(row["sr"])).font = bold
                ws.cell(r, 2, row["group"] + ":").font = bold
                r += 1
            sr = row["letter"] if row["group"] else (int(row["sr"]) if row["sr"] else "")
            ws.cell(r, 1, sr).font = plain
            ws.cell(r, 2, row["label"]).font = plain
            ws.cell(r, 2).alignment = Alignment(wrap_text=True, vertical="center")
            ws.cell(r, 3, criteria(row)).font = plain
            for j, gh in enumerate(ghs, 4):
                cell = row["cells"][gh["name"]]
                c = ws.cell(r, j)
                if cell["value"] is not None:
                    c.value = cell["points"]
                    if cell["points"]:
                        c.fill = PatternFill("solid", fgColor="EDB4AC" if cell["points"] >= 5 else "F3DC9C")
                c.alignment, c.border, c.font = centre, box, plain
            avg = row["average"]
            c = ws.cell(r, 4 + n, None if avg is None else round(avg, 2))
            c.alignment, c.border, c.font = centre, box, plain
            r += 1
        ws.cell(r, 3, "Total Risk Score").font = bold
        for j, gh in enumerate(ghs, 4):
            t = g["totals"][gh["name"]]
            c = ws.cell(r, j, t["scaled"] if profile["basis"] == S.BASIS_SCALED else t["total"])
            c.font, c.fill, c.alignment, c.border = bold, fill(t["band"]), centre, box
        c = ws.cell(r, 4 + n, round(g["farm_score"], 2))
        c.font, c.fill, c.alignment, c.border = bold, fill(g["farm_band"]), centre, box
        r += 1
        ws.cell(r, 3, "Risk band").font = bold
        for j, gh in enumerate(ghs, 4):
            t = g["totals"][gh["name"]]
            c = ws.cell(r, j, t["band"])
            c.font, c.fill, c.alignment, c.border = plain, fill(t["band"]), centre, box
        c = ws.cell(r, 4 + n, g["farm_band"])
        c.font, c.fill, c.alignment, c.border = plain, fill(g["farm_band"]), centre, box
        r += 2
        ws.cell(r, 2, basis_note(profile, g["max_points"])).font = bold
        ws.cell(r + 1, 2, "Interpretation:").font = bold
        for k, (line, band) in enumerate(zip(interpretation(profile), S.BANDS), 2):
            c = ws.cell(r + k, 2, line)
            c.font, c.fill = plain, fill(band)
        un = sum(t["unassessed"] for t in g["totals"].values())
        if un:
            ws.cell(r + 6, 2, f"{un} greenhouse x parameter cells were not assessed (blank): they score nothing.").font = plain
        ws.column_dimensions["A"].width = 7
        ws.column_dimensions["B"].width = 52
        ws.column_dimensions["C"].width = 16
        for j in range(4, 5 + n):
            ws.column_dimensions[get_column_letter(j)].width = 9
        ws.freeze_panes = "D4"

        ob = wb.create_sheet((g["farm"][:20] + " observed")[:31])
        for i, h in enumerate(["Parameter", "Source"] + [x["label"] for x in ghs], 1):
            c = ob.cell(1, i, h)
            c.font, c.fill, c.alignment = bold, head, centre
        for k, row in enumerate(g["rows"], 2):
            ob.cell(k, 1, row["label"]).font = plain
            ob.cell(k, 2, row["source"]).font = plain
            for j, gh in enumerate(ghs, 3):
                ob.cell(k, j, row["cells"][gh["name"]]["display"]).alignment = centre
        ob.column_dimensions["A"].width = 52
        ob.column_dimensions["B"].width = 22
    if not grids:
        wb.create_sheet("Risk profile")
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


# ── PDF and email ───────────────────────────────────────────────────────────


def pill(text, band, size="10px") -> str:
    fg, bg, _ = BAND_COLOURS[band]
    return (f'<span style="display:inline-block;background:{bg};color:{fg};font-size:{size};font-weight:600;'
            f'padding:2px 8px;border-radius:999px;">{esc(str(text))}</span>')


def _font_face() -> str:
    try:
        from upande_scp.serverscripts.reports.progress_email_v2 import _face_block

        return _face_block()
    except Exception:
        return ""


def _pdf_face() -> str:
    """Poppins from the app's own files: the PDF renderer reads them straight from disk,
    so the PDF needs neither the network nor the font installed on the server."""
    import os

    import frappe

    folder = frappe.get_app_path("upande_scp", "public", "fonts")
    return "".join(
        f"@font-face{{font-family:Poppins;src:url('file://{folder}/poppins-{w}.ttf') format('truetype');font-weight:{w};}}"
        for w in (400, 500, 600, 700) if os.path.exists(f"{folder}/poppins-{w}.ttf")
    )


def _grid_table(g) -> str:
    ghs, profile = g["greenhouses"], g["profile"]
    th = f'style="background:{INK};color:{PAPER};font-weight:600;padding:5px 3px;border:1px solid {INK};text-align:center;font-size:8px;"'
    head = "".join(f"<th {th}>{esc(x['label'])}</th>" for x in ghs)
    body = []
    for row in g["rows"]:
        if row["group"] and row["letter"] == "a)":
            body.append(f'<tr><td style="padding:4px 4px;font-weight:600;border:1px solid {LINE};">{esc(row["sr"])}</td>'
                        f'<td colspan="{3 + len(ghs)}" style="padding:4px;font-weight:600;border:1px solid {LINE};">{esc(row["group"])}</td></tr>')
        sr = row["letter"] if row["group"] else row["sr"]
        cells = []
        for gh in ghs:
            c = row["cells"][gh["name"]]
            if c["value"] is None:
                txt, style = "&ndash;", f"color:{MUTED};"
            elif c["points"]:
                txt = f"{c['points']:g}"
                style = f"background:{BAND_COLOURS[S.HIGH if c['points'] >= 5 else S.MEDIUM][1]};font-weight:600;"
            else:
                txt, style = "0", f"color:{MUTED};"
            cells.append(f'<td style="text-align:center;padding:3px 2px;border:1px solid {LINE};{style}">{txt}</td>')
        avg = "" if row["average"] is None else f"{row['average']:.2f}"
        body.append(
            f'<tr><td style="padding:3px 4px;border:1px solid {LINE};color:{MUTED};">{esc(sr)}</td>'
            f'<td style="padding:3px 4px;border:1px solid {LINE};">{esc(row["label"])}</td>'
            f'<td style="padding:3px 4px;border:1px solid {LINE};color:{MUTED};white-space:nowrap;">{esc(criteria(row))}</td>'
            + "".join(cells)
            + f'<td style="text-align:center;padding:3px 2px;border:1px solid {LINE};color:{MUTED};">{avg}</td></tr>'
        )
    tot, bands = [], []
    for gh in ghs:
        t = g["totals"][gh["name"]]
        shown = t["scaled"] if profile["basis"] == S.BASIS_SCALED else t["total"]
        fg, bg, _ = BAND_COLOURS[t["band"]]
        tot.append(f'<td style="text-align:center;padding:4px 2px;border:1px solid {LINE};background:{bg};color:{fg};font-weight:700;">{shown:g}</td>')
        bands.append(f'<td style="text-align:center;padding:3px 2px;border:1px solid {LINE};background:{bg};color:{fg};font-size:7.5px;">{t["band"]}</td>')
    fg, bg, _ = BAND_COLOURS[g["farm_band"]]
    tot.append(f'<td style="text-align:center;padding:4px 2px;border:1px solid {LINE};background:{bg};color:{fg};font-weight:700;">{g["farm_score"]:.2f}</td>')
    bands.append(f'<td style="text-align:center;padding:3px 2px;border:1px solid {LINE};background:{bg};color:{fg};font-size:7.5px;">{g["farm_band"]}</td>')
    return (
        f'<table style="border-collapse:collapse;width:100%;font-size:8.5px;table-layout:auto;">'
        f'<tr><th {th}>Sr</th><th {th} style="text-align:left">Parameter</th><th {th}>Criteria</th>{head}<th {th}>Farm Score</th></tr>'
        + "".join(body)
        + f'<tr><td></td><td></td><td style="text-align:right;font-weight:700;padding:4px;">Total Risk Score</td>{"".join(tot)}</tr>'
        f'<tr><td></td><td></td><td style="text-align:right;padding:3px 4px;color:{MUTED};">Risk band</td>{"".join(bands)}</tr></table>'
    )


def pdf_html(grids: list[dict]) -> str:
    pages = []
    for k, g in enumerate(grids):
        p = g["profile"]
        legend = " &nbsp; ".join(pill(line, b, "9px") for line, b in zip(interpretation(p), S.BANDS))
        counts = " &nbsp;&middot;&nbsp; ".join(f"{g['counts'][b]} {b.lower()}" for b in S.BANDS)
        un = sum(t["unassessed"] for t in g["totals"].values())
        pages.append(f"""
<div style="{'page-break-before:always;' if k else ''}">
  <div style="background:{INK};color:{PAPER};padding:14px 18px;border-radius:10px;">
    <div style="font-size:17px;font-weight:600;letter-spacing:-0.2px;">{esc(p['title'])}</div>
    <div style="font-size:10px;color:#b8b2a7;padding-top:3px;">{esc(g['farm'])} &nbsp;&middot;&nbsp; {esc(p['crop'])} &nbsp;&middot;&nbsp; {esc(week_text(g))}</div>
  </div>
  <div style="padding:8px 2px;font-size:10px;color:{MUTED};">{counts} &nbsp;&middot;&nbsp; Farm score {g['farm_score']:.2f} ({g['farm_band']})</div>
  {_grid_table(g)}
  <div style="padding-top:8px;font-size:9px;color:{MUTED};line-height:1.6;">
    {esc(basis_note(p, g['max_points']))}. A parameter scores its weight once the observed value reaches its threshold; a blank cell was not assessed.
    {f'{un} cells not assessed. ' if un else ''}Farm Score is the sum of each parameter's average over the greenhouses.
  </div>
  <div style="padding-top:6px;font-size:9px;">Interpretation: {legend}</div>
</div>""")
    return (f'<!DOCTYPE html><html><head><meta charset="utf-8"><style>{_pdf_face()}'
            f'body{{font-family:{FONT};color:{INK};background:{CARD};margin:0;}}</style></head>'
            f'<body>{"".join(pages) or "<p>No data.</p>"}</body></html>')


def pdf_bytes(grids: list[dict]) -> bytes:
    from frappe.utils.pdf import get_pdf

    return get_pdf(pdf_html(grids), {"orientation": "Landscape", "page-size": "A4", "margin-top": "10mm",
                                     "margin-bottom": "10mm", "margin-left": "8mm", "margin-right": "8mm",
                                     "enable-local-file-access": ""})


def email_html(grids: list[dict]) -> str:
    """The email body: per farm the band counts and the greenhouses by risk, workbook and PDF attached."""
    blocks = []
    for g in grids:
        p = g["profile"]
        ranked = sorted(g["greenhouses"], key=lambda x: -g["totals"][x["name"]]["total"])
        rows = []
        for gh in ranked:
            t = g["totals"][gh["name"]]
            drivers = [r for r in g["rows"] if r["cells"][gh["name"]]["points"]]
            drivers.sort(key=lambda r: -r["cells"][gh["name"]]["points"])
            why = ", ".join(esc(d["label"].split(",")[0][:38]) for d in drivers[:3]) or "nothing triggered"
            shown = t["scaled"] if p["basis"] == S.BASIS_SCALED else t["total"]
            rows.append(
                f'<tr><td style="padding:7px 0;border-top:1px solid {LINE};font-size:12px;font-weight:600;color:{INK};">{esc(gh["label"])}</td>'
                f'<td style="padding:7px 8px;border-top:1px solid {LINE};">{pill(t["band"], t["band"])}</td>'
                f'<td style="padding:7px 8px;border-top:1px solid {LINE};font-size:12px;color:{INK};">{shown:g}</td>'
                f'<td style="padding:7px 0;border-top:1px solid {LINE};font-size:11px;color:{MUTED};">{why}</td></tr>'
            )
        counts = "".join(
            f'<td style="padding-right:18px;"><div style="font-size:20px;font-weight:600;color:{INK};">{g["counts"][b]}</div>'
            f'<div style="font-size:10.5px;color:{MUTED};">{b.lower()} risk</div></td>' for b in S.BANDS)
        blocks.append(f"""
  <tr><td style="padding:18px 26px 0;">
    <div style="font-size:14px;font-weight:600;color:{INK};">{esc(g['farm'])} &nbsp;{pill(g['farm_band'] + ' farm', g['farm_band'])}</div>
    <div style="font-size:11.5px;color:{MUTED};padding:2px 0 10px;">{esc(week_text(g))}</div>
    <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>{counts}</tr></table>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:10px;">{''.join(rows)}</table>
  </td></tr>""")
    first = grids[0]["profile"] if grids else {"title": "Risk profile", "crop": ""}
    return f"""<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><style>{_font_face()}</style></head>
<body style="margin:0;padding:0;background:#e8e6e0;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="640" cellpadding="0" cellspacing="0" border="0" style="width:640px;max-width:100%;background:{PAPER};border-radius:16px;overflow:hidden;font-family:{FONT};">
  <tr><td style="background:{INK};padding:22px 26px;"><div style="color:#ffffff;font-size:19px;font-weight:600;letter-spacing:-0.3px;">{esc(first['title'])}</div>
  <div style="color:#b8b2a7;font-size:11.5px;padding-top:3px;">{esc(first['crop'])}</div></td></tr>
  {''.join(blocks)}
  <tr><td style="padding:20px 26px 26px;"><div style="border-top:1px solid {LINE};padding-top:12px;color:{MUTED};font-size:11px;line-height:1.6;">
    The full grid is attached as a workbook and a PDF. Each parameter scores its weight once it reaches its threshold; the total is the sum of the points.
  </div></td></tr>
</table></td></tr></table></body></html>"""
