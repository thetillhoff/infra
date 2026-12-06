import os
import tempfile
import unittest

from flatten import apply, repeats, scan


def make(root, *paths):
    for path in paths:
        full = os.path.join(root, path)
        if path.endswith("/"):
            os.makedirs(full, exist_ok=True)
        else:
            os.makedirs(os.path.dirname(full), exist_ok=True)
            open(full, "w").close()


class RepeatsTest(unittest.TestCase):
    def test_the_folder_name_repeats_the_file_name(self):
        self.assertTrue(repeats("ldmuicd965 Annette Schwartz", "ldmuicd965_Annette Schwartz.mp4"))
        self.assertTrue(repeats("Lola Mai, Vanessa Vega", "Studio Lola Mai Vanessa Vega Extreme.mp4"))
        self.assertTrue(repeats("abc", "ABC.mp4"))

    def test_a_category_or_tag_folder_does_not(self):
        self.assertFalse(repeats("anal", "anal submission and pov.mp4"))  # too short to mean the same
        self.assertFalse(repeats("Videos", "0hu0lgnvi7ncvny1a1wia_source.mp4"))
        self.assertFalse(repeats("allie james [rough,anal]", "allie james rough anal.mp4"))


class TreeTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.root = self.dir.name
        make(self.root, "a/Some Long Name/Some Long Name.mp4", "a/with extra files/with extra files.mp4", "a/with extra files/cover.jpg",
             "a/Taken Name Here/Taken Name Here.mp4", "a/Taken Name Here.mp4", "a/Not A Video Here/Not A Video Here.txt",
             "new/", "a/empty/inner/", "a/keeps/file.jpg", "a/keeps/empty/")

    def tearDown(self):
        self.dir.cleanup()

    def path(self, *parts):
        return os.path.join(self.root, *parts)

    def test_scan_lists_only_safe_moves_and_top_empty_folders(self):
        found = scan([self.root])
        self.assertEqual(found["moves"], [self.path("a", "Some Long Name", "Some Long Name.mp4")])
        self.assertEqual(found["taken"], [self.path("a", "Taken Name Here", "Taken Name Here.mp4")])
        # "new" sits directly in the library: it is an inbox and stays.
        self.assertEqual(found["empty"], [self.path("a", "empty"), self.path("a", "keeps", "empty")])

    def test_apply_moves_through_stash_and_checks_each_item_again(self):
        moved = []

        def move(file, folder):
            moved.append((file, folder))
            os.rename(file, os.path.join(folder, os.path.basename(file)))

        asked = [self.path("a", "Some Long Name", "Some Long Name.mp4"), self.path("a", "with extra files", "with extra files.mp4")]
        done, failed = apply([self.root], asked, [self.path("a", "empty"), self.path("a", "keeps"), self.path("new")], move)
        self.assertEqual(moved, [(asked[0], self.path("a"))])
        self.assertFalse(os.path.exists(self.path("a", "Some Long Name")))
        self.assertFalse(os.path.exists(self.path("a", "empty")))
        self.assertTrue(os.path.exists(self.path("a", "keeps", "file.jpg")))
        self.assertTrue(os.path.exists(self.path("new")))
        self.assertEqual((done, len(failed)), (2, 3))

    def test_a_failed_move_keeps_the_folder_and_the_run_goes_on(self):
        def move(file, folder):
            raise RuntimeError("Stash does not know this file")

        asked = self.path("a", "Some Long Name", "Some Long Name.mp4")
        done, failed = apply([self.root], [asked], [self.path("a", "empty")], move)
        self.assertEqual((done, len(failed)), (1, 1))
        self.assertTrue(os.path.exists(asked))


if __name__ == "__main__":
    unittest.main()
