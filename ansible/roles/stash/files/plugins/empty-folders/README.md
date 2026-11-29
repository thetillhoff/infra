# Empty Folders

A Stash plugin with one task, "Remove empty folders" (`remove_empty_folders.py`, run by `python3` in the Stash container). Other plugins start it after a delete. It does nothing when started by hand.

The task takes a list of folders. For each folder it:

1. Removes the folders below it that hold no entries at all.
2. Removes the folder itself when it is then empty.
3. Goes up and removes each parent folder that is empty, and stops at the first one that is not.

"Empty" means no entry at all. A hidden file or a sidecar file keeps its folder.

A library folder of Stash (Settings, Library) and everything outside the library folders are never removed. The task asks Stash for the library folders and does nothing when it gets none.

Callers: the cleanup and the merge of `duplicate-merger`, and the staged delete of `new-video-review`. They send the folders of the files that they deleted. A delete in the native Stash UI does not start the task, because Stash has no hook for a deleted file.

## Tests

Run the unit tests in Docker: `docker run --rm -v "$PWD:/work:z" -w /work python:3-slim python3 -I -m unittest`
