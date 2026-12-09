# New Video Review

A Stash plugin. It adds the page `/review` and a "Review" link in the navbar. The user reviews new videos one by one, with the keyboard only. See [DESIGN.md](DESIGN.md) for the reasons behind it.

## Queue

A scene is in the queue when all of these are true:

- `organized` is off.
- It has no performer and no studio.
- It has no tag, or only the tag `bad-quality`.

The queue runs from the scene with the largest total file size to the smallest. Scenes of equal size keep the order of their creation date. `F` and `K` turn `organized` on, so the scene leaves the queue.

## Keys

The page lists all keys below the buttons. A key does nothing while a text field has focus.

## Delete

`D` adds the tag `to-delete`. Nothing is deleted yet. The tag stays in Stash, so a later session can still submit the deletion. `V` or the blue button below the decision buttons opens the review page, which lists the staged scenes. "Delete N scenes and their files" then runs `sceneDestroy` for each scene, with the file and the generated files. A scene that fails keeps its tag. After the run, the plugin `empty-folders` removes the folders that the delete left empty.

## Undo

`B` goes back one scene and restores its values from before the decision. A page reload clears this history. Staged deletions stay, because they are a tag.

## Tests

```sh
cd ansible/roles/stash/files/plugins/new-video-review && node --test review.test.js
```

The page is checked with Playwright against a Stash container. Use the `playwright-bazzite` skill.

## Deploy

1. Pull `main` on `blackhole`.
2. Run `make run`.
3. Reload the plugins in Stash.
4. Hard-refresh the browser.
