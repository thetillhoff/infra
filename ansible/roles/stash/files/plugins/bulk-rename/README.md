# Bulk Rename

A Stash UI plugin with two pages. Both change file names on disk with `moveFiles`. A file stays in its folder and keeps its extension.

Settings, Tools, "Scene Tools" gets one button for each page, below the duplicate checker.

## The task

On `/bulk-rename`, "Save this rename" stores the regex, the replacement and the ignore-case box in the settings of this plugin in Stash, so every browser sees the saved renames. "Load" fills the two fields with a saved rename, "Delete" removes it. "Add to run list" (or "Add all to the run list") puts saved renames on a list. A name on the list can be taken off with its x. While the list is not empty, the preview shows what all its renames do together, in the order of the list, and "Run N renames" renames each file once, to its final name. Each rename sees the result of the one before.

Both pages only plan. "Rename" and "Apply" start the Stash task "Apply renames" (`apply_renames.py`, run by `python3` in the Stash container). The task shows in Settings, Tasks, with progress and a log line for each rename. The page waits for the task and then reads the library again, so it can tell how many renames worked.

A move and the title change after it form one group. A group stops at its first failure, so a title never changes when its file did not move. The task goes on with the next group.

## /bulk-rename

1. Type a regex. The list shows the file names (without the extension) that match, with the match highlighted. Without a regex, it shows all file names.
2. Type a replacement. The list shows old and new name. An empty replacement removes the match. `$1` and `$&` work as in `String.replace`.

A new name is not applied, and is marked, when it is empty, ends with a space or a dot, has one of `\ / : * ? " < > |`, equals the new name of another file in the list, or equals the path of an existing file.

When a scene has one file and its title equals the old name, the title becomes the new name. For a scene with several files the title stays.

## /name-sync

Lists the scenes where a file name differs from the title. A scene with an empty title is not listed, because Stash then shows the file name.

The name that a file should have:

- One file: the title.
- Several files: the title plus a space and a number (1, 2, and so on), in the order of the file ids.
- `\ / : * ? " < > |` in a title become a space. A title that is a valid name stays as it is, also with two spaces in a row.

Click the left name to rename the files after the title. Click the right name to set the title to the file name (for several files, the first file without its number). Or type a custom name in the last column: it becomes the title and the file name, and the files keep their extensions. This helps when one name holds the artist and the other holds the movie. A second click on the chosen name clears the choice, and so does emptying the custom field. Keys: Up and Down move, Left and Right choose and move on, Delete clears the choice. "Apply" does all chosen rows.

## Limits

- Stash has no event for a rename, so the two names are not kept equal on their own. Run `/name-sync` again after a rename in another tool.
- A list of more than 1000 rows shows the first 1000. The count is the real number.
- The extension is not matched. A change of extension is not possible here.

## Tests

`node --test names.test.js`
