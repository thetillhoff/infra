// The page /duplicates: one block for each video, one row for each file, in one scene or in several.
// The rules are in rank.js and groups.js, the steps that change files are in plan.js.
(function () {
  'use strict';

  const { nameHits, prefill, nameDifferences, pickKeeper, findConflicts, resolutionBand, bitrateBand, bandWithoutCodec, bitrateRatio, phashDistance, distanceBand, fingerprint, totalSize } = window.DupRank;
  const { buildBlocks, autoPicks, verdict, pageParams, clampPage } = window.DupGroups;
  const { Q, buildPlan, pruneFolders, runPlan, runCleanup, runSplit, moveInput, targetTaken, markMissing, nameOptions } = window.DupPlan;
  const PAGE_PATH = '/duplicates';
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
    .dm-page { padding: 0 1rem 3rem; }
    .dm-controls { display: flex; flex-wrap: wrap; gap: 1rem; align-items: end; margin-bottom: 1rem; }
    .dm-controls label { margin: 0; }
    .dm-block { margin-bottom: 2rem; border-top: 1px solid #5c7080; padding-top: 1rem; }
    .dm-head { display: flex; flex-wrap: wrap; gap: .75rem; align-items: center; margin-bottom: .5rem; }
    .dm-head h2 { font-size: 1.1rem; margin: 0; }
    .dm-page .btn { white-space: nowrap; }
    .dm-page .btn-success { background-color: #0a6b43; border-color: #0a6b43; }
    .dm-files a { text-decoration: underline; }
    .dm-files td, .dm-files th { text-align: left; vertical-align: top; }
    .dm-files td { vertical-align: middle; }
    .dm-actions { display: flex; gap: 2.5rem; }
    .dm-actions .btn { width: 5rem; }
    .dm-reason { width: 11rem; }
    .dm-progress { width: 100%; height: 1rem; }
    /* Names show in full, because they help to spot a duplicate. */
    .dm-name { min-width: 18rem; overflow-wrap: anywhere; }
    .dm-head h2 { min-width: 0; overflow-wrap: anywhere; }
    .dm-listhead { display: flex; flex-wrap: wrap; gap: .75rem; align-items: center; justify-content: space-between; margin-bottom: .5rem; }
    .dm-listhead p { margin: 0; }
    .dm-listhead label { display: flex; gap: .5rem; align-items: center; margin: 0 0 0 auto; white-space: nowrap; }
    .dm-listhead select { width: auto; }
    .dm-auto-sum { display: grid; grid-template-columns: max-content max-content; gap: .15rem 1.5rem; }
    .dm-auto-sum dt { font-weight: normal; }
    .dm-auto-sum dd { margin: 0; text-align: right; font-weight: bold; }
    .dm-auto-list { max-height: 55vh; overflow: auto; }
    .dm-auto-list th { position: sticky; top: 0; background: #30404d; }
    .dm-auto-list td { word-break: break-word; }
    .dm-files tr.dm-gone { opacity: .5; }
    .dm-files .scene-path { word-break: break-all; }
    .dm-sprite { width: 100px; }
    .dm-zoom { position: fixed; z-index: 3000; pointer-events: none; max-width: 70vw; max-height: 90vh; border: 2px solid #fff; background: #000; box-shadow: 0 4px 24px rgba(0, 0, 0, .7); }
    .dm-compare { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 30rem), 1fr)); gap: 1rem; align-items: start; margin-bottom: 1rem; }
    .dm-compare img { display: block; max-width: 100%; max-height: 70vh; }
    .dm-compare figure { margin: 0; max-width: 40rem; }
    .dm-compare figcaption { overflow-wrap: anywhere; }
    .dm-pager { display: flex; gap: .75rem; align-items: center; }
    .dm-band { margin-left: .5rem; padding: 0 .4rem; border: 1px solid currentColor; border-radius: 3px; font-size: .8em; white-space: nowrap; }
    .dm-band-very-low { color: #f0ad4e; }
    .dm-band-low { color: #f5d9a0; }
    .dm-band-ok { color: #5cb85c; }
    .dm-band-high { color: #8ec5f0; }
    .dm-band-very-high { color: #4a9be8; }
    .dm-fp { margin: 0; font-family: SFMono-Regular, Menlo, Consolas, monospace; }
    .dm-badge { display: block; font-size: .8em; opacity: .85; }
    .dm-badge.dm-manual { color: #f0ad4e; }
    .dm-overlay { position: fixed; inset: 0; background: rgba(0,0,0,.6); z-index: 2000; overflow: auto; }
    .dm-modal { background: #30404d; color: #fff; max-width: min(900px, 95vw); margin: 4vh auto; padding: 1.5rem; border-radius: 6px; }
    .dm-modal h5 { margin-top: 1rem; }
    .dm-modal pre { background: #1b2a35; padding: .5rem; max-height: 14rem; overflow: auto; white-space: pre-wrap; }
    .dm-modal .dm-del { color: #ff8a8a; }
    .dm-files-sum { margin: .75rem 0; font-size: .85em; overflow-wrap: anywhere; }
    .dm-files-sum .dm-badge { display: inline; }
    .dm-result { margin: .5rem 0; padding: .5rem .75rem; border-left: 4px solid #137cbd; background: rgba(19, 124, 189, .2); font-family: SFMono-Regular, Menlo, Consolas, monospace; overflow-wrap: anywhere; }
    .dm-modal .dm-manual { color: #f0ad4e; }
    .dm-modal label { display: block; }
    .dm-opts { margin: .25rem 0 .75rem; }
    .dm-opts label { display: flex; gap: .6rem; align-items: baseline; margin: 0; padding: .2rem .5rem; border-radius: 3px; cursor: pointer; font-family: SFMono-Regular, Menlo, Consolas, monospace; word-break: break-all; }
    .dm-opts label:hover { background: rgba(255, 255, 255, .08); }
    .dm-artist { background: none; padding: 0; color: #8ec5f0; text-decoration: underline; }
    .dm-diff { text-decoration: underline wavy #f0ad4e; text-underline-offset: .2em; }
    .dm-opts label.dm-opt-sel { background: rgba(19, 124, 189, .4); }
    .dm-opt-title { margin-top: .5rem; }
    .dm-modal.dm-wide { max-width: 95vw; }
  ` }));

  function resolutionPill(f) {
    const band = resolutionBand(f);
    if (!band) return '';
    return el('span', { className: `dm-band dm-band-${band}`, textContent: band, title: 'Resolution rating by the short side: low below 720, ok from 720 to 1080, high above' });
  }

  // Rating of the bitrate against the lean limit of the resolution and the codec. The text is
  // always shown, so the colour is never the only signal.
  function bandPill(f) {
    const band = bitrateBand(f);
    if (!band) return '';
    const plain = bandWithoutCodec(f);
    const title = `Bitrate rating: ${bitrateRatio(f).toFixed(1)}x the lean limit of this resolution, after the codec factor and the frame rate (the limit is for 30 fps)`;
    return el('span', { className: `dm-band dm-band-${band.replace(' ', '-')}`, textContent: plain ? `${band}, due to codec` : band, title: plain ? `${title}. Without the codec factor (${f.video_codec} needs more bits than hevc) it would rate "${plain}".` : title });
  }

  // hevc needs fewer bits than h264 for the same picture. Every other codec is yellow.
  const CODEC_CLASS = { hevc: 'ok', h264: 'high' };
  const codecCell = (f) => (f.video_codec ? el('span', { className: `dm-band dm-fp dm-band-${CODEC_CLASS[f.video_codec] || 'low'}`, textContent: f.video_codec }) : '');

  // 29.97 counts as 30.
  function fpsCell(f) {
    const fps = Math.round(f.frame_rate || 0);
    return fps ? el('span', { className: `dm-band dm-fp dm-band-${fps === 30 ? 'ok' : 'high'}`, textContent: `${fps} fps` }) : '';
  }

  // The phash and the oshash of a file. The colours are those of the bitrate bands.
  const SIM_CLASS = { same: 'ok', close: 'high', similar: 'low', differs: 'very-low' };
  function phashCell(file, reference) {
    const phash = fingerprint(file, 'phash');
    if (!phash) return '-';
    const distance = file === reference ? null : phashDistance(phash, fingerprint(reference, 'phash'));
    if (file === reference) return el('span', { className: 'dm-band dm-fp dm-band-ok', textContent: `${phash} (reference)`, title: 'The other files of this group are compared with this one' });
    if (distance === null) return el('span', { className: 'dm-fp', textContent: phash });
    const word = distanceBand(distance);
    const other = fingerprint(reference, 'phash');
    const digits = [...phash].map((c, i) => (c === other[i] ? c : el('u', { textContent: c })));
    return el('span', { className: `dm-band dm-fp dm-band-${SIM_CLASS[word]}`, title: `${distance} of 64 bits differ from the reference file (${word}). The underlined digits differ.` }, ...digits, ` (${distance})`);
  }
  function oshashCell(file, files) {
    const oshash = fingerprint(file, 'oshash');
    if (!oshash) return '-';
    const same = files.some((o) => o !== file && fingerprint(o, 'oshash') === oshash);
    return el('span', { className: `dm-fp${same ? ' dm-band dm-band-ok' : ''}`, textContent: oshash, title: same ? 'Another file of this group has the same oshash (same size, same first and last 64 KiB): almost certainly a byte-identical copy, but the middle of the files is not compared' : 'No other file of this group has this oshash' });
  }

  // ---- files that are gone from the disk -------------------------------------------------------
  // The delete step asks for the stream of the primary file again, right before it deletes.
  async function streamStatus(scene) {
    try {
      const res = await fetch(scene.paths.stream, { headers: { Range: 'bytes=0-0' } });
      res.body?.cancel();
      return res.status === 404 ? 'missing' : res.ok ? 'ok' : 'unknown'; // an error is not proof that the file is gone
    } catch { return 'unknown'; }
  }
  const checked = new Map(); // file id -> not on the disk
  const missingPill = (name) => el('span', { className: 'dm-band dm-band-very-low', textContent: name ? `file missing: ${name}` : 'file missing', title: 'Stash lists this file, but it is not on the disk. It cannot be kept.' });

  const specs = (f) => `${f.width}x${f.height}, ${Math.round(f.frame_rate || 0)} fps, ${Math.round((f.bit_rate || 0) / 1000)} kb/s, ${(f.size / 1e6).toFixed(0)} MB`;
  const describe = (c) => `${c.file.path} - ${specs(c.file)}`;

  const fmtEta = (s) => (s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min` : s >= 60 ? `${Math.round(s / 60)} min` : `${Math.round(s)} s`);

  // The time left, from the speed so far. Nothing is shown while there is too little to go by.
  const etaText = (t0, done) => (done > 0.01 ? `, about ${fmtEta(((Date.now() - t0) * (1 - done)) / done / 1000)} left` : '');

  // Shows the progress of a job on a button until the job leaves the queue.
  async function followJob(id, button, verb) {
    const t0 = Date.now();
    for (;;) {
      const job = ((await gql(Q.jobs)).jobQueue || []).find((j) => j.id === String(id));
      if (!job) return;
      const p = job.progress || 0;
      button.textContent = p > 0 ? `${verb} ${Math.round(p * 100)}%${etaText(t0, p)}` : verb;
      await new Promise((r) => setTimeout(r, 1500));
    }
  }

  // All dialogs: Escape and "Close" end them, and the focus goes back to the button that opened them.
  function dialog(title, kids, wide, onClose = () => {}) {
    const opener = document.activeElement;
    const close = () => { onClose(); overlay.remove(); window.removeEventListener('keydown', onKey, true); opener?.focus?.(); };
    const onKey = (e) => { if (e.key === 'Escape' && !e.target.closest?.('[class*="react-select"]')) { e.stopImmediatePropagation(); close(); } };
    const box = el('div', { className: `dm-modal${wide ? ' dm-wide' : ''}`, tabIndex: -1 }, el('h4', { textContent: title }), kids);
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    box.setAttribute('aria-label', title);
    const overlay = el('div', { className: 'dm-overlay' }, box);
    window.addEventListener('keydown', onKey, true);
    document.body.append(overlay);
    box.focus();
    return close;
  }
  const closeButton = (close) => el('button', { type: 'button', className: 'btn btn-secondary', textContent: 'Close', onclick: () => close() });

  // ---- performer names, to highlight in the name list --------------------------------------------
  let performers; // read once for each load of the page
  const performerList = () => (performers ||= gql(Q.performers)
    .then((d) => d.findPerformers.performers)
    .catch((e) => { performers = null; throw e; }));
  const performerNames = () => performerList()
    .then((list) => list.flatMap((p) => [p.name, ...(p.alias_list || [])]))
    .catch((e) => { console.error('duplicate-merger: the performers could not be read', e); return []; });
  // The text as nodes, with a class on each marked range. `marks`: [from, to, className, title].
  function paint(text, marks) {
    const cuts = [...new Set([0, text.length, ...marks.flatMap(([a, b]) => [a, b])])].sort((x, y) => x - y);
    return cuts.slice(0, -1).map((from, i) => {
      const piece = text.slice(from, cuts[i + 1]);
      const on = marks.filter(([a, b]) => a <= from && cuts[i + 1] <= b);
      return on.length ? el('span', { className: on.map((m) => m[2]).join(' '), title: on.map((m) => m[3]).join(', '), textContent: piece }) : piece;
    });
  }
  const DIFF = 'Differs from the other names';
  const diffMarks = (ranges, base = 0) => ranges.map(([a, b]) => [base + a, base + b, 'dm-diff', DIFF]);

  // `plain` rows (a folder) get no performer marks. `diff` is the ranges of the stem that differ from the other rows.
  async function markNames(spans) {
    const names = await performerNames();
    for (const { node, stem, rest, diff = [], plain } of spans) {
      const people = plain ? [] : nameHits(stem, names).map(([a, b]) => [a, b, 'dm-artist', 'A performer of Stash']);
      node.replaceChildren(...paint(stem + rest, [...people, ...diffMarks(diff)]));
    }
  }

  // The files of a dialog in small print, one line each; the first file is kept. The full path is the tooltip.
  // The part of a name that differs from the others is underlined.
  function filesSummary(files) {
    const diffs = nameDifferences(files.map((f) => f.basename));
    return el('div', { className: 'dm-files-sum' }, files.map((f, i) => el('div', { className: i ? 'dm-del' : '', title: f.path },
      el('b', { textContent: i ? 'Delete ' : 'Keep ' }), paint(f.basename, diffMarks(diffs[i])), el('span', { className: 'dm-badge', textContent: ` - ${specs(f)}` }))));
  }

  let studios; // read once for each load of the page
  const studioList = () => (studios ||= gql(Q.studios)
    .then((d) => d.findStudios.studios)
    .catch((e) => { studios = null; throw e; }));

  // ---- performers, studio and tags, with the fields of the scene edit page ------------------------
  // Set by the page. A portal puts React nodes into a dialog, so they keep the data and the language of Stash.
  let setPortals = null;
  let portalCount = 0;

  function MetaFields({ initial, onChange, onReady }) {
    const { PluginApi } = window;
    const { React } = PluginApi;
    const h = React.createElement;
    // The selects belong to a part of Stash that loads on demand.
    const loading = PluginApi.hooks.useLoadComponents([PluginApi.loadableComponents.SceneCreate]);
    const [value, setValue] = React.useState(initial);
    React.useEffect(() => { if (!loading) onReady(); }, [loading]);
    if (loading) return h('p', null, 'Loading the fields...');
    const field = (label, Select, ids, isMulti, set) => h('div', { className: 'form-group' }, h('label', null, label),
      h(Select, { isMulti, ids, onSelect: (items) => { const next = { ...value, ...set(items.map((i) => i.id)) }; setValue(next); onChange(next); } }));
    const { PerformerIDSelect, StudioIDSelect, TagIDSelect } = PluginApi.components;
    return h(React.Fragment, null,
      field('Performers', PerformerIDSelect, value.performerIds, true, (ids) => ({ performerIds: ids })),
      field('Studio', StudioIDSelect, value.studioId ? [value.studioId] : [], false, (ids) => ({ studioId: ids[0] ?? null })),
      field('Tags', TagIDSelect, value.tagIds, true, (ids) => ({ tagIds: ids })));
  }

  // `meta` is undefined until the fields show, and stays so when they cannot: then the run combines as before.
  function metaUi(scenes, keepFileId, onReady) {
    const ui = { node: el('div', { className: 'dm-meta' }), meta: undefined, ready: false, dispose: () => {} };
    const done = () => { ui.ready = true; onReady(); };
    Promise.all([performerList(), studioList()]).then(([people, studioNames]) => {
      if (!ui.node.isConnected || !setPortals) return;
      const initial = prefill(scenes, keepFileId, people, studioNames);
      const key = `meta-${++portalCount}`;
      const element = window.PluginApi.React.createElement(MetaFields, { initial, onChange: (v) => (ui.meta = v), onReady: () => { ui.meta ||= initial; done(); } });
      setPortals((list) => [...list, { key, node: ui.node, element }]);
      ui.dispose = () => setPortals?.((list) => list.filter((x) => x.key !== key));
    }).catch((e) => {
      ui.node.textContent = `Performers, studio and tags cannot be edited here: ${e.message}`;
      done();
    });
    return ui;
  }

  // ---- name and folder of the kept file: both can come from any other file of the group ---------
  const dirOf = (p) => p.slice(0, p.lastIndexOf('/'));
  const stemOf = (b) => b.replace(/\.[^.]*$/, '');
  // `setBlocked(true)` is called when a file of Stash already has the path where the kept file would end up.
  function moveUi(keep, others, scenes, setBlocked) {
    const names = nameOptions(keep, scenes);
    const choice = {};
    const keepExt = keep.basename.slice(stemOf(keep.basename).length);
    const distinct = (key) => [...new Map(others.map((f) => [key(f), f])).values()];
    const dirs = distinct((f) => dirOf(f.path)).filter((f) => dirOf(f.path) !== dirOf(keep.path));
    const named = (o) => ({ stem: o.stem, nameFrom: { basename: o.stem + keepExt } });
    Object.assign(choice, { title: names[0].stem, nameFrom: named(names[0]).nameFrom });
    const preview = el('div', { className: 'dm-result' });
    const warn = el('div', { className: 'dm-manual' });
    let checks = 0;
    const show = () => {
      const m = moveInput(keep, choice.nameFrom, choice.folderFrom);
      preview.replaceChildren(el('b', { textContent: 'Result' }), el('div', { textContent: m ? `${m.destination_folder}/${m.destination_basename || keep.basename}` : keep.path }), el('div', { className: 'dm-badge', textContent: `Scene title: ${choice.title}` }));
      const seq = ++checks; // an answer for an older choice is ignored
      targetTaken(keep, m, others.map((f) => f.id), gql).then((path) => {
        if (seq !== checks) return;
        warn.textContent = path ? `A file already has this name: ${path}. Choose another name or folder.` : '';
        setBlocked(!!path);
      }).catch((e) => console.error('duplicate-merger: the check of the target name failed', e)); // the run checks again before it writes
    };
    // All options show below each other. The first is the kept file as it is and is selected at the start.
    let uid = 0;
    const pick = (label, rows, set) => {
      const group = `dm-pick-${++uid}`;
      const list = el('div', { className: 'dm-opts' });
      list.setAttribute('role', 'radiogroup');
      list.setAttribute('aria-label', label);
      const spans = [];
      const diffs = nameDifferences(rows.map((r) => r.stem ?? r.text));
      const labels = rows.map((r, i) => {
        const input = el('input', { type: 'radio', name: group, checked: i === 0, onchange: () => { set(r.value); labels.forEach((l, j) => l.classList.toggle('dm-opt-sel', j === i)); show(); } });
        const node = el('span', { textContent: r.text });
        spans.push({ node, stem: r.stem ?? r.text, rest: r.stem ? r.text.slice(r.stem.length) : '', diff: diffs[i], plain: !r.stem });
        return el('label', { className: i === 0 ? 'dm-opt-sel' : '' }, input, node);
      });
      markNames(spans);
      labels.forEach((l) => list.append(l));
      return el('div', {}, el('div', { className: 'dm-opt-title', textContent: label }), list);
    };
    show();
    const asks = names.length > 1 || dirs.length > 0;
    return { choice, asks, node: el('div', {}, asks ? el('h5', { textContent: 'Name and folder of the kept file' }) : '',
      names.length > 1 ? pick('File name and scene title', names.map((o) => ({ value: o, stem: o.stem, text: `${o.stem}${keepExt}  (${o.from})` })), (o) => Object.assign(choice, { title: o.stem, nameFrom: named(o).nameFrom })) : '',
      dirs.length ? pick('Folder', [{ value: undefined, text: dirOf(keep.path) }, ...dirs.map((f) => ({ value: f, text: dirOf(f.path) }))], (f) => (choice.folderFrom = f)) : '',
      preview, warn) };
  }

  // ---- confirm dialog -------------------------------------------------------------------------
  // `sure`: the page says it is the same video, so a run without a choice starts at once.
  function openModal(scenes, keepFileId, sure, done, stale) {
    const auto = pickKeeper(scenes);
    const all = scenes.flatMap((scene) => scene.files.map((file) => ({ scene, file })));
    const keeper = all.find((c) => c.file.id === keepFileId);
    const losers = all.filter((c) => c.file.id !== keeper.file.id);
    // The title comes from the name choice.
    const conflicts = findConflicts(keeper.scene, scenes.filter((s) => s.id !== keeper.scene.id)).filter((c) => c.field !== 'title');
    const choices = {};
    let blocked = false;
    const mv = moveUi(keeper.file, losers.map((c) => c.file), scenes, (b) => { blocked = b; refresh(); });

    let close = () => {};
    const log = el('pre', { textContent: '' });
    const review = el('input', { type: 'checkbox' });
    const run = el('button', { className: 'btn btn-danger', textContent: 'Merge and delete the others' });
    // Without anything to choose the run starts at once and combines the metadata as it is.
    const direct = sure && !mv.asks && !conflicts.length;
    let meta = { ready: true, node: '', dispose: () => {} };
    // Performers and studio have their own fields below.
    const asked = conflicts.filter((c) => !['performers', 'studio'].includes(c.field));
    const needReview = asked.length; // picking the file is the choice for a 720p/1080p group
    const refresh = () => { run.disabled = blocked || !meta.ready || (!!needReview && !review.checked); };
    if (!direct) meta = metaUi(scenes, keepFileId, () => refresh());
    refresh();
    review.onchange = refresh;

    const conflictUi = asked.map((c) => {
      choices[c.field] = keeper.scene.id;
      return el('div', {}, el('b', { textContent: `${c.field} differs:` }),
        c.values.map((v) => el('label', {}, el('input', { type: 'radio', name: `dm-${c.field}`, checked: v.scene === keeper.scene.id, onchange: () => (choices[c.field] = v.scene) }), ` scene ${v.scene}: ${String(v.value)}`)));
    });

    run.onclick = async () => {
      run.hidden = true; // a late check of the target name must not allow a second run
      log.textContent = '';
      try {
        const plan = buildPlan(scenes, keeper, losers, conflicts, choices, { ...mv.choice, meta: meta.meta });
        await runPlan(plan, gql, (m) => (log.textContent += m + '\n'), false, streamStatus, window.FileSprites);
        close();
        done();
      } catch (e) {
        log.textContent += `ERROR: ${e.message}\n`;
        if (e.partial) done(); // the merge is done, only the move failed
        else if (e.merged) {
          log.textContent += 'The scenes are merged already. The list is loaded again: start from there.\n';
          stale();
        } else { run.hidden = false; refresh(); } // nothing was merged or deleted, so the run can be repeated
      }
    };

    close = dialog('Merge into the kept file, delete the rest', [
      auto.manual ? el('p', { className: 'dm-manual', textContent: `Check this group: ${auto.manual}.` }) : '',
      mv.node,
      filesSummary([keeper.file, ...losers.map((c) => c.file)]),
      asked.length ? el('div', {}, el('h5', { textContent: 'Values that differ' }), conflictUi) : '',
      meta.node,
      needReview ? el('label', {}, review, ' I checked the choices above') : '',
      el('div', { style: 'margin-top:1rem' }, run, ' ', closeButton(() => close())),
      log], false, () => meta.dispose());
    refresh();
    if (direct) run.onclick();
  }

  // ---- automode -------------------------------------------------------------------------------
  // One run at a time. It lives outside the page, so it goes on when the window or the page closes.
  const auto = { busy: false, scenes: new Set(), text: '', started: () => {}, show: () => {}, finished: () => {} };
  const keepTab = (e) => { e.preventDefault(); e.returnValue = ''; };
  const inAuto = (block) => block.scenes.some((s) => auto.scenes.has(s.id));
  const pickKey = (p) => `${p.keep.file.id}:${p.drop.map((c) => c.file.id).join(',')}`;
  // Looks at the disk again for every file, so an old mark never decides a delete.
  async function freshPicks(blocks) {
    const files = blocks.flatMap((b) => b.files.map((c) => c.file));
    files.forEach((f) => delete f.missing);
    await markMissing(files, new Map(), gql);
    return autoPicks(blocks);
  }

  // A file as name, then folder: the name is what a person compares.
  const autoFile = (f, ...more) => el('div', { className: 'dm-auto-file' }, el('b', { textContent: f.basename }), el('div', { className: 'dm-badge', textContent: [dirOf(f.path), ...more].join(' - ') }));

  function autoTable(picks) {
    const rows = picks.map((p) => {
      const file = p.keep.file;
      const scenes = p.block.scenes.length;
      return el('tr', {},
        el('td', {}, el('a', { href: `/scenes/${p.keep.scene.id}`, target: '_blank', textContent: p.keep.scene.title || `Scene ${p.keep.scene.id}` }),
          el('div', { className: 'dm-badge', textContent: scenes > 1 ? `${scenes} scenes become 1` : '1 scene' })),
        el('td', {}, autoFile(file, `${file.width}x${file.height}`, fmtSize(file.size))),
        el('td', {}, p.drop.map((c) => autoFile(c.file))));
    });
    const region = scrollRegion('Groups that automode resolves', el('table', { className: 'table table-striped dm-files' },
      el('thead', {}, el('tr', {}, ['Scene', 'File that stays', 'Records removed (file is missing)'].map((t) => el('th', { scope: 'col', textContent: t })))),
      el('tbody', {}, rows)));
    region.classList.add('dm-auto-list');
    return region;
  }

  async function openAutoModal(blocks) {
    const status = el('p', { textContent: 'Checking which files exist...' });
    status.setAttribute('role', 'status');
    const summary = el('dl', { className: 'dm-auto-sum' });
    const rows = el('div');
    // The log shows only after an error. While the run is on, the bar and one line say where it is.
    const log = el('pre', { textContent: '' });
    const bar = el('progress', { className: 'dm-progress' });
    bar.setAttribute('aria-label', 'Groups done');
    const tally = el('div');
    const step = el('div', { className: 'dm-badge' });
    const progress = el('div', { hidden: true }, bar, tally, step);
    const run = el('button', { type: 'button', className: 'btn btn-danger', textContent: 'Remove records', disabled: true });
    let close = () => {};
    const hint = el('p', { className: 'dm-manual', hidden: true, textContent: 'This window can be closed: the run goes on, and the other groups stay usable. Do not close or reload the browser tab.' });
    close = dialog('Automode: keep the only file that exists', [status, summary,
      el('div', { style: 'margin:.5rem 0' }, run, ' ', closeButton(() => close())), hint, progress, log, rows], true);
    log.hidden = true;
    let listed;
    try { listed = await freshPicks(blocks); } catch (e) { status.textContent = `Failed to check the files: ${e.message}`; return; }
    if (!listed.length) { status.textContent = 'No group has exactly one file on the disk. There is nothing to do.'; return; }
    const sum = (of) => listed.reduce((n, p) => n + of(p), 0);
    const records = sum((p) => p.drop.length);
    status.textContent = 'In each group below, only one file is still on the disk. No video file gets deleted.';
    summary.replaceChildren(...[
      ['Groups resolved', `${listed.length} of ${blocks.length}`],
      ['Records of missing files removed', records],
      ['Scenes merged into another scene', sum((p) => p.block.scenes.length - 1)],
    ].flatMap(([term, value]) => [el('dt', { textContent: term }), el('dd', { textContent: String(value) })]));
    rows.replaceChildren(autoTable(listed));
    run.textContent = `Remove ${records} ${records === 1 ? 'record' : 'records'}`;
    run.disabled = false;
    run.onclick = async () => {
      run.disabled = true;
      auto.busy = true;
      hint.hidden = false;
      window.addEventListener('beforeunload', keepTab);
      const lines = [];
      const resolved = new Set(); // scene ids of the groups that are done
      const folders = []; // pruned once at the end: one task per group would flood the job queue
      let current = '';
      // The values of a step are for the log. The line under the bar names the step only.
      const write = (m) => { lines.push(m); step.textContent = `${current}: ${m.replace(/\s*[[{].*$/, '')}`; };
      try {
        status.textContent = 'Checking the disk again...';
        const keys = new Set(listed.map(pickKey));
        // Only what the list showed and what is still true now.
        const picks = (await freshPicks(blocks)).filter((p) => keys.has(pickKey(p)));
        status.textContent = 'Removing records...';
        // These groups leave the list now, so nobody works on them by hand meanwhile.
        picks.forEach((p) => p.block.scenes.forEach((s) => auto.scenes.add(s.id)));
        auto.started();
        progress.hidden = false;
        bar.max = picks.length || 1;
        const t0 = Date.now();
        const show = (n) => {
          bar.value = n;
          tally.textContent = `${n} of ${picks.length} groups done${n < picks.length ? etaText(t0, n / picks.length) : ''}`;
          auto.text = `Automode: ${tally.textContent}`;
          auto.show();
        };
        for (const [i, p] of picks.entries()) {
          show(i);
          current = p.keep.file.basename;
          lines.push(`--- ${i + 1} of ${picks.length}: ${p.keep.file.path}`);
          if (p.block.scenes.length > 1) await runPlan(buildPlan(p.block.scenes, p.keep, p.drop, []), gql, write, false, streamStatus, window.FileSprites, folders);
          else await runCleanup(p.keep.scene, p.keep.file.id, gql, write, {}, streamStatus, window.FileSprites, folders);
          p.block.scenes.forEach((s) => resolved.add(s.id));
        }
        show(picks.length);
        step.textContent = '';
        status.textContent = `Finished: ${picks.length} of ${listed.length} groups.`;
        auto.text = `Automode finished: ${picks.length} of ${listed.length} groups.`;
      } catch (e) {
        status.textContent = `Automode stopped: ${e.message}`;
        tally.textContent = tally.textContent.split(',')[0]; // no time left for a run that stopped
        log.textContent = [...lines, `ERROR: ${e.message}`].join('\n');
        log.hidden = false;
        log.scrollTop = log.scrollHeight;
        auto.text = `Automode stopped after ${bar.value} groups: ${e.message}`;
      } finally {
        await pruneFolders(folders, gql, write); // also after a stop: the finished groups left their folders
        auto.busy = false;
        auto.scenes.clear();
        hint.hidden = true;
        window.removeEventListener('beforeunload', keepTab);
        auto.finished(resolved); // what was not done shows up again
      }
    };
  }

  // ---- one scene with several files: keep one, or split ----
  const fmtSize = (b) => (b >= 2 ** 30 ? `${(b / 2 ** 30).toFixed(1)} GiB` : b >= 2 ** 20 ? `${(b / 2 ** 20).toFixed(0)} MiB` : `${Math.round(b / 1024)} KiB`);
  const fmtDur = (s) => `${Math.floor((s || 0) / 60)}:${String(Math.round((s || 0) % 60)).padStart(2, '0')}`;

  function openCleanupModal(scene, keepFileId, sure, done) {
    const keep = scene.files.find((f) => f.id === keepFileId);
    const log = el('pre', { textContent: '' });
    let blocked = false;
    let close = () => {};
    const run = el('button', { className: 'btn btn-danger', textContent: 'Delete the others' });
    let meta = { ready: true, node: '', dispose: () => {} };
    const refresh = () => { run.disabled = blocked || !meta.ready; };
    const mv = moveUi(keep, scene.files.filter((f) => f.id !== keepFileId), [scene], (b) => { blocked = b; refresh(); });
    const direct = sure && !mv.asks;
    if (!direct) meta = metaUi([scene], keepFileId, () => refresh());
    run.onclick = async () => {
      run.hidden = true;
      try {
        await runCleanup(scene, keepFileId, gql, (m) => (log.textContent += m + '\n'), { ...mv.choice, meta: meta.meta }, streamStatus, window.FileSprites);
        close();
        done();
      } catch (e) {
        log.textContent += `ERROR: ${e.message}\n`;
        if (!e.partial) { run.hidden = false; refresh(); }
      }
    };
    close = dialog(`Scene ${scene.id}: keep one file`, [
      mv.node,
      filesSummary([keep, ...scene.files.filter((f) => f.id !== keepFileId)]),
      meta.node,
      el('div', { style: 'margin-top:1rem' }, run, ' ', closeButton(() => close())),
      log], false, () => meta.dispose());
    refresh();
    if (direct) run.onclick();
  }

  function openSplitModal(scene, chosenFiles, done) {
    const log = el('pre', { textContent: '' });
    const run = el('button', { className: 'btn btn-primary', textContent: 'Split into a new scene' });
    let close = () => {};
    run.onclick = async () => {
      run.disabled = true;
      try {
        const newId = await runSplit(scene, chosenFiles.map((f) => f.id), gql, (m) => (log.textContent += m + '\n'));
        close();
        done(`Scene ${scene.id}: split off into scene ${newId}`);
      } catch (e) {
        log.textContent += `ERROR: ${e.message}\n`;
        if (!e.partial) run.disabled = false;
      }
    };
    close = dialog(`Scene ${scene.id}: split off files`, [
      el('h5', { textContent: 'Move to a new scene' }), ...chosenFiles.map((f) => el('div', { textContent: describe({ file: f }) })),
      el('h5', { textContent: `Stay in scene ${scene.id}` }), ...scene.files.filter((f) => !chosenFiles.includes(f)).map((f) => el('div', { textContent: describe({ file: f }) })),
      el('p', { className: 'dm-badge', textContent: 'The new scene has no metadata. Tags, performers and rating stay on the old scene. Nothing is deleted.' }),
      el('div', { style: 'margin-top:1rem' }, run, ' ', closeButton(() => close())),
      log]);
  }

  // ---- sprites ----
  const spriteUrl = (file) => { const h = fingerprint(file, 'oshash'); return h ? `/scene/${h}_sprite.jpg` : null; };

  // A large copy of a small sprite follows the pointer while it is over the small one.
  let zoom;
  let hovered;
  let pointer = { x: 0, y: 0 };
  function placeZoom() {
    const gap = 16;
    const { offsetWidth: w, offsetHeight: h } = zoom;
    const left = pointer.x + gap + w > window.innerWidth ? pointer.x - gap - w : pointer.x + gap;
    zoom.style.left = `${Math.max(0, left)}px`;
    zoom.style.top = `${Math.max(0, Math.min(pointer.y - h / 2, window.innerHeight - h))}px`;
  }
  function hoverZoom(img) {
    img.addEventListener('mouseenter', (e) => {
      // A redraw can remove the small sprite under the pointer, and no mouseleave follows.
      if (!zoom) document.addEventListener('mousemove', () => { if (zoom.isConnected && !hovered?.isConnected) zoom.remove(); });
      zoom ||= el('img', { className: 'dm-zoom', alt: '', onload: () => placeZoom() });
      hovered = img;
      pointer = { x: e.clientX, y: e.clientY };
      zoom.src = img.src;
      document.body.append(zoom);
      placeZoom();
    });
    img.addEventListener('mousemove', (e) => { pointer = { x: e.clientX, y: e.clientY }; if (zoom?.isConnected) placeZoom(); });
    img.addEventListener('mouseleave', () => zoom?.remove());
  }

  // The sprite of one file, or "no sprite" with a button that makes it.
  function spriteCell(scene, file) {
    const url = spriteUrl(file);
    if (!url) return el('span', { textContent: 'no sprite (no oshash)' });
    const box = el('div');
    const load = (src, why) => {
      const img = el('img', { className: 'dm-sprite', src, loading: 'lazy', alt: `Frames of ${file.basename}`, onerror: () => missing(why) });
      hoverZoom(img);
      box.replaceChildren(img);
    };
    function missing(why) {
      const make = el('button', { type: 'button', className: 'btn btn-secondary btn-sm', textContent: 'Generate sprite' });
      make.onclick = async () => {
        make.disabled = true;
        try {
          if (!window.FileSprites) throw new Error('the plugin File Sprites is not active');
          const job = await window.FileSprites.generate({ sceneIds: [scene.id], fileIds: [file.id], overwrite: false });
          await followJob(job.id, make, 'Generating');
          load(`${url}?t=${Date.now()}`, (await job.done) || 'no sprite was made, see Settings, Logs');
        } catch (e) {
          make.disabled = false;
          make.textContent = `Failed: ${e.message}`;
        }
      };
      const reason = el('div', { className: 'dm-manual', textContent: why || '' });
      reason.setAttribute('role', 'status');
      box.replaceChildren(el('div', { textContent: 'no sprite' }), why ? reason : '', make);
    }
    load(url);
    return box;
  }

  function openCompare(block) {
    let close = () => {};
    close = dialog('Compare frames', [
      el('div', { className: 'dm-compare' }, block.files.map(({ scene, file }) => el('figure', {},
        el('figcaption', { textContent: `${file.basename} - scene ${scene.id}, ${fmtDur(file.duration)}` }),
        spriteUrl(file) ? el('img', { src: spriteUrl(file), alt: `Frames of ${file.basename}`, onerror: (e) => e.target.replaceWith('no sprite') }) : 'no sprite'))),
      closeButton(() => close())], true);
  }

  // A wide table scrolls sideways. The region takes the focus, so that the keyboard can scroll it.
  function scrollRegion(label, table) {
    const region = el('div', { className: 'table-responsive', tabIndex: 0 }, table);
    region.setAttribute('role', 'region');
    region.setAttribute('aria-label', label);
    return region;
  }

  // ---- one block ----
  const SPLIT_ABOVE = 4; // bits of the phash, as the "picture differs" check
  // Left to right as a person works: is it the same video, which file is better, why, and the buttons.
  const HEADS = ['Sprite', 'File', 'Duration', 'Phash', 'Oshash', 'Resolution', 'Frame rate', 'Bit rate', 'File size', 'Codec', 'Reason', 'Actions'];

  function blockNode(block, actions) {
    const files = block.files.map((c) => c.file);
    const rating = verdict(files);
    const auto = pickKeeper(block.scenes);
    const suggestedId = rating.suggest && !auto.manual ? auto.keeper.file.id : null;
    const reference = files.find((f) => f.id === suggestedId) || files[0];
    const nameDiffs = nameDifferences(files.map((f) => f.basename));
    const rows = block.files.map(({ scene, file }, index) => {
      const suggested = file.id === suggestedId;
      const keep = el('button', { type: 'button', className: `btn ${suggested ? 'btn-success' : 'btn-secondary'} dm-keep`, textContent: 'Keep' });
      keep.dataset.dmKeep = file.id;
      if (file.missing) { keep.disabled = true; keep.title = 'This file is not on the disk'; }
      const sure = rating.suggest && !auto.manual;
      keep.onclick = () => (block.scenes.length > 1 ? openModal(block.scenes, file.id, sure, () => actions.resolved(block), () => actions.reload('A merge was done, but not the whole run. Check that video.')) : openCleanupModal(scene, file.id, sure, () => actions.resolved(block)));
      // Split is for a file that shows another picture. It needs a second file that stays in the scene.
      const differs = !file.missing && file !== reference && phashDistance(fingerprint(file, 'phash'), fingerprint(reference, 'phash')) > SPLIT_ABOVE;
      const canSplit = scene.files.length > 1;
      const split = el('button', { type: 'button', className: `btn ${differs && canSplit ? 'btn-success' : 'btn-outline-light'} dm-split`, textContent: 'Split...', disabled: !canSplit, title: canSplit ? 'Move this file into a new scene' : 'The only file of its scene' });
      split.onclick = () => openSplitModal(scene, [file], actions.reload);
      const reason = file.missing ? 'not on the disk' : suggested ? `keep: ${auto.trail.join(', ') || 'suggested'}` : differs && canSplit ? 'split: the picture differs' : '';
      const cells = [
        spriteCell(scene, file),
        el('div', { className: 'dm-name' }, el('div', {}, el('a', { href: `/scenes/${scene.id}` }, paint(file.basename, diffMarks(nameDiffs[index]))), file.missing ? missingPill() : ''), el('div', { className: 'scene-path', textContent: file.path }),
          el('div', {}, 'Scene: ', el('a', { href: `/scenes/${scene.id}`, textContent: scene.title || `${scene.id} (no title)` }))),
        fmtDur(file.duration),
        phashCell(file, reference),
        oshashCell(file, files),
        el('span', {}, `${file.width}x${file.height}`, resolutionPill(file)),
        fpsCell(file),
        el('span', {}, `${((file.bit_rate || 0) / 1e6).toFixed(2)} mbps`, bandPill(file)),
        fmtSize(file.size),
        codecCell(file),
        el('div', { className: 'dm-reason', textContent: reason }),
        el('div', { className: 'dm-actions' }, keep, split),
      ];
      return el('tr', { className: file.missing ? 'dm-gone' : '' }, cells.map((c) => el('td', {}, c)));
    });

    const title = block.scenes.find((s) => s.title)?.title || files[0].basename;
    const mark = rating.suggest ? 'dm-band-ok' : 'dm-band-very-low';
    return el('section', { className: 'dm-block' },
      el('div', { className: 'dm-head' },
        el('h2', { textContent: title }),
        el('span', { className: `dm-band dm-verdict ${mark}`, textContent: rating.label }),
        el('span', { textContent: `${block.scenes.length} ${block.scenes.length === 1 ? 'scene' : 'scenes'}, ${files.length} files, ${fmtSize(totalSize(block.scenes))}` })),
      auto.manual ? el('div', { className: 'dm-badge dm-manual', textContent: `no suggestion: ${auto.manual}` }) : '',
      scrollRegion(`Files of ${title}`, el('table', { className: 'table table-striped dm-files' },
        el('thead', {}, el('tr', {}, HEADS.map((t) => el('th', { scope: 'col', textContent: t })))),
        el('tbody', {}, rows))),
      el('button', { type: 'button', className: 'btn btn-secondary btn-sm', textContent: 'Compare frames', onclick: () => openCompare(block) }));
  }

  // ---- the page ----
  const ACCURACY = [[0, 'Exact'], [4, 'High'], [8, 'Medium'], [10, 'Low']];
  const LENGTH = [[-1, 'Any'], [0, '0 s'], [1, '1 s'], [5, '5 s'], [10, '10 s']];
  const SIZES = [10, 20, 30, 40, 50, 100, 150, 200, 250, 500, 750, 1000, 1250, 1500];

  function mount(root) {
    const params = pageParams(location.search);
    let blocks = [];
    let seq = 0;
    let alive = true;
    const status = el('p', { textContent: '' });
    status.setAttribute('role', 'status');
    const note = el('p');
    const phash = el('div');
    const list = el('div');
    const pager = el('div', { className: 'dm-pager' });
    const autoLine = el('p', { className: 'dm-badge' });
    const autoButton = el('button', { type: 'button', className: 'btn btn-primary', textContent: 'Automode...', onclick: () => openAutoModal(blocks.filter((b) => !inAuto(b))) });

    const saveUrl = () => history.replaceState(history.state, '', `${location.pathname}?${new URLSearchParams(params)}`);
    const select = (label, key, options, reload) => {
      const input = el('select', { className: 'form-control', onchange: () => {
        params[key] = Number(input.value);
        params.page = 1;
        saveUrl();
        if (reload) load(); else draw();
      } }, options.map(([value, text]) => el('option', { value, textContent: text })));
      input.value = params[key];
      return el('label', {}, label, input);
    };

    function draw() {
      const open = blocks.filter((b) => !inAuto(b));
      autoButton.disabled = auto.busy;
      autoLine.textContent = auto.text;
      params.page = clampPage(params.page, open.length, params.size);
      const pages = Math.max(1, Math.ceil(open.length / params.size));
      const shown = open.slice((params.page - 1) * params.size, params.page * params.size);
      status.textContent = open.length ? `${open.length} ${open.length === 1 ? 'group' : 'groups'}, largest first` : 'No duplicates with these settings.';
      list.replaceChildren(...shown.map((b) => blockNode(b, actions)));
      const turn = (step, text) => el('button', { type: 'button', className: 'btn btn-secondary btn-sm', textContent: text, disabled: params.page + step < 1 || params.page + step > pages, onclick: () => { params.page += step; saveUrl(); draw(); window.scrollTo(0, 0); } });
      pager.replaceChildren(...(pages > 1 ? [turn(-1, 'Previous page'), el('span', { textContent: `Page ${params.page} of ${pages}` }), turn(1, 'Next page')] : []));
      // A file that is gone gets its mark when the check of the disk answers.
      markMissing(shown.flatMap((b) => b.files.map((c) => c.file)), checked, gql)
        .then((found) => { if (found && alive) draw(); })
        .catch((e) => { note.textContent = `Failed to check which files exist: ${e.message}`; });
    }

    async function load() {
      const mine = ++seq; // an answer for an older setting is ignored
      status.textContent = 'Searching for duplicates...';
      checked.clear(); // a file can be gone or back since the last search
      list.replaceChildren();
      pager.replaceChildren();
      try {
        const [found, multi] = await Promise.all([gql(Q.duplicates, { distance: params.distance, duration: params.durationDiff }), gql(Q.multi)]);
        if (mine !== seq || !alive) return;
        // Both queries can return the same scene: one object for each id.
        const byId = new Map([...found.findDuplicateScenes.flat(), ...multi.findScenes.scenes].map((s) => [s.id, s]));
        const one = (s) => byId.get(s.id);
        blocks = buildBlocks(found.findDuplicateScenes.map((g) => g.map(one)), multi.findScenes.scenes.map(one)).filter((b) => b.files.length > 1);
        draw();
      } catch (e) {
        if (mine === seq) status.textContent = `Failed to read the duplicates: ${e.message}`;
      }
    }

    const actions = {
      resolved: (block) => { blocks = blocks.filter((b) => b !== block); note.textContent = ''; draw(); saveUrl(); },
      reload: (text) => { note.textContent = text || ''; load(); },
    };

    // A run that started before this page opened reports here too.
    auto.started = () => { if (alive) draw(); };
    auto.show = () => { if (alive) autoLine.textContent = auto.text; };
    auto.finished = (resolved) => {
      if (!alive) return;
      blocks = blocks.filter((b) => !b.scenes.some((s) => resolved.has(s.id)));
      draw();
    };

    async function drawPhashButton() {
      const { count } = (await gql(Q.noPhash)).findScenes;
      if (!count || !alive) return;
      const button = el('button', { type: 'button', className: 'btn btn-primary btn-sm', textContent: 'Generate phashes' });
      button.onclick = async () => {
        button.disabled = true;
        try {
          await followJob((await gql(Q.phash)).metadataGenerate, button, 'Generating phashes');
          button.textContent = 'Finished - search again';
          button.onclick = () => { phash.replaceChildren(); load(); };
        } catch (e) {
          button.textContent = `Failed: ${e.message}`;
        }
        button.disabled = false;
      };
      phash.replaceChildren(el('p', {}, `Missing phashes for ${count} ${count === 1 ? 'scene' : 'scenes'}. `, button));
    }

    const page = el('div', { className: 'dm-page' },
      el('h1', { textContent: 'Duplicates' }),
      el('div', { className: 'dm-controls' },
        select('Accuracy', 'distance', ACCURACY, true),
        select('Length difference', 'durationDiff', LENGTH, true),
        autoButton),
      autoLine, phash, note,
      el('div', { className: 'dm-listhead' }, status, select('Groups for each page', 'size', SIZES.map((n) => [n, String(n)]), false)),
      list, pager);
    page.setAttribute('role', 'main'); // Stash has no main landmark
    root.replaceChildren(page);
    load();
    drawPhashButton().catch((e) => console.error('duplicate-merger', e));
    return () => { alive = false; };
  }

  // The plugin API has no hook for the settings page, so the button goes into its "Scene Tools" card by DOM.
  function addToolButton() {
    const h1 = [...document.querySelectorAll('.setting-section > h1')].find((h) => h.textContent.trim() === 'Scene Tools');
    const card = h1?.parentElement.querySelector('.card');
    if (!card || card.querySelector('[data-dm-link]')) return;
    const row = el('div', { className: 'setting' }, el('div', {}, el('h3', {}, el('a', { href: PAGE_PATH }, el('button', { type: 'button', className: 'btn btn-primary', textContent: 'Duplicates' })))), el('div'));
    row.dataset.dmLink = '1';
    card.append(row);
  }
  new MutationObserver(addToolButton).observe(document.body, { childList: true, subtree: true });

  let dispose = null;
  const setRef = (node) => {
    if (node) dispose = mount(node);
    else { dispose?.(); dispose = null; }
  };
  const Page = () => {
    const { React, ReactDOM } = window.PluginApi;
    const [portals, set] = React.useState([]);
    React.useEffect(() => { setPortals = set; return () => { setPortals = null; }; }, []);
    return React.createElement(React.Fragment, null,
      React.createElement('div', { key: 'page', ref: setRef }),
      portals.map((p) => ReactDOM.createPortal(p.element, p.node, p.key)));
  };
  window.PluginApi.register.route(PAGE_PATH, Page);
})();
