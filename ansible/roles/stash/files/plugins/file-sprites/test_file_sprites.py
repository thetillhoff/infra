import os
import tempfile
import unittest

from file_sprites import generate_all, keep, purge, restore, select_files, sprite_count, vtt

DEFAULT = {"useCustomSpriteInterval": False, "spriteInterval": 30, "minimumSprites": 10, "maximumSprites": 500}


def file(id, path, oshash):
    return {"id": id, "path": path, "fingerprints": [{"type": "oshash", "value": oshash}] if oshash else []}


def scene(id, *files):
    return {"id": id, "files": list(files)}


def read(path):
    with open(path, "rb") as f:
        return f.read()


def fake_sprite(out_dir):
    paths = (os.path.join(out_dir, "s.jpg"), os.path.join(out_dir, "t.vtt"))
    for path in paths:
        with open(path, "w") as f:
            f.write("x")
    return paths


class CountTest(unittest.TestCase):
    def test_default_count_is_81(self):
        self.assertEqual(sprite_count(810.0, DEFAULT), 81)

    def test_custom_interval_is_clamped_and_made_square(self):
        custom = dict(DEFAULT, useCustomSpriteInterval=True)
        self.assertEqual(sprite_count(600.0, custom), 25)  # 20 sprites
        self.assertEqual(sprite_count(60.0, custom), 16)  # minimum 10

    def test_vtt_text(self):
        text = vtt("abc_sprite.jpg", 160, 90, 2.0, 4)
        self.assertTrue(text.startswith("WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nabc_sprite.jpg#xywh=0,0,160,90\n\n"))
        self.assertIn("00:00:06.000 --> 00:00:08.000\nabc_sprite.jpg#xywh=160,90,160,90\n", text)


class SelectTest(unittest.TestCase):
    def test_one_file_for_each_oshash(self):
        scenes = [scene("1", file("10", "/data/a.mp4", "h1"), file("11", "/data/b/b.mp4", "h1"), file("12", "/data/bc.mp4", "h2"))]
        self.assertEqual([f["id"] for f in select_files(scenes)], ["10", "12"])
        self.assertEqual([f["id"] for f in select_files(scenes, file_ids=["12"])], ["12"])
        # A path selects the whole scene, as the Generate task of Stash does.
        self.assertEqual([f["id"] for f in select_files(scenes, paths=["/data/b"])], ["10", "12"])
        other = [scene("2", file("20", "/data/x/c.mp4", "h3"), file("21", "/data/b/d.mp4", "h4"))]
        self.assertEqual([f["id"] for f in select_files(scenes + other, paths=["/data/x"])], ["20", "21"])
        self.assertEqual(select_files(scenes, paths=["/data/bc"]), [])

    def test_a_file_without_oshash_is_skipped(self):
        self.assertEqual(select_files([scene("1", file("10", "/data/a.mp4", None))]), [])


class FileTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.tmp = self.dir.name
        os.makedirs(os.path.join(self.tmp, "vtt"))

    def tearDown(self):
        self.dir.cleanup()

    def sprite(self, oshash, data):
        path = os.path.join(self.tmp, "vtt", f"{oshash}_sprite.jpg")
        with open(path, "wb") as f:
            f.write(data)
        return path

    def test_kept_sprite_survives_a_delete_and_comes_back(self):
        path = self.sprite("h1", b"x")
        token = keep(self.tmp, ["h1"], now=1000.0)
        os.remove(path)
        restore(self.tmp, token)
        self.assertEqual(read(path), b"x")
        self.assertFalse(os.path.exists(os.path.join(self.tmp, "file-sprites-keep", token)))

    def test_restore_does_not_touch_an_existing_sprite(self):
        path = self.sprite("h1", b"x")
        restore(self.tmp, keep(self.tmp, ["h1"], now=1000.0))
        self.assertEqual(read(path), b"x")

    def test_restore_rejects_a_token_with_a_path(self):
        for token in ("..", "../vtt", "", "."):
            with self.assertRaises(ValueError):
                restore(self.tmp, token)

    def test_purge_leaves_young_folders_and_a_dry_run_removes_nothing(self):
        self.sprite("h1", b"x")
        old = keep(self.tmp, ["h1"], now=1000.0)
        young = keep(self.tmp, ["h1"], now=1900.0)
        folder = os.path.join(self.tmp, "file-sprites-keep")
        purge(self.tmp, now=2000.0, dry_run=True)
        self.assertEqual(sorted(os.listdir(folder)), sorted([old, young]))
        purge(self.tmp, now=2000.0, dry_run=False)
        self.assertEqual(os.listdir(folder), [young])

    def test_a_failed_file_is_counted_and_the_run_continues(self):
        def make(f, settings, out_dir):
            if f["id"] == "10":
                fake_sprite(out_dir)
                raise RuntimeError("broken")
            return fake_sprite(out_dir)

        files = [file("10", "/a", "h1"), file("12", "/b", "h2")]
        self.assertEqual(generate_all(files, {"parallelTasks": 2}, self.tmp, False, make), (1, 1))
        self.assertEqual(sorted(os.listdir(os.path.join(self.tmp, "vtt"))), ["h2_sprite.jpg", "h2_thumbs.vtt"])
        self.assertEqual(sorted(os.listdir(self.tmp)), ["vtt"])  # no temporary folder stays

    def test_an_existing_sprite_is_skipped_without_overwrite(self):
        self.sprite("h1", b"old")
        with open(os.path.join(self.tmp, "vtt", "h1_thumbs.vtt"), "w") as f:
            f.write("x")
        made = []

        def make(f, settings, out_dir):
            made.append(f["id"])
            return fake_sprite(out_dir)

        self.assertEqual(generate_all([file("10", "/a", "h1")], {"parallelTasks": 1}, self.tmp, False, make), (0, 0))
        self.assertEqual(generate_all([file("10", "/a", "h1")], {"parallelTasks": 1}, self.tmp, True, make), (1, 0))
        self.assertEqual(made, ["10"])


if __name__ == "__main__":
    unittest.main()
