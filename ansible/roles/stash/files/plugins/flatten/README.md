# Flatten Folders

The page `/flatten` (Settings, Tools, "Scene Tools", button "Flatten folders") tidies the folders of the library. It lists everything before it runs. The run is the Stash task "Apply flatten".

## Moves

A video moves one level up, and its folder is removed, when all of these apply:

- The video is the only entry of the folder. A picture, a hidden file or a subfolder keeps the folder.
- The folder name repeats the file name: both are equal without separators and case, or the shorter one has at least 10 characters and is part of the longer one.
- The folder name has no `[`, because the words in brackets exist only there.
- The folder above has no entry with that name.

The move goes through `moveFiles` of Stash. Stash moves the file and updates its own record of the path, so the scene keeps its tags, performers and sprites. The page says so. Stash must know the file. A folder that holds only one video after a run shows up again.

## Empty folders

A folder with no file anywhere inside is removed. A library folder and a folder directly in it stay, because such a folder is often an inbox.

## Limits

The task scans again before it acts and skips what changed. It removes folders only with `rmdir`, which fails when anything is inside. It uses code of the plugins `empty-folders` and `file-sprites`.

Tests: `docker run --rm -v "$PWD/..:/work:z" -w /work/flatten python:3-slim python3 -m unittest`.
