// The review page at /review. All decisions live in review.js; this file only draws and maps keys.
(function () {
  'use strict';

  const { Q, createReview } = window.Review;
  const PAGE_PATH = '/review';
  const SEEK_SECONDS = 5;
  const PRELOAD = 3;

  const el = (tag, props = {}, ...kids) => {
    const n = Object.assign(document.createElement(tag), props);
    kids.flat().forEach((k) => n.append(k));
    return n;
  };

  async function gql(query, variables) {
    const res = await fetch('/graphql', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query, variables }) });
    const json = await res.json();
    if (json.errors) throw new Error(json.errors.map((e) => e.message).join('; '));
    return json.data;
  }

  document.head.append(el('style', { textContent: `
    .nvr { max-width: 1100px; margin: 1rem auto; padding: 0 1rem; }
    .nvr-head { display: flex; gap: 1rem; align-items: center; margin-bottom: .75rem; }
    .nvr-head .nvr-count { font-weight: bold; margin-right: auto; }
    .nvr video { width: 100%; max-height: 60vh; background: #000; }
    .nvr-strip { display: flex; gap: 2px; margin: .5rem 0; overflow: hidden; }
    .nvr-strip div { flex: 1 1 0; cursor: pointer; background-repeat: no-repeat; opacity: .85; }
    .nvr-strip div:hover { opacity: 1; outline: 2px solid #fff; }
    .nvr-facts { font-size: .9em; opacity: .85; margin-bottom: .75rem; word-break: break-all; }
    .nvr-fields { display: grid; grid-template-columns: max-content 1fr; gap: .4rem 1rem; align-items: center; margin-bottom: .75rem; }
    .nvr-chip { display: inline-block; padding: 0 .5rem; margin: 0 .3rem .2rem 0; border: 1px solid currentColor; border-radius: 3px; }
    .nvr-chip button { background: none; border: 0; color: inherit; cursor: pointer; padding: 0 0 0 .3rem; }
    .nvr-field-input { position: relative; display: inline-block; }
    .nvr-field-input ul { position: absolute; z-index: 10; margin: 0; padding: 0; list-style: none; background: #30404d; border: 1px solid #5c7080; min-width: 100%; }
    .nvr-field-input li { padding: .2rem .6rem; cursor: pointer; white-space: nowrap; }
    .nvr-field-input li.nvr-sel { background: #137cbd; }
    .nvr-bar { display: flex; gap: .5rem; flex-wrap: wrap; }
    .nvr-keys { display: grid; grid-template-columns: repeat(auto-fill, minmax(17rem, 1fr)); gap: .2rem 1rem; margin: 1rem 0 0; font-size: .9em; }
    .nvr-keys div { display: flex; gap: .5rem; }
    .nvr-keys dt { min-width: 6.5rem; }
    .nvr-keys dd { margin: 0; }
    .nvr-notice { margin-top: .75rem; padding: .5rem .75rem; border: 1px solid #db3737; border-radius: 3px; color: #ff7373; }
    .nvr-overlay { position: fixed; inset: 0; background: rgba(0,0,0,.7); z-index: 2000; overflow: auto; }
    .nvr-modal { background: #30404d; color: #fff; max-width: 700px; margin: 6vh auto; padding: 1.5rem; border-radius: 6px; }
    .nvr-modal td, .nvr-modal th { padding: .15rem .8rem .15rem 0; text-align: left; }
    .nvr-staged td, .nvr-staged th { padding: .3rem .8rem .3rem 0; vertical-align: top; text-align: left; }
  ` }));

  const fmtDur = (s) => `${Math.floor((s || 0) / 60)}:${String(Math.round((s || 0) % 60)).padStart(2, '0')}`;
  const stars = (r100) => (r100 ? '★'.repeat(Math.round(r100 / 20)) + '☆'.repeat(5 - Math.round(r100 / 20)) : 'not rated');

  // Streams the file directly, except HEVC in a browser that cannot decode it.
  function streamUrl(scene, video) {
    const f = scene.files[0];
    const hevc = /hevc|h265/i.test(f?.video_codec || '');
    if (hevc && !video.canPlayType('video/mp4; codecs="hvc1.1.6.L93.B0"')) return scene.sceneStreams.find((s) => s.label === 'MP4')?.url || scene.paths.stream;
    return scene.paths.stream;
  }

  // Cues of the sprite VTT: [{ start, x, y, w, h }]
  function parseVtt(text) {
    const cues = [];
    const re = /(\d+):(\d+):(\d+\.\d+) --> .*\n.*#xywh=(\d+),(\d+),(\d+),(\d+)/g;
    for (let m; (m = re.exec(text));) cues.push({ start: +m[1] * 3600 + +m[2] * 60 + +m[3], x: +m[4], y: +m[5], w: +m[6], h: +m[7] });
    return cues;
  }

  function mount(root) {
    const review = createReview(gql);
    const page = el('div', { className: 'nvr' });
    root.append(page);
    let video = null;
    let busy = false;
    let overlay = null; // { close } while the help or review page is open
    const handlers = {}; // key -> function, filled below

    const notice = el('div', { className: 'nvr-notice', role: 'alert', hidden: true });
    const showError = (e) => { notice.textContent = e.message || String(e); notice.hidden = false; };

    // ---- scene view ---------------------------------------------------------------------------
    const header = el('div', { className: 'nvr-head' });
    const body = el('div');

    function drawHeader() {
      const { index, total } = review.position();
      const submit = el('button', { className: 'btn btn-secondary', textContent: 'Review & submit (V)', onclick: () => handlers.v?.() });
      review.listStaged().then((l) => { submit.textContent = `Review & submit (${l.length} del.) (V)`; }).catch(() => {});
      header.replaceChildren(
        el('span', { className: 'nvr-count', textContent: review.current() ? `${index + 1} / ${total}` : `0 to review (${total} in the queue)` }),
        el('button', { className: 'btn btn-secondary', textContent: 'Back (B)', onclick: () => act(() => review.back().then(drawScene)) }),
        submit);
    }

    async function drawStrip(scene, strip) {
      try {
        const cues = parseVtt(await (await fetch(scene.paths.vtt)).text());
        const step = Math.max(1, Math.floor(cues.length / 14));
        cues.filter((_, i) => i % step === 0).forEach((c) => strip.append(el('div', {
          style: `background-image:url(${scene.paths.sprite});background-position:-${c.x}px -${c.y}px;aspect-ratio:${c.w}/${c.h}`,
          onclick: () => { video.currentTime = c.start; },
        })));
      } catch { /* no sprite for this scene: the strip stays empty */ }
    }

    function chips(scene, field) {
      const items = field === 'studio' ? (scene.studio ? [scene.studio] : []) : scene[field];
      return items.map((i) => el('span', { className: 'nvr-chip' }, i.name,
        field === 'studio' ? '' : el('button', { textContent: '×', title: `Remove ${i.name}`, onclick: () => act(() => review.removeItem(field, i.id).then(drawFields)) })));
    }

    const fields = el('div', { className: 'nvr-fields' });
    function drawFields() {
      const s = review.current();
      if (!s) return;
      fields.replaceChildren(
        el('span', { textContent: 'Tags (T)' }), el('div', { className: 'nvr-f-tags' }, chips(s, 'tags')),
        el('span', { textContent: 'Performers (P)' }), el('div', { className: 'nvr-f-performers' }, chips(s, 'performers')),
        el('span', { textContent: 'Studio (S)' }), el('div', { className: 'nvr-f-studio' }, chips(s, 'studio')),
        el('span', { textContent: 'Rating' }), el('div', { textContent: stars(s.rating100) }));
    }

    function drawScene() {
      notice.hidden = true;
      drawHeader();
      const s = review.current();
      if (!s) { body.replaceChildren(el('p', { textContent: 'No scene left to review.' })); video = null; showStaged().catch(showError); return; }
      video = el('video', { controls: true, preload: 'metadata' });
      video.src = streamUrl(s, video);
      const strip = el('div', { className: 'nvr-strip' });
      const f = s.files[0] || {};
      body.replaceChildren(video, strip,
        el('div', { className: 'nvr-facts' }, `${f.basename || ''} | ${f.path || ''} | ${fmtDur(f.duration)} | ${f.width}x${f.height} | ${((f.bit_rate || 0) / 1e6).toFixed(2)} Mbps`),
        fields);
      drawFields();
      drawStrip(s, strip);
      review.upcoming(PRELOAD).then((next) => next.forEach((n) => { new Image().src = n.paths.sprite; })).catch(() => {});
    }

    const bar = el('div', { className: 'nvr-bar' },
      el('button', { className: 'btn btn-success', textContent: 'Favorite (F)', onclick: () => handlers.f() }),
      el('button', { className: 'btn btn-primary', textContent: 'Keep (K)', onclick: () => handlers.k() }),
      el('button', { className: 'btn btn-danger', textContent: 'Delete (D)', onclick: () => handlers.d() }),
      el('button', { className: 'btn btn-secondary', textContent: 'Next (N)', onclick: () => handlers.n() }),
      el('button', { className: 'btn btn-secondary', textContent: 'Help (?)', onclick: () => handlers['?']?.() }));

    const KEYS = [
      ['F', 'Favorite: 5 stars, organized, next'], ['K', 'Keep: organized, next'], ['D', 'Stage for deletion, next'],
      ['N', 'Next, no decision'], ['B', 'Back, undo the last decision'], ['T / P / S', 'Tags, performers, studio'],
      ['0 - 9', 'Seek to 0% - 90%'], ['J / Shift+J', 'Seek 5% forward / back'], ['Left / Right', 'Seek 5 s back / forward'],
      ['R', 'Rewatch from the start'], ['Space', 'Play or pause'], ['V', 'Review page'], ['Esc', 'Close a field or an overlay'], ['?', 'This help'],
    ];
    const keyList = el('dl', { className: 'nvr-keys' }, KEYS.map(([k, d]) => el('div', {}, el('dt', { textContent: k }), el('dd', { textContent: d }))));

    page.append(header, body, bar, notice, keyList);

    // ---- fields (T, P, S) ---------------------------------------------------------------------
    const FIND = { tags: 'findTags', performers: 'findPerformers', studio: 'findStudios' };

    function openField(kind) {
      const host = fields.querySelector('.nvr-f-' + kind);
      if (!review.current() || !host) return;
      const open = host.querySelector('input');
      if (open) { open.focus(); return; }
      const input = el('input', { type: 'text', className: 'form-control form-control-sm', placeholder: 'Type to search, Enter to pick or create' });
      const list = el('ul');
      let items = [];
      let sel = -1;
      let text = '';
      const exact = () => items.find((i) => i.name.toLowerCase() === text.toLowerCase());
      const createRow = () => (text && !exact() ? 1 : 0);
      const close = () => { wrap.remove(); };
      const pick = (item) => { close(); act(() => review.addItem(kind, item).then(drawFields)); };

      function drawList() {
        list.replaceChildren(
          ...items.map((it, i) => el('li', { className: i === sel ? 'nvr-sel' : '', textContent: it.name, onmousedown: (e) => { e.preventDefault(); pick({ id: it.id }); } })),
          ...(createRow() ? [el('li', { className: sel === items.length ? 'nvr-sel' : '', textContent: `Create "${text}"`, onmousedown: (e) => { e.preventDefault(); pick({ create: text }); } })] : []));
      }

      async function search() {
        const q = input.value.trim();
        try {
          const found = q ? Object.values(Object.values(await gql(Q[FIND[kind]], { q }))[0])[0] : [];
          if (q !== input.value.trim()) return; // a newer keystroke owns the list
          text = q; items = found; sel = -1; drawList();
        } catch (e) { showError(e); }
      }
      let timer;
      input.oninput = () => { clearTimeout(timer); timer = setTimeout(search, 150); };
      input.onkeydown = async (e) => {
        const rows = items.length + createRow();
        if (e.key === 'Escape') { e.preventDefault(); close(); }
        else if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(rows - 1, sel + 1); drawList(); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(-1, sel - 1); drawList(); }
        else if (e.key === 'Enter') {
          e.preventDefault();
          clearTimeout(timer);
          if (input.value.trim() !== text) await search(); // Enter came before the debounced search
          if (sel >= 0 && sel < items.length) pick({ id: items[sel].id });
          else if (text && input.value.trim() === text) pick(exact() ? { id: exact().id } : { create: text });
        }
      };
      const wrap = el('span', { className: 'nvr-field-input' }, input, list);
      host.append(wrap);
      input.focus();
    }

    // ---- review page and help ---------------------------------------------------------------
    const fmtSize = (n) => (n >= 2 ** 30 ? `${(n / 2 ** 30).toFixed(2)} GiB` : n >= 2 ** 20 ? `${(n / 2 ** 20).toFixed(0)} MiB` : `${(n / 2 ** 10).toFixed(0)} KiB`);

    function closeOverlay() { overlay?.node.remove(); overlay = null; }
    function openOverlay(name, ...kids) {
      closeOverlay();
      const node = el('div', { className: 'nvr-overlay' }, el('div', { className: 'nvr-modal' }, kids));
      page.append(node);
      overlay = { name, node };
    }

    function showHelp() {
      if (overlay?.name === 'help') { closeOverlay(); return; }
      openOverlay('help', el('h4', { textContent: 'Keys' }),
        el('table', {}, el('tbody', {}, KEYS.map(([k, d]) => el('tr', {}, el('th', { textContent: k }), el('td', { textContent: d }))))),
        el('button', { className: 'btn btn-secondary mt-3', textContent: 'Close (Esc)', onclick: closeOverlay }));
    }

    async function showStaged() {
      if (overlay?.name === 'staged' && review.current()) { closeOverlay(); return; }
      const list = await review.listStaged();
      const log = el('pre', {});
      const run = el('button', { className: 'btn btn-danger', textContent: `Delete ${list.length} scenes and their files`, disabled: !list.length });
      const rows = list.map((s) => {
        const f = s.files[0] || {};
        const row = el('tr', {}, el('td', { textContent: s.title || f.path?.split('/').pop() || s.id }), el('td', { textContent: f.path || '' }),
          el('td', { textContent: fmtSize(f.size || 0) }), el('td', { textContent: fmtDur(f.duration) }),
          el('td', {}, el('button', { className: 'btn btn-sm btn-secondary', textContent: 'Unstage', onclick: () => act(async () => { await review.unstage(s.id); row.remove(); drawHeader(); }) })));
        return row;
      });
      run.onclick = () => act(async () => {
        run.disabled = true;
        const res = await review.destroyStaged((p) => { log.textContent += `${p.done} / ${p.total}: scene ${p.id} ${p.error ? 'FAILED: ' + p.error : 'deleted'}\n`; });
        log.textContent += `Done: ${res.deleted.length} deleted, ${res.failed.length} failed.\n`;
        drawHeader();
      });
      openOverlay('staged', el('h4', { textContent: 'Review & submit' }),
        list.length ? el('table', { className: 'nvr-staged' }, el('thead', {}, el('tr', {}, ['Name', 'Path', 'Size', 'Duration', ''].map((h) => el('th', { textContent: h })))), el('tbody', {}, rows)) : el('p', { textContent: 'No scene is staged for deletion.' }),
        el('div', { className: 'mt-3' }, run, ' ', el('button', { className: 'btn btn-secondary', textContent: 'Back to review (Esc)', onclick: closeOverlay })), log);
    }

    // ---- keys ---------------------------------------------------------------------------------
    async function act(fn) {
      if (busy) return;
      busy = true;
      try { await fn(); } catch (e) { showError(e); } finally { busy = false; }
    }

    const decide = (kind) => () => act(async () => { await review.decide(kind); drawScene(); });
    Object.assign(handlers, {
      t: () => openField('tags'),
      p: () => openField('performers'),
      s: () => openField('studio'),
      f: decide('F'),
      k: decide('K'),
      d: decide('D'),
      n: () => act(async () => { await review.skip(); drawScene(); }),
      b: () => act(async () => { await review.back(); drawScene(); }),
      r: () => { if (video) { video.currentTime = 0; video.play(); } },
      ' ': () => { if (video) (video.paused ? video.play() : video.pause()); },
      j: () => seekBy(0.05, true),
      J: () => seekBy(-0.05, true),
      ArrowLeft: () => seekBy(-SEEK_SECONDS),
      ArrowRight: () => seekBy(SEEK_SECONDS),
      v: () => act(showStaged),
      '?': showHelp,
    });
    for (let d = 0; d <= 9; d++) handlers[String(d)] = () => { if (video) video.currentTime = duration() * d / 10; };

    const duration = () => (Number.isFinite(video.duration) ? video.duration : review.current()?.files[0]?.duration || 0);
    function seekBy(amount, fraction) {
      if (!video) return;
      video.currentTime = Math.min(Math.max(0, video.currentTime + (fraction ? amount * duration() : amount)), duration());
    }

    function onKey(e) {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.target.closest?.('input, textarea, select, [contenteditable]')) return;
      if (overlay) { // only the page keys work on top of an overlay
        if (e.key === 'Escape' || e.key.toLowerCase() === 'v' || e.key === '?') { e.preventDefault(); e.stopImmediatePropagation(); if (e.key === 'Escape') closeOverlay(); else handlers[e.key.toLowerCase()](); }
        return;
      }
      const h = handlers[e.key] ?? handlers[e.key.toLowerCase()];
      if (!h) return;
      e.preventDefault();
      e.stopImmediatePropagation(); // Stash binds its own hotkeys (Mousetrap) on the document
      h();
    }
    window.addEventListener('keydown', onKey, true);

    act(async () => { await review.start(); drawScene(); });

    return () => { window.removeEventListener('keydown', onKey, true); page.remove(); };
  }

  // The plugin API has no navigation hook, so the link goes into the navbar by DOM. React may redraw the bar, so it is added again when missing.
  function addNavLink() {
    const nav = document.querySelector('.navbar-nav');
    if (!nav || nav.querySelector('.nvr-nav')) return;
    nav.append(el('div', { className: 'col-4 col-sm-3 col-md-2 col-lg-auto nav-link nvr-nav' },
      el('a', { href: PAGE_PATH, className: 'minimal p-4 p-xl-2 d-flex d-xl-inline-block flex-column justify-content-between align-items-center btn btn-primary', textContent: 'Review' })));
  }
  new MutationObserver(addNavLink).observe(document.body, { childList: true, subtree: true });

  let dispose = null;
  const setRef = (node) => {
    if (node) dispose = mount(node);
    else { dispose?.(); dispose = null; }
  };
  const Page = () => window.PluginApi.React.createElement('div', { ref: setRef });
  window.PluginApi.register.route(PAGE_PATH, Page);
})();
