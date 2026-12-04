# Playback Notice

A Stash plugin. It shows on the player why a video does not start. Without it, Stash answers 404 for a file that is missing on the disk and says nothing, and the player loads forever.

## What it does

On a scene page, the plugin waits for the first play. Then it checks the video:

- The player reports a media error, and the stream of the scene answers 404: the notice shows at once.
- No metadata arrives within 10 seconds after a play or after the player tries another source: the notice shows after the wait.

The notice sits on top of the player and has a close button. It says one of these:

- The file is missing on the disk, with its path. If the scene has other files, a link opens the duplicate list (`/duplicates`).
- The stream answers, but the video does not start. The notice names the codec. The browser may not play it.
- The stream answers with another status, or does not answer.

A page that nobody plays shows no notice, because the player loads nothing before the first play.

## Tests

```sh
cd ansible/roles/stash/files/plugins/playback-notice && node --test playback-notice.test.js
```

The notice text is tested. The page was checked with Playwright against a Stash container.

## Deploy

1. Pull `main` on `blackhole`.
2. Run `make run`.
3. Reload the plugins in Stash.
4. Hard-refresh the browser.
