import os
import tempfile
import unittest

from remove_empty_folders import clean


class CleanTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = os.path.join(self.tmp.name, "lib")
        os.makedirs(self.root)

    def tearDown(self):
        self.tmp.cleanup()

    def mk(self, *parts, file=False):
        path = os.path.join(self.root, *parts)
        if file:
            os.makedirs(os.path.dirname(path), exist_ok=True)
            open(path, "w").close()
        else:
            os.makedirs(path, exist_ok=True)
        return path

    def test_empty_tree_and_empty_parents_go_but_not_the_library_folder(self):
        folder = self.mk("a", "b")
        self.mk("a", "b", "c", "d")
        clean(folder, [self.root])
        self.assertFalse(os.path.exists(os.path.join(self.root, "a")))
        self.assertTrue(os.path.isdir(self.root))

    def test_a_folder_with_any_entry_stays_and_so_do_its_parents(self):
        folder = self.mk("a", "b")
        self.mk("a", "b", ".hidden", file=True)
        self.mk("a", "empty")
        clean(folder, [self.root])
        self.assertTrue(os.path.exists(os.path.join(folder, ".hidden")))

    def test_an_empty_subfolder_goes_when_the_folder_keeps_a_file(self):
        folder = self.mk("a")
        self.mk("a", "x.mp4", file=True)
        self.mk("a", "sub")
        clean(folder, [self.root])
        self.assertTrue(os.path.exists(os.path.join(folder, "x.mp4")))
        self.assertFalse(os.path.exists(os.path.join(folder, "sub")))

    def test_the_climb_stops_at_a_parent_with_another_entry(self):
        folder = self.mk("a", "b")
        self.mk("a", "other.mp4", file=True)
        clean(folder, [self.root])
        self.assertFalse(os.path.exists(folder))
        self.assertTrue(os.path.isdir(os.path.join(self.root, "a")))

    def test_a_missing_folder_still_climbs(self):
        self.mk("a")
        clean(os.path.join(self.root, "a", "gone"), [self.root])
        self.assertFalse(os.path.exists(os.path.join(self.root, "a")))

    def test_the_library_folder_and_paths_outside_it_are_never_removed(self):
        outside = os.path.join(self.tmp.name, "outside")
        os.makedirs(outside)
        self.assertEqual(clean(self.root, [self.root]), [])
        self.assertEqual(clean(outside, [self.root]), [])
        self.assertTrue(os.path.isdir(self.root) and os.path.isdir(outside))

    def test_a_sibling_with_the_same_prefix_is_not_inside(self):
        sibling = self.root + "-x"
        os.makedirs(sibling)
        self.assertEqual(clean(sibling, [self.root]), [])


if __name__ == "__main__":
    unittest.main()
