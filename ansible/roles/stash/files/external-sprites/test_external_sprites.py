import os
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "plugins", "file-sprites"))
import external_sprites as ext

CPU = ["ffmpeg", "-y", "-skip_frame", "nokey", "-i", "/v/a.mp4", "-vf", "select='x',scale=160:-2,showinfo", "/t/k%05d.bmp"]


class GpuTest(unittest.TestCase):
    def test_the_keyframe_pass_moves_to_the_gpu(self):
        args = ext.gpu_args(CPU)
        self.assertLess(args.index("-hwaccel"), args.index("-i"))
        self.assertIn("select='x',scale_vaapi=w=160:h=-2:format=nv12,hwdownload,format=nv12,showinfo", args)
        portrait = [a.replace("scale=160:-2", "scale=-2:160") for a in CPU]
        self.assertIn("scale_vaapi=w=-2:h=160", " ".join(ext.gpu_args(portrait)))

    def test_other_calls_stay_on_the_cpu(self):
        self.assertIsNone(ext.gpu_args(["ffmpeg", "-ss", "1", "-i", "/v/a.mp4", "-vf", "scale=160:-2", "o.bmp"]))
        self.assertIsNone(ext.gpu_args(["ffprobe", "/v/a.mp4"]))

    def test_a_failed_gpu_pass_runs_again_on_the_cpu_without_old_frames(self):
        with tempfile.TemporaryDirectory() as tmp:
            args = CPU[:-1] + [os.path.join(tmp, "k%05d.bmp")]
            seen = []

            def run(a, **kwargs):
                seen.append(sorted(os.listdir(tmp)))
                if "-hwaccel" in a:
                    open(os.path.join(tmp, "k00007.bmp"), "w").close()
                    raise RuntimeError("no hardware decoder")
                return "ok"

            self.assertEqual(ext.with_gpu(run)(args, log_output=True), "ok")
            self.assertEqual(seen, [[], []])


class TodoTest(unittest.TestCase):
    def test_only_files_without_both_remote_names_and_with_the_local_path(self):
        files = [{"path": "/data/a.mp4", "oshash": "h1"}, {"path": "/data/data/b.mp4", "oshash": "h2"}]
        remote = {"h1_sprite.jpg", "h1_thumbs.vtt", "h2_sprite.jpg"}
        self.assertEqual(ext.todo(files, remote, "/videos"), [{"path": "/videos/data/b.mp4", "oshash": "h2"}])


if __name__ == "__main__":
    unittest.main()
