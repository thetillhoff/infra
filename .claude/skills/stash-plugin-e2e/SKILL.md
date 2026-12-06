---
name: stash-plugin-e2e
description: Test a Stash plugin (page or task) in a real browser against a throwaway Stash container. Use when you change or add a plugin in ansible/roles/stash/files/plugins and the unit tests are not enough, or when the user asks to check a plugin page, a task or a rename flow.
---

# Stash plugin e2e

`e2e.sh` in this folder runs a throwaway Stash in Docker with a few generated videos, from the image of `ansible/roles/stash/files/Dockerfile`. It is not `blackhole`: nothing in it matters, so a test may rename, delete and merge. Facts about plugins (routes, tasks, hooks): `ansible/roles/stash/files/plugins/README.md`.

## Steps

1. `./e2e.sh up` once. It creates the container `stash-e2e` on port 19999, the library `/data`, three test videos, and scans them with phashes. Keep the container. Data lives in `~/.cache/stash-e2e`.
2. `./e2e.sh sync` after each plugin edit. It copies every plugin folder in and runs `reloadPlugins`. A copy is needed because the compose mounts are read-only and live on `blackhole`.
3. Set up the state with `./e2e.sh gql '<query>'` (for example `sceneUpdate` to give a scene a title).
4. Write a Playwright flow in the scratchpad: open `http://127.0.0.1:19999/<page>`, add a `pageerror` listener, print what you assert. Run it with `./e2e.sh pw <flow.js>`.
5. Read the output. A silent flow proves nothing: print the values that you assert.

Use `E2E_NAME`, `E2E_PORT` and `E2E_DIR` to run a second instance for one test. Wait for the end of the scan with `./e2e.sh wait`, and remove the container and its folder with `./e2e.sh down` when the test is done. Say before a flow that deletes or merges test files that it runs in the throwaway container.

## Traps

- The test videos are synthetic and tiny. Results about encode size or bitrate say nothing about real files.
- A file that you delete or rename through the API changes the test library. Check the state before the next flow, or the flow tests the leftover of the last one.
- A task that fails shows only in `docker logs stash-e2e`, not in the job. Read the result from the library.
- The unit tests use a fake `gql`, so they cannot find a wrong field name. Send each new GraphQL call to the e2e Stash once. A native action of Stash can hide a failed call of the plugin: test on data that only the plugin handles.
- Playwright rules (Docker only, no host browser): skill `playwright-bazzite`.
- Stash shows a release notes dialog on the first visit of each browser context. It blocks clicks: close `.modal.show button:text-is("Close")` after each `goto`.
- A flow holds the port itself: change it when `E2E_PORT` is set.
- The duplicates page lists only groups within its accuracy setting. Generated videos of one source differ by a few phash bits: open `/duplicates?distance=10`.
- Check a page at 1440 px as well as at 1920 px. A wide table hides its last column at laptop width, and a screenshot at 1920 px does not show it.
- `window.confirm` blocks a flow. Register `page.on('dialog', (d) => d.accept())` first.
