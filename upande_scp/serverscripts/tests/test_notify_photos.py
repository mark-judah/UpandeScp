import io
import unittest
from unittest import mock

from PIL import Image

from upande_scp.serverscripts.notify import photos as P


def jpeg(w, h):
    out = io.BytesIO()
    Image.new("RGB", (w, h), (120, 160, 90)).save(out, "JPEG", quality=95)
    return out.getvalue()


class TestPhotos(unittest.TestCase):
    def test_paths_are_found_once_in_order(self):
        msg = '<img embed="/private/files/a.jpg"><img embed=\'/files/b.jpg\'><img embed="/private/files/a.jpg">'
        self.assertEqual(P.embedded_paths(msg), ["/private/files/a.jpg", "/files/b.jpg"])

    def test_a_phone_photo_shrinks_to_the_mail_width(self):
        small = P.shrink(jpeg(4000, 3000), width=960)
        self.assertEqual(Image.open(io.BytesIO(small)).size, (960, 720))

    def test_not_a_picture_gives_nothing(self):
        self.assertIsNone(P.shrink(b"not an image"))

    def test_inline_images_are_keyed_by_the_embedded_path_and_skip_unreadable(self):
        contents = {"/private/files/a.jpg": jpeg(2000, 1000), "/files/gone.jpg": None}
        with mock.patch.object(P, "_content", side_effect=lambda p: contents.get(p)):
            out = P.inline_images_for('<img embed="/private/files/a.jpg"><img embed="/files/gone.jpg">', width=360)
        self.assertEqual([i["filename"] for i in out], ["/private/files/a.jpg"])
        self.assertEqual(Image.open(io.BytesIO(out[0]["filecontent"])).size, (360, 180))
