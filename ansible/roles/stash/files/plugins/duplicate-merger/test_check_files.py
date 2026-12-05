import os
import tempfile
import unittest
from unittest import mock

from check_files import missing_ids


class MissingTest(unittest.TestCase):
    def test_only_a_file_that_is_not_there_counts(self):
        with tempfile.TemporaryDirectory() as tmp:
            here = os.path.join(tmp, "a.mp4")
            open(here, "w").close()
            files = [{"id": "1", "path": here}, {"id": "2", "path": os.path.join(tmp, "gone.mp4")},
                     {"id": "3", "path": os.path.join(here, "below-a-file.mp4")}]
            self.assertEqual(missing_ids(files), ["2", "3"])

    def test_an_error_is_not_proof_that_a_file_is_gone(self):
        with mock.patch("os.stat", side_effect=OSError(5, "Input/output error")):
            self.assertEqual(missing_ids([{"id": "1", "path": "/x"}]), [])


if __name__ == "__main__":
    unittest.main()
