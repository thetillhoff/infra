# File Sprites

Stash makes a sprite for the primary file of a scene only. This plugin makes one for every video file. The sprite and the VTT have the folder, the name and the format of Stash (`<generated>/vtt/<oshash>_sprite.jpg`, `_thumbs.vtt`), so the player uses them and "Clean Generated" of Stash removes them when no file has the oshash any more.

## Task "Generate file sprites"

It makes the missing sprites. Arguments: `sceneIds`, `paths` (without both: all scenes), `fileIds`, `overwrite`. It follows the sprite settings and the number of parallel tasks of Stash. A file that fails goes to the log, and the task continues. It needs the file naming algorithm `OSHASH`.

## Operations (`runPluginOperation`)

A merge of Stash deletes the sprites of the source scenes, although their files stay.

| `mode` | Effect |
| --- | --- |
| `keep` (`sceneIds`) | Hard links the sprites of the primary files into `<generated>/file-sprites-keep/<token>/`, returns `token` |
| `restore` (`token`) | Links back each sprite that is gone, removes the subfolder |
| `purge` (`dryRun`) | Removes subfolders that are older than 10 minutes (a stopped merge) |

## Limits

- The format is a copy of `internal/manager/generator_sprite.go` of Stash 0.32. Compare the output again after an upgrade of Stash: run both generators for one scene and compare the VTT files.
- Tests: `docker run --rm -v "$PWD:/work:z" -w /work python:3-slim python3 -I -m unittest`.
