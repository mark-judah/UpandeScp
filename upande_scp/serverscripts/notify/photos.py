"""Photos inside an email body, small enough to send.

A message carries ``<img embed="/private/files/x.jpg">``; Frappe turns each one into an
inline picture when it builds the mail, and prefers ``inline_images`` handed to
``frappe.sendmail`` over reading the file. ``inline_images_for`` hands it a resized copy of
each picture, made in memory: a phone photo is several megabytes, a mail picture needs a
fraction of that, and nothing is written to disk (Frappe's own thumbnail writer would put
a private photo's copy in the public folder).
"""
from __future__ import annotations

import io
import re

import frappe

EMBED = re.compile(r"""embed=["']([^"']+)["']""")
#: Longest side, in pixels, of a picture in an email (twice its shown size, for sharp screens).
WIDTH = 960
QUALITY = 78


def embedded_paths(message: str) -> list[str]:
    """The ``embed=`` paths in a message, each once, in order."""
    return list(dict.fromkeys(frappe.utils.html_utils.unescape_html(p) for p in EMBED.findall(message or "")))


def shrink(content: bytes, width: int = WIDTH) -> bytes | None:
    """A JPEG copy no larger than ``width`` on its longest side; None if it is no picture."""
    from PIL import Image, ImageOps

    try:
        img = Image.open(io.BytesIO(content))
        img = ImageOps.exif_transpose(img)
        img.thumbnail((width, width))
        if img.mode not in ("RGB", "L"):
            img = img.convert("RGB")
        out = io.BytesIO()
        img.save(out, "JPEG", quality=QUALITY, optimize=True)
        return out.getvalue()
    except Exception:
        return None


def _content(path: str) -> bytes | None:
    name = frappe.db.get_value("File", {"file_url": path})
    if not name:
        return None
    try:
        return frappe.get_doc("File", name).get_content()
    except Exception:
        return None


def inline_images_for(message: str, width: int = WIDTH) -> list[dict]:
    """``inline_images`` for ``frappe.sendmail``: a small copy of every embedded photo, keyed
    by the path the message embeds (a picture that can't be read is left to Frappe, which
    drops the tag)."""
    out = []
    for path in embedded_paths(message):
        raw = _content(path)
        small = shrink(raw, width) if raw else None
        if small:
            out.append({"filename": path, "filecontent": small})
    return out
