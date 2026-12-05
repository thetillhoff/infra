# File Sprites

Stash makes a sprite for the primary file of a scene only. This plugin makes one for every video file. The sprite and the VTT have the folder, the name and the format of Stash (`<generated>/vtt/<oshash>_sprite.jpg`, `_thumbs.vtt`), so the player uses them and "Clean Generated" of Stash removes them when no file has the oshash any more.

## Task "Generate file sprites"

It makes the missing sprites. Arguments: `sceneIds`, `paths` (without both: all scenes), `fileIds`, `overwrite`. It follows the sprite settings and the number of parallel tasks of Stash. It needs the file naming algorithm `OSHASH`.

## Speed and timing

One `ffmpeg` call reads the whole file and decodes its keyframes only. Each tile shows a keyframe near its time, so it can differ from the frame that Stash takes. The VTT times are those of Stash.

The task takes each frame by itself (exact, slower) in these cases:

- A tile has no keyframe within half a tile interval.
- The codec is not in `KEYFRAME_CODECS`.
- The video is very short, or the keyframe call fails.

Decided: keyframes, because one `ffmpeg` start for each frame was the largest cost. Reopen if large files on slow storage get slower than before.

## Errors

A file that is missing, not readable or broken is skipped with a warning, and the task continues. Broken means: `ffmpeg` finds invalid data, there is no video stream, or it gets no frame (a truncated file). **Any other error stops the task**, for example a full disk or the time limit. Stash shows a plugin task as finished also when it failed, so the reason is in Settings, Logs ("stopped at ..."), and the page shows it as a popup.

Each scene with a broken video gets the tag `broken-file`. A missing or unreadable file gets none. Remove the tag by hand after you replace the file. Sprites that Stash makes itself (scan, a call by API) set no tag.

One `ffmpeg` call has 10 minutes. A cancel in Stash kills the task and its `ffmpeg` processes. The next run removes the frame folders `<generated>/file-sprites-tmp-*` that a cancel leaves.

## Operations (`runPluginOperation`)

A merge of Stash deletes the sprites of the source scenes, although their files stay.

| `mode` | Effect |
| --- | --- |
| `keep` (`sceneIds`) | Hard links the sprites of the primary files into `<generated>/file-sprites-keep/<token>/`, returns `token` |
| `restore` (`token`) | Links back each sprite that is gone, removes the subfolder |
| `remove` (`oshashes`) | Removes the sprites of these hashes, if no file of Stash has the hash |
| `purge` (`dryRun`) | Removes subfolders that are older than 10 minutes (a stopped merge) |

## Limits

- The format is a copy of `internal/manager/generator_sprite.go` of Stash 0.32. Compare the output again after an upgrade of Stash: run both generators for one scene and compare the VTT files.
- Tests: `docker run --rm -v "$PWD:/work:z" -w /work python:3-slim python3 -I -m unittest`.

## Hooks in the browser

Stash has no plugin hook for a task or a file, so `file-sprites.js` handles the GraphQL calls of the UI. A call by API or script starts no hook. Other plugins use `window.FileSprites` (`generate`, `remove`, `withKeptSprites`).

| UI call | Effect |
| --- | --- |
| Generate with sprites | Our task makes the sprites of all files of the selection. Stash gets the other options only. |
| Merge | `keep` before, `restore` after |
| Delete of a file or scene, Clean | Clean Generated (sprites only) and `purge` |
| Clean Generated with sprites | `purge` |

Test: `node --test`.
