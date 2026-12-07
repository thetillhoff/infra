# Duplicate Merger

The page `/duplicates` (Settings, Tools, "Scene Tools", button "Duplicates") lists every video that has more than one file. One group is one video, one row is one file. The files can be in one scene or in several scenes.

A group comes from the duplicate query of Stash (`findDuplicateScenes`) and from each scene with several files. Groups that share a scene become one. The largest total size comes first, so the work that frees the most space is done first. The controls are those of the native Duplicate Checker (accuracy, length difference, page size), with its defaults. The page size sits above the list, on the right. The URL holds them.

Each row has a "Keep" button. In a group of one scene, it makes the file primary and deletes the others. In a group of several scenes, it also combines the metadata and merges the scenes. Both open a dialog that lists the file to keep and the files to delete.

**Without a choice, "Keep" deletes at once.** The run starts with no further click when all of these apply: only one name, only one folder, no scene value that differs, and a suggestion for the group ("Identical copy" or "Same video", and no 720p/1080p choice). **"Keep" deletes every other file of the group.** When a run fails after the merge, the dialog keeps its log and the page loads the list again.

## Verdicts

A missing file is not compared. With only one file on the disk, the label is "Only one file exists" and that file is suggested. Else each condition applies to all files of the group on the disk, because Stash chains matches (A like B, B like C). The first match wins.

| Verdict | Condition | Green suggestion |
| --- | --- | --- |
| Only one file exists | every other file is missing | yes |
| Identical copy | same oshash | yes |
| Check: length differs | durations differ by more than 2 s | no |
| Check: phash missing | a file has no phash | no |
| Check: picture differs | a phash distance is more than 4 bits | no |
| Same video | all other cases | yes |

## Sprites

A small sprite shows large next to the pointer while the pointer is over it.

## Compare frames

Each row shows the sprite of its file (plugin `file-sprites`, which this plugin requires). "Generate sprite" makes a missing one, and shows why when it cannot. "Compare frames" shows the sprites of a group side by side in a grid. The frames of two files line up only when their lengths are equal.

A merge keeps the sprites. A delete removes the sprites of the deleted files only, if no other file has the same oshash (`file-sprites`).

## What a run does

For one group, in this order. A failed step stops the run before any delete.

Before step 1 the plugin reads the scenes again. When their files are not those that the dialog lists, the run stops and changes nothing.

Then it checks the target name of a move: when another file of Stash already has that path, the run stops and changes nothing. The dialog shows the same check as you choose a name or folder: it names the file, and the delete button stays disabled. A file that the run deletes does not count, because its name is free by the time of the move. The check knows only the files of Stash. A file on the disk that Stash has not scanned still makes the move fail.

1. `sceneUpdate` combines the metadata on the scene of the kept file.
2. The plugin reads the scene again. It stops when a tag or performer of any source is missing.
3. `sceneMerge` moves files, markers, and play and O history.
4. `sceneUpdate` makes the kept file the primary file.
5. `deleteFiles` deletes the other files from disk.
6. `moveFiles` renames or moves the kept file, only if you chose it (see below). A failure here does not undo steps 1 to 5. The dialog reports it and does not retry.
7. Last, also after a failed move, the plugin starts the task of the plugin `empty-folders` with the folders that the delete and the move left. It runs last because the kept file can move into the folder of a deleted file. A failure of the task only shows in the log of the dialog. Automode starts the task once at the end, for all groups, and also after a stop.

## Resolution rating

Next to the resolution, a label rates the short side: "low" below 720 pixels, "ok" from 720 to 1080, "high" above.

## Codec

hevc is green, h264 is blue and every other codec is yellow. hevc needs fewer bits than h264 for the same picture. The colour says nothing about the quality of one file. h264 plays in more browsers.

## Frame rate

30 fps (29.97 included) is green, every other frame rate is blue.

## Bit rate rating

Next to the bit rate, a label shows how it compares to the lean limit of the resolution, in five bands from "very low" to "very high". The limit scales with the pixel count, so the rating fits any resolution. It also scales with the frame rate, because the bits per frame count: a 60 fps file needs twice the bit rate of a 30 fps file for the same rating, and a 15 fps file half. h264 counts 1.4 times, every other codec counts as hevc. The tooltip shows the factor. When only the codec keeps a file below "ok", the label says "low, due to codec" (or "very low, due to codec"), and the tooltip names the band without the factor. The ranking uses the same scale (see rule 6 below). The bands and the factor are constants in `rank.js`. `bitrate-histogram.js` shows how a library spreads over them.

## Name and folder of the kept file

The dialog shows the choices first, then a "Result" box with the final path and scene title, then one small line for each file (Keep or Delete, name and specs; the full path is the tooltip). The file name and the scene title of the kept file are always equal afterwards. Both dialogs list every name once: the title of the scenes and the names of the files, shown with the extension of the kept file. The title of the kept scene is selected at the start, else the name of the kept file. The title has no extension. The title is set after the move, so a failed move leaves it as it was. Names and aliases of the performers of Stash are blue and underlined in the name list. A match ignores case and separators, and the parts of a name can come in any order (`James Allie` finds `Allie James`). A different spelling is another name: there is no typo matching. A name of 5 letters or more is also found without any separator at the start or the end of a text (`taliapregnanthdplus` finds `Talia`). A name of 8 letters or more is found anywhere inside other letters (`foofirstnamelastnamebar`). A list shows only when it has more than one option. Where names are alike (at least half of the longer one is shared), the characters that differ from the other names have a wavy orange underline. It shows in the file column, in the Keep and Delete lines and in the lists.

## Performers, studio and tags

When a window opens, it has the three fields of the scene edit page. Performers start with those of all scenes, plus every performer whose name or alias is in a title, a file name or a folder name of any scene of the group. An alias of several performers adds all of them. Tags start with the tags of all scenes. The studio is that of the kept scene, else of another one, else the studio with the longest name or alias found in the same texts. The run writes what the fields show. A "Keep" that runs without a window combines the scene values as they are and adds no matched performer. When the files differ in folder, a second list chooses the folder. A line shows the result. Stash rejects a move onto a path that exists. Automode renames nothing.

## Phash and oshash

Stash makes the phash from a montage of frames, so the phash strings of the same video are equal or differ in a few digits.

- Phash: the number in brackets is the distance in bits to the reference file of the group (the suggested file, else the first). The digits that differ from it are underlined. The reference itself is green and says "(reference)". Green: 0. Light blue: up to 4. Pale amber: up to 8. Amber: more. These steps are the accuracy levels of Stash.
- Oshash: green when another file of the group has the same oshash. The oshash covers the file size and only the first and the last 64 KiB, so a match is almost certainly a byte-identical copy and not a proof.

A file without a phash shows "-".

### Split

A scene can hold files that were merged by mistake. "Split..." in the row of a file moves that file into a new scene. It is green when the phash differs by more than 4 bits from the reference. A dialog lists the file that moves and the files that stay. "Split into a new scene" then does these steps:

1. If the primary file moves, another file of the scene becomes primary first, because Stash cannot move a primary file.
2. `sceneCreate` makes the new scene with the first chosen file. Stash cannot create an empty scene.
3. `sceneAssignFile` moves each further chosen file into the new scene.

The new scene has no metadata. Tags, performers and the rating stay on the old scene. Nothing is deleted. At least one file must stay in the old scene. If a move fails after the new scene exists, the dialog names the new scene and the files in it.

## Automode

"Automode..." resolves the groups where exactly one file is on the disk. It keeps that file and removes the records of the others. It first shows the totals and each group, over all pages, and looks at the disk again before it runs. It leaves a group whose scenes differ in a value such as the title. The groups of a run leave the list at once. The window can be closed: the run goes on while the browser tab stays open, and the other groups stay usable. A bar shows the groups done and the time left, from the speed so far. The first error stops it, and only then the log shows.

## Files missing on disk

Stash can list a file that is no longer on the disk, for example after `video shrink` replaced it. Stash does not say so. For each file on the page, `check_files.py` looks at the disk, also for a file that is not the primary one.

- The row is dimmed and shows "file missing". Its "Keep this" button is disabled, and the ranking never suggests it. The first rule of the ranking is "exists on disk".
- A group where every file is gone has no suggestion.
- The merge still copies the metadata of a scene with a missing file, and the delete step removes the record of the missing file. Run the Clean task of Stash only after the duplicates are resolved, because Clean removes the scenes whose files are all gone, with their metadata.
- Only a file that is not there counts. Every other error leaves the file without a mark.
- Before it deletes any file, the merge and the cleanup make the file to keep the primary file and ask for its first byte. Only a good answer lets the delete run. A 404 or an error stops the run with the message "Nothing was deleted", so a missing keeper cannot cost the last copy.

Tests of the check: `docker run --rm -v "$PWD/..:/work:z" -w /work/duplicate-merger python:3-slim python3 -m unittest`.

## Missing phashes

When scenes have no phash, the page shows their number and a button that starts the phash task of Stash. The button shows the progress and the estimated time left, then "Finished - search again".

## Which file stays

Rules run in order. Each rule keeps the best files and the next rule decides between the rest.

1. A file that exists on the disk (see "Files missing on disk").
2. The longer file (2 seconds tolerance, same as `video`).
3. A file with audio.
4. The higher short side. A group with both a 720p and a 1080p file needs a choice: no file is suggested, and each row has a plain "Keep" button. A file with a short side above 1080 loses to a file at or under 1080 (the copy that `video shrink` made). If every file is above 1080, no file is suggested.
5. The higher frame rate, counted up to 30 fps (same cap as `video shrink`).
6. The better bit rate rating, counted up to the bottom of the "ok" band: 2.5 times the lean limit of `video` (350 kb/s at 720p, scaled by pixel count), after the codec factor. A file rated "low" never beats a file rated "ok" because it is smaller.
7. The smaller file.
8. The older file, then the lower file ID.

## Metadata

- Tags, URLs, galleries, stash IDs and Stash groups (movies) of all scenes are combined.
- Performers are combined. The dialog shows when they differ.
- When two scenes have a different title, code, details, director, date, rating or studio, the dialog asks which value to keep. A value that only one scene has is copied.

## Files

- `rank.js`: the rules and the conflict check, no network.
- `plan.js`: the steps and the GraphQL queries.
- `groups.js`: the groups, the verdicts and the URL parameters.
- `duplicate-merger.js`: the page.
- `*.test.js`: run with `node --test`.
- `bitrate-histogram.js`: read-only. Shows how the bitrates of a library compare to the lean limit, per codec. Run it with `STASH_URL=... STASH_API_KEY=... node bitrate-histogram.js`.

## Limits

- The unit tests use a fake `gql`. The page and the mutations were checked against Stash 0.32 with Playwright.
- Stash does not check files for corruption. The plugin cannot tell a damaged keeper from a good one.
