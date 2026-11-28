// Stash answers 404 for a missing file without any message. The player then loads forever.
// This script finds out why a video does not start and says so on the player.
(function (root) {
  'use strict';

  const WAIT_MS = 10000; // time for the metadata of the video to arrive

  // status: HTTP status of the stream request, or null when the server did not answer.
  function describeFailure({ status, path, otherFiles, codec }) {
    if (status === 404) {
      return {
        text: `The file is missing on the disk: ${path}`,
        hint: otherFiles ? 'This scene has other files. Keep one of them in the Duplicate Checker.' : 'Check the metadata of this scene, then run the Clean task of Stash.',
      };
    }
    if (status === null) return { text: 'Playback did not start, and the server gave no answer to the stream request.', hint: '' };
    if (status >= 200 && status < 300) {
      return { text: `Playback did not start within ${WAIT_MS / 1000} seconds. The file exists, and its codec is ${codec || 'unknown'}.`, hint: 'The browser may not play this codec. Choose another stream in the player settings.' };
    }
    return { text: `Playback did not start. The stream request answers ${status}.`, hint: '' };
  }

  const api = { describeFailure };
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; return; }

  // ---- page code -------------------------------------------------------------------------------
  const watched = new WeakSet();

  async function gql(query, variables) {
    const res = await fetch('/graphql', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query, variables }) });
    const json = await res.json();
    if (json.errors) throw new Error(json.errors.map((e) => e.message).join('; '));
    return json.data;
  }

  const style = document.createElement('style');
  style.textContent = '.pn-notice { position: absolute; top: 0; left: 0; right: 0; z-index: 10; padding: .75rem 2.5rem .75rem 1rem; background: rgba(120, 20, 20, .92); color: #fff; font-size: 1rem; }'
    + '.pn-notice a { color: #fff; text-decoration: underline; } .pn-notice button { position: absolute; top: .4rem; right: .6rem; background: none; border: 0; color: #fff; font-size: 1.2rem; cursor: pointer; }';
  document.head.append(style);

  function show(video, { text, hint }) {
    const box = video.closest('.video-js') || video.parentElement;
    if (!box || box.querySelector('.pn-notice')) return;
    const notice = document.createElement('div');
    notice.className = 'pn-notice';
    notice.setAttribute('role', 'alert');
    notice.append(text);
    if (hint) {
      const p = document.createElement('div');
      p.append(`${hint} `);
      if (/Duplicate Checker/.test(hint)) Object.assign(p.appendChild(document.createElement('a')), { href: '/sceneDuplicateChecker', textContent: 'Open the Duplicate Checker' });
      notice.append(p);
    }
    const close = Object.assign(document.createElement('button'), { textContent: '×', title: 'Close' });
    close.onclick = () => notice.remove();
    notice.append(close);
    box.append(notice);
  }

  // onlyMissing: show the notice only for a 404. A first media error can still be fixed by the player's own fallback.
  async function diagnose(video, onlyMissing) {
    const id = location.pathname.match(/^\/scenes\/(\d+)/)?.[1];
    if (!id) return;
    const { findScene: s } = await gql('query ($id: ID!) { findScene(id: $id) { paths { stream } files { path video_codec } } }', { id });
    if (!s) return;
    let status = null;
    try {
      const res = await fetch(s.paths.stream, { headers: { Range: 'bytes=0-0' } });
      res.body?.cancel();
      status = res.status;
    } catch { /* no answer */ }
    if (onlyMissing && status !== 404) return;
    show(video, describeFailure({ status, path: s.files[0]?.path, otherFiles: s.files.length > 1, codec: s.files[0]?.video_codec }));
  }

  function watch(video) {
    if (watched.has(video)) return;
    watched.add(video);
    // The player loads nothing before the first play. The clock starts with the play, and again for
    // each further source that the player tries, so an idle page never shows a notice.
    let timer;
    let wanted = false;
    const start = () => {
      clearTimeout(timer);
      timer = setTimeout(() => { if (video.readyState === 0) diagnose(video, false).catch(() => {}); }, WAIT_MS);
    };
    video.addEventListener('play', () => { wanted = true; start(); });
    video.addEventListener('loadstart', () => { if (wanted) start(); });
    video.addEventListener('loadedmetadata', () => clearTimeout(timer));
    video.addEventListener('error', () => diagnose(video, true).catch(() => {}));
  }

  new MutationObserver(() => {
    if (/^\/scenes\/\d+/.test(location.pathname)) document.querySelectorAll('.video-js video').forEach(watch);
  }).observe(document.body, { childList: true, subtree: true });
})(typeof window !== 'undefined' ? window : globalThis);
