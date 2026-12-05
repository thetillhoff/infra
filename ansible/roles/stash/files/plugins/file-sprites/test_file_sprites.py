import os
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from unittest import mock

from file_sprites import SkipFile, TimedOut, broken as broken_video, check_readable, generate_all, keep, keyframe_screenshots, nearest_keyframes, probe, purge, recording, remove_leftovers, remove_sprites, restore, run, screenshot, select_files, sprite_count, tag_broken, vtt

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

    def test_a_missing_file_is_counted_and_the_run_continues(self):
        def make(f, settings, out_dir):
            if f["id"] == "10":
                fake_sprite(out_dir)
                raise SkipFile("gone")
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

    def test_any_other_error_stops_the_run(self):
        made = []

        def make(f, settings, out_dir):
            made.append(f["id"])
            raise OSError(28, "No space left on device")

        files = [file("10", "/a", "h1"), file("12", "/b", "h2")]
        with self.assertRaisesRegex(RuntimeError, "stopped at /a: .*No space left"):
            generate_all(files, {"parallelTasks": 1}, self.tmp, False, make)
        self.assertEqual(made, ["10"])
        self.assertEqual(os.listdir(os.path.join(self.tmp, "vtt")), [])

    def test_only_a_missing_or_unreadable_file_is_skipped(self):
        with self.assertRaises(SkipFile):
            check_readable(os.path.join(self.tmp, "nothing.mp4"))
        with mock.patch("builtins.open", side_effect=PermissionError(13, "Permission denied")):
            with self.assertRaises(SkipFile):
                check_readable("/x")
        with mock.patch("builtins.open", side_effect=OSError(5, "Input/output error")):
            with self.assertRaises(OSError) as caught:
                check_readable("/x")
            self.assertNotIsInstance(caught.exception, SkipFile)

    def test_leftover_frame_folders_are_removed(self):
        os.makedirs(os.path.join(self.tmp, "file-sprites-tmp-abc"))
        remove_leftovers(self.tmp)
        self.assertEqual(os.listdir(self.tmp), ["vtt"])


def running(marker):
    found = []
    for pid in filter(str.isdigit, os.listdir("/proc")):
        try:
            with open(f"/proc/{pid}/stat") as f:
                state = f.read().rsplit(") ", 1)[1][0]
            with open(f"/proc/{pid}/cmdline", "rb") as f:
                if f.read().split(b"\0")[:2] == [b"sleep", marker.encode()] and state != "Z":
                    found.append(int(pid))
        except OSError:
            pass
    return found


def wait_for(condition):
    for _ in range(100):
        if condition():
            return True
        time.sleep(0.05)
    return False


class KeyframeTest(unittest.TestCase):
    def test_each_tile_gets_the_nearest_keyframe(self):
        # 4 tiles of 10 s: wanted at 0, 10, 20, 30
        self.assertEqual(nearest_keyframes([0.0, 4.0, 9.0, 21.0, 33.0], 40.0, 4), [0, 2, 3, 4])

    def test_no_pick_when_a_keyframe_is_more_than_half_a_tile_away(self):
        self.assertIsNone(nearest_keyframes([0.0, 10.0, 30.0], 40.0, 4))
        self.assertIsNone(nearest_keyframes([], 40.0, 4))

    def test_a_codec_that_was_not_tested_takes_the_exact_way(self):
        with mock.patch("file_sprites.run") as run_:
            self.assertFalse(keyframe_screenshots("/a.wmv", "wmv3", "scale=160:-2", "/tmp", 40.0, 4))
        run_.assert_not_called()

    def test_a_failed_keyframe_pass_takes_the_exact_way_and_leaves_no_frame(self):
        with tempfile.TemporaryDirectory() as tmp:
            def half(args, **kwargs):
                with open(os.path.join(tmp, "k00000.bmp"), "w") as f:
                    f.write("half")
                raise TimedOut("time limit")

            with mock.patch("file_sprites.run", side_effect=half):
                self.assertFalse(keyframe_screenshots("/a.mp4", "h264", "scale=160:-2", tmp, 40.0, 4))
            self.assertEqual(os.listdir(tmp), [])

    def test_the_picked_keyframes_become_the_numbered_frames(self):
        with tempfile.TemporaryDirectory() as tmp:
            def two(args, **kwargs):
                for name in ("k00000.bmp", "k00001.bmp"):
                    with open(os.path.join(tmp, name), "w") as f:
                        f.write(name)
                return "[showinfo] n:0 pts_time:0 pos:1\n[showinfo] n:1 pts_time:10.5 pos:2\n"

            with mock.patch("file_sprites.run", side_effect=two):
                self.assertTrue(keyframe_screenshots("/a.mp4", "h264", "scale=160:-2", tmp, 20.0, 2))
            self.assertEqual(sorted(os.listdir(tmp)), ["00000.bmp", "00001.bmp"])
            self.assertEqual(read(os.path.join(tmp, "00001.bmp")), b"k00001.bmp")


    def test_the_keyframe_pass_writes_a_bounded_number_of_frames(self):
        with tempfile.TemporaryDirectory() as tmp, mock.patch("file_sprites.run", return_value="") as run_:
            keyframe_screenshots("/a.mp4", "h264", "scale=160:-2", tmp, 810.0, 81)
        args = run_.call_args.args[0]
        self.assertEqual(args[args.index("-frames:v") + 1], "328")
        self.assertIn("gte(t-prev_selected_t,2.5)", args[args.index("-vf") + 1])  # a quarter of a tile


class TagTest(unittest.TestCase):
    FILES = [{"oshash": "h1", "scenes": ["1"]}, {"oshash": "h2", "scenes": ["2", "3"]}]

    def gql(self, tags):
        self.calls = []

        def gql(query, variables=None):
            self.calls.append((query.split("(")[0].split()[0], variables))
            return {"findTags": {"tags": tags}, "tagCreate": {"id": "9"}, "bulkSceneUpdate": []}

        return gql

    def test_the_scenes_of_broken_files_get_the_tag(self):
        tag_broken(self.gql([{"id": "7"}]), self.FILES, {"h2"})
        self.assertEqual([c[0] for c in self.calls], ["query", "mutation"])
        self.assertEqual(self.calls[1][1], {"ids": ["2", "3"], "tag": "7"})

    def test_a_missing_tag_is_made_first(self):
        tag_broken(self.gql([]), self.FILES, {"h1"})
        self.assertEqual(self.calls[2][1], {"ids": ["1"], "tag": "9"})

    def test_no_broken_file_means_no_call(self):
        tag_broken(self.gql([]), self.FILES, set())
        self.assertEqual(self.calls, [])

    def test_only_a_broken_video_is_recorded_not_a_missing_file(self):
        broken = set()
        for oshash, error in (("h1", broken_video("ffmpeg wrote no frame")), ("h2", SkipFile("No such file or directory"))):
            with mock.patch("file_sprites.make_sprite", side_effect=error):
                with self.assertRaises(SkipFile):
                    recording(broken)({"oshash": oshash}, {}, "/tmp")
        self.assertEqual(broken, {"h1"})


    def test_a_file_knows_every_scene_that_holds_it(self):
        scenes = [scene("1", file("10", "/a", "h1")), scene("2", file("20", "/b", "h1"))]
        self.assertEqual(select_files(scenes)[0]["scenes"], ["1", "2"])


class RemoveTest(unittest.TestCase):
    def test_only_the_sprites_that_no_file_uses_any_more_are_removed(self):
        with tempfile.TemporaryDirectory() as tmp:
            os.makedirs(os.path.join(tmp, "vtt"))
            for name in ("h1_sprite.jpg", "h1_thumbs.vtt", "h2_sprite.jpg", "h2_thumbs.vtt", "h3_sprite.jpg"):
                open(os.path.join(tmp, "vtt", name), "w").close()
            gql = lambda query, variables=None: {"findScenes": {"count": 1 if variables["hash"] == "h2" else 0}}
            self.assertEqual(remove_sprites(gql, tmp, ["h1", "h2", "h4"]), 2)
            self.assertEqual(sorted(os.listdir(os.path.join(tmp, "vtt"))), ["h2_sprite.jpg", "h2_thumbs.vtt", "h3_sprite.jpg"])

    def test_a_hash_with_a_path_is_rejected(self):
        with self.assertRaises(ValueError):
            remove_sprites(lambda *a: {"findScenes": {"count": 0}}, "/tmp", ["../x"])


class ProcessTest(unittest.TestCase):
    def test_a_log_that_is_not_utf8_does_not_stop_the_run(self):
        out = run(["sh", "-c", r"printf 'title: \302 caf\351\n' >&2"], log_output=True)
        self.assertIn("title:", out)

    def test_a_command_over_the_time_limit_fails(self):
        with self.assertRaisesRegex(Exception, "time limit"):
            run(["sleep", "5"], timeout=0.2)

    # The error lines below are copied from the ffmpeg and ffprobe of the Stash image.
    def fail(self, text):
        return run(["sh", "-c", 'printf "%s\\n" "$0" >&2; exit 1', text])

    def test_a_broken_video_is_a_problem_of_that_file_only(self):
        with self.assertRaisesRegex(SkipFile, "broken video"):
            self.fail("[mov,mp4,m4a,3gp,3g2,mj2 @ 0x7fee9a98d380] moov atom not found\nrandom.mp4: Invalid data found when processing input")

    def test_a_full_disk_is_not_a_broken_video(self):
        with self.assertRaises(RuntimeError) as caught:
            self.fail("[out#0/image2 @ 0x7f454b2507c0] Task finished with error code: -28 (No space left on device)")
        self.assertNotIsInstance(caught.exception, SkipFile)

    def test_a_file_without_a_video_stream_or_without_a_frame_is_broken(self):
        with mock.patch("file_sprites.run", return_value='{"streams": [{"codec_type": "audio"}]}'):
            with self.assertRaisesRegex(SkipFile, "no video stream"):
                probe("/data/audio.mp4")
        with tempfile.TemporaryDirectory() as tmp, mock.patch("file_sprites.run"):  # ffmpeg exits 0 and writes nothing
            with self.assertRaisesRegex(SkipFile, "no frame"):
                screenshot("/data/cut.mp4", os.path.join(tmp, "o.bmp"), "scale=160:-2", seconds=12)

    def test_a_failed_fast_seek_does_not_keep_a_half_frame(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = os.path.join(tmp, "o.bmp")

            def half(args, timeout=0):
                with open(out, "w") as f:
                    f.write("half")
                raise RuntimeError("No space left on device")

            with mock.patch("file_sprites.run", side_effect=half):
                with self.assertRaisesRegex(RuntimeError, "No space left"):
                    screenshot("/data/a.mp4", out, "scale=160:-2", seconds=1)

    def test_a_killed_task_takes_its_commands_with_it(self):
        here = os.path.dirname(os.path.abspath(__file__))
        code = f"import sys, threading; sys.path.insert(0, {here!r}); from file_sprites import run; t = threading.Thread(target=run, args=(['sleep', '31.7'],)); t.start(); t.join()"
        task = subprocess.Popen([sys.executable, "-c", code])
        try:
            self.assertTrue(wait_for(lambda: running("31.7")))
            task.send_signal(signal.SIGKILL)
            task.wait()
            self.assertTrue(wait_for(lambda: not running("31.7")))
        finally:
            task.kill()
            for pid in running("31.7"):
                os.kill(pid, signal.SIGKILL)


if __name__ == "__main__":
    unittest.main()
