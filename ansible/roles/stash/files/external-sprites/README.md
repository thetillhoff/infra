# External sprites

Makes the missing sprites of Stash on a machine with a VAAPI GPU, much faster than `blackhole`. It uses the code of the plugin `file-sprites`, so the sprites and VTT files are the same kind. `blackhole` itself needs no change.

It needs Docker, the video share of `blackhole` mounted, SSH access to `blackhole`, `sops` with your AGE key, and an API key of Stash (Settings, Security). The key is in `api-key.secret.txt`, encrypted with SOPS (`sops edit api-key.secret.txt`). `STASH_API_KEY` overrides it.

1. Do not run "Generate file sprites" in Stash at the same time.
1. Run `make sprites LIMIT=10` in `ansible/`. Check the result in `~/.cache/stash-sprites/vtt`.
1. Run `make sprites` for all files. A stopped run continues at the next start.
1. Run `make sprites-upload`. It never replaces a file on the server, then removes the local sprites.

Broken videos get a tag, as with the plugin (`../plugins/file-sprites/README.md`).

`WORKERS` sets the number of files in parallel (default 4). `VIDEOS` is the local path of the folder that Stash sees as `/data`.

Tests: `docker run --rm -v "$PWD/..:/work:z" -w /work/external-sprites python:3-slim python3 -m unittest`.
