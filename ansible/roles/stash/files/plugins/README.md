# Stash plugins

Plugins of the Stash on `blackhole`. One folder is one plugin. `docker-compose.yml` mounts each folder read-only, so a new plugin needs a mount line. Roll-out: pull `main` on `blackhole`, `make run`, reload the plugins in Stash, hard-refresh the browser. Each plugin README describes its own features.

## What Stash does not give a plugin

- **A page route under `/plugin/*`.** The server reserves it. Register a page at `/<name>` with `PluginApi.register.route`.
- **A navigation hook.** A link goes into the navbar or into the "Scene Tools" card of Settings, Tools by DOM code, with a `MutationObserver` that adds it again after a React redraw.
- **A hook for files.** The hook events are `Scene.*`, `Image.*`, `Gallery.*` and others, but none for a file. `deleteFiles` and `moveFiles` fire nothing, so a rule such as "after a file delete" must be a call in the plugin that deletes.
- **The state of a file on disk.** Stash lists a file that is gone. A request for the stream of the scene answers 404, and only for its primary file.

## Tasks that show in the task view

A plugin runs work as a task when its yml has `exec` (the Stash container has `python3`, no `node`), `interface: raw` and a `tasks` list. A page or another plugin starts it with `runPluginTask(plugin_id, task_name, description, args_map)`.

- Stash sends `{"server_connection": {...}, "args": {...}}` on stdin. The task calls back `http(s)://localhost:<Port>/graphql` with the session cookie of `server_connection`.
- Progress and log go to stderr as `\x01<level>\x02<text>`. The levels are `t d i w e p`; `p` takes a number from 0 to 1.
- The job does not keep the error that the task prints. A page that waits for the job must read the result from the library afterwards.
- Plugins that need a task of another plugin call it by id (see `empty-folders`).

## Tests

- JS logic without DOM: `node --test` in the plugin folder.
- Python: in Docker, for example `docker run --rm -v "$PWD:/work:z" -w /work python:3-slim python3 -I -m unittest`.
