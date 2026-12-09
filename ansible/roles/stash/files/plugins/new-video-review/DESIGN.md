# New Video Review - Design

A Stash UI plugin. It adds a page where the user reviews new videos one after another, with the keyboard only.

## Intent

The user reviews every new file by hand. Today this means: open a saved filter, middle-click each video into a tab, skim each tab, open the Edit tab, set tags, performers, studio and rating, tick "delete file" for a delete, close the tab. The tabs hide the load time. The Edit tab and the delete checkbox cost clicks. The work feels like work.

The plugin removes the waiting and the clicking. The decision stays with the user.

## Goals

- One scene at a time, on one screen: player, a sprite strip, tags, performers, studio, rating.
- No waiting between scenes. The next scenes load in the background.
- Every routine action has one key. Hands stay on the keyboard.
- Every action can be undone, also after the user moved on.
- Nothing is deleted until the user confirms on a review page that lists every deletion.

## Non-goals

- Proposals for people from face and voice recognition (a later project, see below).
- A duplicate check in the review (a later project).
- Reading the rating to choose an encode target (a later project, in tape).
- A phone layout, several users, or any state outside Stash.

## Anti-goals

- A delete that happens at a key press with no way back.
- A tag, performer or studio written without a user action.
- A new service, a build step, or a file on disk that holds state.

## Approaches

| Approach | Trade-off |
| -------- | --------- |
| A. Page inside Stash, plain JS | Same login, GraphQL and video streams as Stash. Deploys like `duplicate-merger`. Depends on the plugin API of Stash. |
| B. Own web app in a container, Stash API key | Free from the plugin API. One more service, one more URL, own login and CORS handling. |
| C. A now, B later if the page outgrows a plugin | The review logic sits in one module without DOM code, so a move stays cheap. |

Chosen: A. It adds no service. The later project for analytics proposals does not need B (see "Later projects").

## What is "new"

A scene is in the queue when all of these hold:

- `organized` is off.
- It has no performer and no studio.
- It has no tag, or only the tag `bad-quality`.

`K` and `F` set `organized` on. Without this mark a kept scene with no tags would stay in the queue. Scenes that the user rated in the past are not exempt: they appear once.

The queue is sorted by the total size of the files of a scene, largest first, so the review frees the most space early. Scenes of equal size keep the order of `created_at`, oldest first. (The user chose this order.)

## The page

Route `/review` (the server reserves `/plugin/*` for plugin assets and answers 404 on a direct load), registered with `PluginApi.register.route`. The page is plain DOM code, mounted from a minimal React wrapper.

```text
+--------------------------------------------------+
| 14 / 212     [Back]                              |
+--------------------------------------------------+
|                 video player                     |
+--------------------------------------------------+
| sprite strip: |#|#|#|#|#|#|#|#|#|#|              |
+--------------------------------------------------+
| Tags (T): [x] [+]   Performers (P): [x] [+]      |
| Studio (S): [x]     Rating: * * * * *            |
|  F favorite   K keep   D delete   N next   B back|
|  [########## Review & submit (3 del.) ########## ]|
|  list of keys                                    |
+--------------------------------------------------+
```

- The player uses the stream of Stash. A click on the sprite strip seeks.
- The scene shows its file name, path, duration, resolution and bit rate.
- "Review & submit" is a wide blue button below the decision buttons, so the user does not overlook it.
- The bottom bar shows the decision keys. A label shows its key, like "Tags (T)". The list of all keys is always on the page, below the bar.
- The next two or three scenes preload: scene data, sprite image, and the video metadata.

## Keys

Hotkeys work when no text field has focus. In a field, letters type. `Esc` or `Enter` returns to hotkey mode. After a field is filled, focus returns on its own.

| Key | Action |
| --- | ------ |
| `F` | Favorite: rating 5 stars, `organized` on, show the next scene |
| `K` | Keep, normal: `organized` on, rating unchanged, show the next scene |
| `D` | Stage the scene for deletion, show the next scene |
| `N` | Next without a decision |
| `B` | Back to the previous scene, in its saved state |
| `T` `P` `S` | Open the field for tags, performers, studio |
| `0` to `9` | Seek to 0% to 90% |
| `J`, `Shift+J` | Seek forward or back by 5% |
| `Left`, `Right` | Seek 5 seconds back or forward |
| `R` | Rewatch from the start |
| `Space` | Play or pause |
| `V` | Open the review page |

## Staged deletion

`D` adds the tag `to-delete` to the scene. The tag survives a closed tab and shows in the normal Stash filters. It does not set `organized`. A staged scene leaves the queue because the queue filter excludes it (it has a tag). The review page lists every scene with this tag: name, path, size, duration, and a button to unstage. "Delete N scenes and their files" runs `sceneDestroy` with `delete_file` and `delete_generated` for each scene, one after another, with progress. A failed scene keeps its tag and is listed with the error. The key `V` opens this page. The page also opens when the queue ends.

## Undo

Every action that writes (`F`, `K`, `D`, tag, performer, studio) first stores the previous values of the changed fields in an in-memory stack. `B` goes back one scene, restores the stored values with `sceneUpdate`, and shows the scene. The stack lasts for the page session. A reload clears it, but staged deletions stay because they are a tag.

## Data

- Queue: `findScenes` with a `scene_filter` for the rules above, sorted, paged.
- Scene data: `findScenes` by id, with `paths { stream sprite vtt }`, files, tags, performers, studio, rating, `organized`.
- Fields: `findTags`, `findPerformers`, `findStudios` with a text query. The user picks an existing item, or creates a new one from the typed text (`tagCreate`, `performerCreate`, `studioCreate`), as in the Edit tab of Stash.
- Writes: `sceneUpdate`, `tagCreate`, `performerCreate`, `studioCreate`, `sceneDestroy`.

## Constraints

- Stash 0.32, plain JS, no build step, files in the plugin folder, read-only bind mount like `duplicate-merger`.
- Deploy: pull, `make run`, reload plugins, hard-refresh.
- The review logic (queue, staging, undo) is a module without DOM code. Unit tests use a fake `gql`, as in `duplicate-merger`.
- A test against a real Stash (the container `stash-e2e`) with Playwright checks the page, the keys and an undo.

## Later projects

Each gets its own design. The order is open.

- Duplicate check in the review: run the phash task on new files. The review then shows "duplicate of X". The merge stays in `duplicate-merger`.
- Proposals for people from face and voice recognition: `audiovisual-analytics` runs on the machine with the GPU and reads the same network share. It pulls new files from the Stash API with an API key and writes its proposals back into Stash. The plugin never calls the GPU machine. A "basic mode" recipe skims a file for the number of people, the best face crops and one voice id.
- Rating to encode target: tape reads the rating (5 stars means 1080p is acceptable).

## Calls made

These are my calls, not decisions of the user. Change any of them before the build.

- `K` sets no rating. It only turns `organized` on.
- Tag, performer and studio edits write to Stash at once. They do not wait for a decision key.
- The user can create tags, performers and studios from the field. The plugin creates the tag `to-delete` if it is missing.
- `D` stages only. It does not set 1 star.
- `sceneDestroy` deletes all files of the scene and its generated files.
- The navigation link goes into the navbar by DOM code, because the plugin API has no navigation hook. A redraw of the bar by React makes the observer add it again.
- The player streams the file directly. For HEVC in a browser that cannot decode it, it uses the "MP4" transcode of `sceneStreams`.
- The queue filter is `organized` off, `performer_count` 0, `is_missing: studio`, and in an `AND` block: `tag_count` 0 or (`tag_count` 1 and `bad-quality` included). A top-level `OR` would swallow the other conditions.
- The queue loads all ids in one request. A decision does not reload it, so no paging is needed. The next 3 scenes preload.
- `B` restores the first snapshot of the previous scene. Edits on the scene on screen stay, because they are written already.
- The header counts staged scenes with a query to Stash, so the number stays right after an unstage.
