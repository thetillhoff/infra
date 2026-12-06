# Stash plugins

Plugins of the Stash on `blackhole`. One folder is one plugin. `docker-compose.yml` mounts each folder read-only, so a new plugin needs a mount line. Roll-out: pull `main` on `blackhole`, reload the plugins in Stash, hard-refresh the browser. A change of `docker-compose.yml` or of the Dockerfile (a new plugin needs a mount) also needs `make run TAGS=stash` in `ansible/`. Each plugin README describes its own features.

## What Stash does not give a plugin

- **A page route under `/plugin/*`.** The server reserves it. Register a page at `/<name>` with `PluginApi.register.route`.
- **A navigation hook.** A link goes into the navbar or into the "Scene Tools" card of Settings, Tools by DOM code, with a `MutationObserver` that adds it again after a React redraw.
- **A hook for files.** The hook events are `Scene.*`, `Image.*`, `Gallery.*` and others, but none for a file. `deleteFiles` and `moveFiles` fire nothing, so a rule such as "after a file delete" must be a call in the plugin that deletes.
- **The state of a file on disk.** Stash lists a file that is gone. A request for the stream of the scene answers 404, and only for its primary file.
- **A hook for a task such as Generate, or a way to join one.** The UI calls go through `window.fetch`, so a plugin script can act on their `operationName` (example: `file-sprites`). A call by API or script starts nothing.
- **Generated files that survive a merge.** `sceneMerge` deletes the generated files of the source scenes, although their files stay.

## What a plugin can use

- **The select fields of Stash** (`PluginApi.components.PerformerIDSelect`, `StudioIDSelect`, `TagIDSelect`) look and act as on the scene edit page. They load on demand: call `PluginApi.hooks.useLoadComponents([PluginApi.loadableComponents.SceneCreate])` first. They need the data and language of the app, so render them with `ReactDOM.createPortal` from the route component, never with a second React root (see `duplicate-merger`).
- **The disk.** The browser cannot see it. A python operation of the plugin (`exec` and `runPluginOperation`, see `duplicate-merger/check_files.py`) can.
- **A scene title** is empty unless set, and Stash then shows the file name with its extension. The plugins keep the title equal to the file name without the extension.
- **Stash Auto Tag** matches names in paths: performers by name only, not by alias, studios and tags by name and alias. It has no typo tolerance and skips organized scenes.

## Tasks that show in the task view

A plugin runs work as a task when its yml has `exec` (the Stash container has `python3`, no `node`), `interface: raw` and a `tasks` list. A page or another plugin starts it with `runPluginTask(plugin_id, task_name, description, args_map)`.

- Stash sends `{"server_connection": {...}, "args": {...}}` on stdin. The task calls back `http(s)://localhost:<Port>/graphql` with the session cookie of `server_connection`.
- Progress and log go to stderr as `\x01<level>\x02<text>`. The levels are `t d i w e p`; `p` takes a number from 0 to 1.
- The job of a plugin task ends as finished, also when the task fails. A page that waits for the job reads the result from the library, or the reason from the query `logs` (the last 30 lines).
- Stash runs one job at a time, so a task must not wait for a job that it queues. `runPluginOperation` runs at once, outside the queue.
- A cancel sends `SIGKILL` to the `exec` process only. Child processes need `PR_SET_PDEATHSIG` (see `file-sprites`), and no cleanup code runs.
- Plugins that need a task of another plugin call it by id (see `empty-folders`).

## Tests

- JS logic without DOM: `node --test` in the plugin folder.
- Python: in Docker, for example `docker run --rm -v "$PWD:/work:z" -w /work python:3-slim python3 -I -m unittest`.
