// Adds "Keep this" to the rows of Stash's native Scene Duplicate Checker. The page is not patchable,
// so this injects into its DOM. Mutations go through fetch, so the page never refetches its list:
// resolved groups are hidden instead.
(function () {
  'use strict';

  const { pickKeeper, findConflicts, bitrateBand, bandWithoutCodec, bitrateRatio, fileSimilarity, totalSize, sortBySize } = window.DupRank;
  const { Q, buildPlan, runPlan, runCleanup, runSplit, moveInput, targetTaken } = window.DupPlan;
  const ROOT = '#scene-duplicate-checker';
  const cache = new Map(); // scene id -> scene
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

  // The native table pages through the list that Stash returns, so a sort of the rows would only sort one
  // page. The list is sorted here instead, in the answer to the query: the groups with the most bytes first.
  const nativeFetch = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const res = await nativeFetch(input, init);
    if (typeof init?.body !== 'string' || !init.body.includes('"operationName":"FindDuplicateScenes"')) return res;
    try {
      const json = await res.clone().json();
      if (!Array.isArray(json?.data?.findDuplicateScenes)) return res;
      json.data.findDuplicateScenes = sortBySize(json.data.findDuplicateScenes, totalSize);
      const headers = new Headers(res.headers);
      headers.delete('content-length');
      headers.delete('content-encoding');
      return new Response(JSON.stringify(json), { status: res.status, statusText: res.statusText, headers });
    } catch {
      return res; // an unsorted list is better than none
    }
  };

  document.head.append(el('style', { textContent: `
    [data-dm-done] { display: none; }
    .dm-keep { white-space: normal; }
    .dm-multi { margin-top: 2rem; }
    .dm-scene { margin-bottom: 1.5rem; }
    .dm-files td, .dm-files th { text-align: left; vertical-align: top; }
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
    .dm-modal { background: #30404d; color: #fff; max-width: 900px; margin: 4vh auto; padding: 1.5rem; border-radius: 6px; }
    .dm-modal h5 { margin-top: 1rem; }
    .dm-modal pre { background: #1b2a35; padding: .5rem; max-height: 14rem; overflow: auto; white-space: pre-wrap; }
    .dm-modal .dm-del { color: #ff8a8a; }
    .dm-modal .dm-manual { color: #f0ad4e; }
    .dm-modal label { display: block; }
    .dm-opts { margin: .25rem 0 .75rem; }
    .dm-opts label { display: flex; gap: .6rem; align-items: baseline; margin: 0; padding: .2rem .5rem; border-radius: 3px; cursor: pointer; font-family: SFMono-Regular, Menlo, Consolas, monospace; word-break: break-all; }
    .dm-opts label:hover { background: rgba(255, 255, 255, .08); }
    .dm-opts label.dm-opt-sel { background: rgba(19, 124, 189, .4); }
    .dm-opt-title { margin-top: .5rem; }
  ` }));

  // Rating of the bitrate against the lean limit of the resolution and the codec. The text is
  // always shown, so the colour is never the only signal.
  function bandPill(f) {
    const band = bitrateBand(f);
    if (!band) return '';
    const plain = bandWithoutCodec(f);
    const title = `Bitrate rating: ${bitrateRatio(f).toFixed(1)}x the lean limit of this resolution, after the codec factor and the frame rate (the limit is for 30 fps)`;
    return el('span', { className: `dm-band dm-band-${band.replace(' ', '-')}`, textContent: plain ? `${band}, due to codec` : band, title: plain ? `${title}. Without the codec factor (${f.video_codec} needs more bits than hevc) it would rate "${plain}".` : title });
  }

  // The phash and the oshash of a file, coloured by how alike the other files of the scene are.
  // The colours are those of the bitrate bands: green same, light blue close, pale amber similar, amber differs.
  const SIM_CLASS = { same: 'ok', close: 'high', similar: 'low', differs: 'very-low' };
  function phashCell(sim) {
    if (!sim.phash) return '-';
    const text = sim.distance === null ? sim.phash : `${sim.phash} (${sim.distance})`;
    if (!sim.band) return el('span', { className: 'dm-fp', textContent: text });
    return el('span', { className: `dm-band dm-fp dm-band-${SIM_CLASS[sim.band]}`, textContent: text, title: `The nearest other file of this scene differs by ${sim.distance} of 64 bits (${sim.band})` });
  }
  function oshashCell(sim) {
    if (!sim.oshash) return '-';
    return el('span', { className: `dm-fp${sim.sameOshash ? ' dm-band dm-band-ok' : ''}`, textContent: sim.oshash, title: sim.sameOshash ? 'Another file of this scene has the same oshash (same size, same first and last 64 KiB): almost certainly a byte-identical copy, but the middle of the files is not compared' : 'No other file of this scene has this oshash' });
  }

  // ---- files that are gone from the disk -------------------------------------------------------
  // Stash does not say whether a file exists. A scene streams its primary file, and the stream answers
  // 404 when that file is gone. Other files of a scene cannot be probed, so they count as present.
  const probed = new Map(); // scene id -> 'ok' | 'missing' | 'unknown'
  const PROBES = 6;
  async function streamStatus(scene) {
    try {
      const res = await fetch(scene.paths.stream, { headers: { Range: 'bytes=0-0' } });
      res.body?.cancel();
      return res.status === 404 ? 'missing' : res.ok ? 'ok' : 'unknown'; // an error is not proof that the file is gone
    } catch { return 'unknown'; }
  }
  async function probeScene(scene) {
    if (probed.has(scene.id)) return probed.get(scene.id);
    const status = await streamStatus(scene);
    probed.set(scene.id, status);
    if (status === 'missing' && scene.files[0]) scene.files[0].missing = true;
    return status;
  }
  async function probeMany(scenes, onMissing = () => {}) {
    const queue = scenes.filter((s) => s.paths?.stream && s.files.length);
    await Promise.all(Array.from({ length: Math.min(PROBES, queue.length) }, async () => {
      for (let scene; (scene = queue.shift());) if ((await probeScene(scene)) === 'missing') onMissing(scene);
    }));
  }
  const missingPill = (name) => el('span', { className: 'dm-band dm-band-very-low', textContent: name ? `file missing: ${name}` : 'file missing', title: 'The stream of this file answers 404: Stash lists it, but it is not on the disk. It cannot be kept.' });

  // ---- read the groups from the page ----------------------------------------------------------
  function readGroups() {
    const groups = [];
    let cur = null;
    document.querySelectorAll(`${ROOT} table:not(.dm-files) tbody tr:not(.dm-extra)`).forEach((tr) => {
      const m = tr.querySelector('a[href^="/scenes/"]')?.getAttribute('href').match(/\/scenes\/(\d+)/);
      if (!m) { cur = null; return; }
      if (!cur || tr.classList.contains('duplicate-group')) groups.push((cur = { rows: [], ids: [] }));
      cur.rows.push(tr);
      cur.ids.push(m[1]);
    });
    return groups;
  }

  async function load(ids) {
    const need = [...new Set(ids)].filter((id) => !cache.has(id)); // one scene can sit in two groups
    if (!need.length) return;
    const data = await gql(Q.scenes, { ids: need });
    data.findScenes.scenes.forEach((s) => cache.set(s.id, s));
  }

  const describe = (c) => {
    const f = c.file;
    return `${f.path} - ${f.width}x${f.height}, ${Math.round(f.frame_rate || 0)} fps, ${Math.round((f.bit_rate || 0) / 1000)} kb/s, ${(f.size / 1e6).toFixed(0)} MB`;
  };

  // A row for a further file of a scene, with the same columns as the native table.
  function fileRow(sceneId, f, keep) {
    const cell = (...kids) => el('td', {}, ...kids);
    return el('tr', { className: 'dm-extra' },
      cell(), cell(),
      cell(el('a', { href: `/scenes/${sceneId}`, textContent: f.basename }), el('div', {}, el('small', { textContent: f.path }))),
      cell(), cell(fmtDur(f.duration)), cell(fmtSize(f.size)), cell(`${f.width}x${f.height}`),
      cell(`${((f.bit_rate || 0) / 1e6).toFixed(2)} mbps`, bandPill(f)), cell(f.video_codec || ''), cell(keep));
  }

  // ---- annotate -------------------------------------------------------------------------------
  let busy = false;
  const fmtEta = (s) => (s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min` : s >= 60 ? `${Math.round(s / 60)} min` : `${Math.round(s)} s`);

  // Puts a button next to the native "Missing phashes" warning.
  function ensurePhashButton() {
    const warn = [...document.querySelectorAll(`${ROOT} p.lead`)].find((p) => /phash/i.test(p.textContent));
    if (!warn || warn.querySelector('.dm-phash')) return;
    const btn = el('button', { className: 'btn btn-primary btn-sm dm-phash ml-3', textContent: 'Generate phashes' });
    btn.onclick = async () => {
      btn.disabled = true;
      try {
        const id = String((await gql(Q.phash)).metadataGenerate);
        const t0 = Date.now();
        for (;;) {
          const job = ((await gql(Q.jobs)).jobQueue || []).find((j) => j.id === id);
          if (!job) break; // a finished job leaves the queue
          const p = job.progress || 0;
          const eta = p > 0.01 ? `, about ${fmtEta(((Date.now() - t0) * (1 - p)) / p / 1000)} left` : '';
          btn.textContent = `Generating phashes... ${Math.round(p * 100)}%${eta}`;
          await new Promise((r) => setTimeout(r, 1500));
        }
        btn.textContent = 'Finished - reload this page';
        btn.disabled = false;
        btn.onclick = () => location.reload();
      } catch (e) {
        btn.textContent = `Failed: ${e.message}`;
        btn.disabled = false;
      }
    };
    warn.append(btn);
  }

  async function annotate() {
    ensureMulti();
    ensurePhashButton();
    if (busy || !document.querySelector(ROOT)) return;
    busy = true;
    try {
      const groups = readGroups().filter((g) => g.rows.some((r) => !r.dataset.dm));
      await load(groups.flatMap((g) => g.ids));
      await probeMany(groups.flatMap((g) => g.ids.map((id) => cache.get(id)).filter(Boolean)));
      for (const g of groups) {
        const scenes = g.ids.map((id) => cache.get(id)).filter(Boolean);
        if (scenes.length < 2 || scenes.some((s) => !s.files.length)) continue;
        const auto = pickKeeper(scenes);
        g.rows.forEach((tr, i) => {
          tr.dataset.dm = '1';
          const id = g.ids[i];
          const ops = tr.querySelector('td:last-child');
          if (!ops || ops.querySelector('[data-dm-keep]')) return;
          const files = cache.get(id)?.files || [];
          if (files[0] && tr.children[7]) tr.children[7].append(bandPill(files[0])); // the Bit Rate column
          if (files[0]?.missing) tr.children[2]?.append(missingPill(files.length > 1 ? files[0].basename : '')); // the Details column; a scene with several files names the file
          const keepButton = (file) => {
            const isSuggested = !auto.manual && auto.keeper.file.id === file.id;
            const label = isSuggested ? `Keep (${auto.trail.join(', ') || 'suggested'})` : 'Keep this';
            const b = el('button', { className: `btn ${isSuggested ? 'btn-success' : 'btn-secondary'} edit-button dm-keep`, textContent: label, onclick: () => openModal(g, scenes, file.id) });
            b.dataset.dmKeep = file.id;
            if (file.missing) { b.disabled = true; b.title = 'This file is not on the disk'; }
            return b;
          };
          ops.append(keepButton(files[0]));
          if (auto.manual && i === 0) ops.append(el('span', { className: 'dm-badge dm-manual', textContent: `no suggestion: ${auto.manual}` }));
          // The native row shows only the primary file. The other files of the scene get a row each.
          let after = tr;
          files.slice(1).forEach((f) => {
            const extra = fileRow(id, f, keepButton(f));
            after.after(extra);
            after = extra;
            g.rows.push(extra); // so a finished run hides it with its group
          });
        });
      }
    } catch (e) {
      console.error('duplicate-merger', e);
    } finally {
      busy = false;
    }
  }

  // ---- name and folder of the kept file: both can come from any other file of the group ---------
  const dirOf = (p) => p.slice(0, p.lastIndexOf('/'));
  const stemOf = (b) => b.replace(/\.[^.]*$/, '');
  // `setBlocked(true)` is called when a file of Stash already has the path where the kept file would end up.
  function moveUi(keep, others, setBlocked) {
    const choice = {};
    const keepExt = keep.basename.slice(stemOf(keep.basename).length);
    const distinct = (key) => [...new Map(others.map((f) => [key(f), f])).values()];
    const names = distinct((f) => stemOf(f.basename)).filter((f) => stemOf(f.basename) !== stemOf(keep.basename));
    const dirs = distinct((f) => dirOf(f.path)).filter((f) => dirOf(f.path) !== dirOf(keep.path));
    if (!names.length && !dirs.length) return { node: '', choice };
    const preview = el('div', { className: 'dm-badge' });
    const warn = el('div', { className: 'dm-manual' });
    let checks = 0;
    const show = () => {
      const m = moveInput(keep, choice.nameFrom, choice.folderFrom);
      preview.textContent = `The kept file ends up at ${m ? `${m.destination_folder}/${m.destination_basename || keep.basename}` : keep.path}`;
      const seq = ++checks; // an answer for an older choice is ignored
      targetTaken(keep, m, others.map((f) => f.id), gql).then((path) => {
        if (seq !== checks) return;
        warn.textContent = path ? `A file already has this name: ${path}. Choose another name or folder.` : '';
        setBlocked(!!path);
      }).catch((e) => console.error('duplicate-merger: the check of the target name failed', e)); // the run checks again before it writes
    };
    // All options show below each other. The first is the kept file as it is and is selected at the start.
    let uid = 0;
    const pick = (label, stay, opts, text, field) => {
      const group = `dm-${field}-${++uid}`;
      const rows = [{ value: undefined, text: stay }, ...opts.map((f) => ({ value: f, text: text(f) }))];
      const list = el('div', { className: 'dm-opts' });
      list.setAttribute('role', 'radiogroup');
      list.setAttribute('aria-label', label);
      const labels = rows.map((r, i) => {
        const input = el('input', { type: 'radio', name: group, checked: i === 0, onchange: () => { choice[field] = r.value; labels.forEach((l, j) => l.classList.toggle('dm-opt-sel', j === i)); show(); } });
        return el('label', { className: i === 0 ? 'dm-opt-sel' : '' }, input, el('span', { textContent: r.text }));
      });
      labels.forEach((l) => list.append(l));
      return el('div', {}, el('div', { className: 'dm-opt-title', textContent: label }), list);
    };
    show();
    return { choice, node: el('div', {}, el('h5', { textContent: 'Name and folder of the kept file' }),
      // The first option is the kept file as it is. The others show the value the file would get.
      names.length ? pick('Name', keep.basename, names, (f) => stemOf(f.basename) + keepExt, 'nameFrom') : '',
      dirs.length ? pick('Folder', dirOf(keep.path), dirs, (f) => dirOf(f.path), 'folderFrom') : '',
      preview, warn) };
  }

  // Hides a resolved group. The native table puts a separator row between groups, so a separator stays
  // only where a visible group lies before and after it, and only the first one of a run.
  function hideGroup(group) {
    group.rows.forEach((tr) => (tr.dataset.dmDone = '1'));
    let pending = null;
    let seenGroup = false;
    for (const tr of group.rows[0].parentElement.children) {
      if (tr.classList.contains('separator')) {
        tr.dataset.dmDone = '1';
        pending ||= tr;
      } else if (!tr.dataset.dmDone) {
        if (seenGroup && pending) delete pending.dataset.dmDone;
        seenGroup = true;
        pending = null;
      }
    }
  }

  // ---- confirm dialog -------------------------------------------------------------------------
  function openModal(group, scenes, keepFileId) {
    const auto = pickKeeper(scenes);
    const all = scenes.flatMap((scene) => scene.files.map((file) => ({ scene, file })));
    const keeper = all.find((c) => c.file.id === keepFileId);
    const losers = all.filter((c) => c.file.id !== keeper.file.id);
    const conflicts = findConflicts(keeper.scene, scenes.filter((s) => s.id !== keeper.scene.id));
    const choices = {};
    let blocked = false;
    const mv = moveUi(keeper.file, losers.map((c) => c.file), (b) => { blocked = b; refresh(); });

    const close = () => overlay.remove();
    const log = el('pre', { textContent: '' });
    const review = el('input', { type: 'checkbox' });
    const run = el('button', { className: 'btn btn-danger', textContent: 'Merge and delete the others' });
    const needReview = conflicts.length; // picking the file is the choice for a 720p/1080p group
    const refresh = () => { run.disabled = blocked || (!!needReview && !review.checked); };
    refresh();
    review.onchange = refresh;

    const conflictUi = conflicts.map((c) => {
      if (c.field === 'performers') return el('div', {}, el('b', { textContent: 'performers differ - all of them are kept: ' }), c.values.map((v) => `scene ${v.scene}: ${v.value}; `).join(''));
      choices[c.field] = keeper.scene.id;
      return el('div', {}, el('b', { textContent: `${c.field} differs:` }),
        c.values.map((v) => el('label', {}, el('input', { type: 'radio', name: `dm-${c.field}`, checked: v.scene === keeper.scene.id, onchange: () => (choices[c.field] = v.scene) }), ` scene ${v.scene}: ${String(v.value)}`)));
    });

    run.onclick = async () => {
      run.disabled = true;
      log.textContent = '';
      try {
        const plan = buildPlan(scenes, keeper, losers, conflicts, choices, mv.choice);
        await runPlan(plan, gql, (m) => (log.textContent += m + '\n'), false, streamStatus);
        hideGroup(group);
        scenes.forEach((s) => cache.delete(s.id));
        close();
      } catch (e) {
        log.textContent += `ERROR: ${e.message}\n`;
        if (e.partial) hideGroup(group); // the merge is done, only the move failed
        else refresh(); // a failed run stopped before any delete, so it can be retried
      }
    };

    const overlay = el('div', { className: 'dm-overlay' }, el('div', { className: 'dm-modal' },
      el('h4', { textContent: 'Merge into the kept file, delete the rest' }),
      auto.manual ? el('p', { className: 'dm-manual', textContent: `Check this group: ${auto.manual}.` }) : '',
      el('h5', { textContent: 'Keep' }), el('div', { textContent: describe(keeper) }),
      el('h5', { textContent: 'Delete' }), losers.map((c) => el('div', { className: 'dm-del', textContent: describe(c) })),
      conflicts.length ? [el('h5', { textContent: 'Values that differ' }), conflictUi] : '',
      mv.node,
      needReview ? el('label', {}, review, ' I checked the choices above') : '',
      el('div', { style: 'margin-top:1rem' }, run, ' ', el('button', { className: 'btn btn-secondary', textContent: 'Close', onclick: close })),
      log));
    document.body.append(overlay);
  }

  // ---- scenes that already hold several files: a section below the native table --------------------
  const fmtSize = (b) => (b >= 2 ** 30 ? `${(b / 2 ** 30).toFixed(1)} GiB` : b >= 2 ** 20 ? `${(b / 2 ** 20).toFixed(0)} MiB` : `${Math.round(b / 1024)} KiB`);
  const fmtDur = (s) => `${Math.floor((s || 0) / 60)}:${String(Math.round((s || 0) % 60)).padStart(2, '0')}`;

  function openCleanupModal(scene, keepFileId) {
    const keep = scene.files.find((f) => f.id === keepFileId);
    const log = el('pre', { textContent: '' });
    let blocked = false;
    const mv = moveUi(keep, scene.files.filter((f) => f.id !== keepFileId), (b) => { blocked = b; run.disabled = b; });
    const run = el('button', { className: 'btn btn-danger', textContent: 'Delete the others' });
    run.onclick = async () => {
      run.disabled = true;
      try {
        await runCleanup(scene, keepFileId, gql, (m) => (log.textContent += m + '\n'), mv.choice, streamStatus);
        cache.delete(scene.id);
        document.querySelector(`[data-dm-scene="${scene.id}"]`)?.remove();
        overlay.remove();
      } catch (e) {
        log.textContent += `ERROR: ${e.message}\n`;
        if (!e.partial) run.disabled = blocked;
      }
    };
    const overlay = el('div', { className: 'dm-overlay' }, el('div', { className: 'dm-modal' },
      el('h4', { textContent: `Scene ${scene.id}: keep one file` }),
      el('h5', { textContent: 'Keep' }), el('div', { textContent: describe({ file: keep }) }),
      el('h5', { textContent: 'Delete' }), scene.files.filter((f) => f.id !== keepFileId).map((f) => el('div', { className: 'dm-del', textContent: describe({ file: f }) })),
      mv.node,
      el('div', { style: 'margin-top:1rem' }, run, ' ', el('button', { className: 'btn btn-secondary', textContent: 'Close', onclick: () => overlay.remove() })),
      log));
    document.body.append(overlay);
  }

  function openSplitModal(scene, chosenFiles, block) {
    const log = el('pre', { textContent: '' });
    const run = el('button', { className: 'btn btn-primary', textContent: 'Split into a new scene' });
    run.onclick = async () => {
      run.disabled = true;
      try {
        const newId = await runSplit(scene, chosenFiles.map((f) => f.id), gql, (m) => (log.textContent += m + '\n'));
        cache.delete(scene.id);
        const fresh = (await gql(Q.scenes, { ids: [scene.id] })).findScenes.scenes[0];
        const next = fresh.files.length > 1 ? sceneBlock(fresh) : el('div', { className: 'dm-scene' });
        next.prepend(el('div', { className: 'dm-badge' }, `Scene ${scene.id}: split off into `, el('a', { href: `/scenes/${newId}`, textContent: `scene ${newId}` })));
        block.replaceWith(next);
        overlay.remove();
      } catch (e) {
        log.textContent += `ERROR: ${e.message}\n`;
        if (!e.partial) run.disabled = false;
      }
    };
    const overlay = el('div', { className: 'dm-overlay' }, el('div', { className: 'dm-modal' },
      el('h4', { textContent: `Scene ${scene.id}: split off files` }),
      el('h5', { textContent: 'Move to a new scene' }), chosenFiles.map((f) => el('div', { textContent: describe({ file: f }) })),
      el('h5', { textContent: `Stay in scene ${scene.id}` }), scene.files.filter((f) => !chosenFiles.includes(f)).map((f) => el('div', { textContent: describe({ file: f }) })),
      el('p', { className: 'dm-badge', textContent: 'The new scene has no metadata. Tags, performers and rating stay on the old scene. Nothing is deleted.' }),
      el('div', { style: 'margin-top:1rem' }, run, ' ', el('button', { className: 'btn btn-secondary', textContent: 'Close', onclick: () => overlay.remove() })),
      log));
    document.body.append(overlay);
  }

  function sceneBlock(scene) {
    const auto = pickKeeper([scene]);
    const suggestedId = auto.manual ? null : auto.keeper.file.id;
    const boxes = new Map(); // file id -> checkbox: the files to split off
    const splitBtn = el('button', { className: 'btn btn-secondary btn-sm', textContent: 'Split', disabled: true, title: 'Move the chosen files into a new scene' });
    const chosen = () => scene.files.filter((f) => boxes.get(f.id).checked);
    const refreshSplit = () => { splitBtn.disabled = !chosen().length || chosen().length >= scene.files.length; };
    const sims = fileSimilarity(scene.files);
    const rows = scene.files.map((f, i) => {
      const isSuggested = f.id === suggestedId;
      const box = el('input', { type: 'checkbox', title: 'Choose to split off', onchange: refreshSplit });
      boxes.set(f.id, box);
      return el('tr', {},
        el('td', {}, box),
        i === 0 ? el('td', { rowSpan: scene.files.length }, scene.paths?.sprite ? el('img', { src: scene.paths.sprite, width: 100, loading: 'lazy', alt: '' }) : '') : '',
        el('td', { className: 'text-left' }, el('p', {}, el('a', { href: `/scenes/${scene.id}`, textContent: f.basename }), f.missing ? missingPill() : ''), el('p', { className: 'scene-path', textContent: f.path })),
        el('td', { textContent: fmtDur(f.duration) }),
        el('td', { textContent: fmtSize(f.size) }),
        el('td', { textContent: `${f.width}x${f.height}` }),
        el('td', { textContent: `${Math.round(f.frame_rate || 0)} fps` }),
        el('td', {}, `${((f.bit_rate || 0) / 1e6).toFixed(2)} mbps`, bandPill(f)),
        el('td', { textContent: f.video_codec || '' }),
        el('td', {}, phashCell(sims[i])),
        el('td', {}, oshashCell(sims[i])),
        el('td', {}, el('button', { className: `btn ${isSuggested ? 'btn-success' : 'btn-secondary'} edit-button dm-keep`, textContent: isSuggested ? `Keep (${auto.trail.join(', ') || 'suggested'})` : 'Keep this', disabled: !!f.missing, title: f.missing ? 'This file is not on the disk' : '', onclick: () => openCleanupModal(scene, f.id) })));
    });
    const th = (t) => el('th', { textContent: t });
    const block = el('div', { className: 'dm-scene' },
      el('h6', {}, el('a', { href: `/scenes/${scene.id}`, textContent: scene.title || `Scene ${scene.id}` })),
      auto.manual ? el('div', { className: 'dm-badge dm-manual', textContent: `no suggestion: ${auto.manual}` }) : '',
      el('table', { className: 'table table-striped dm-files' },
        el('thead', {}, el('tr', {}, th(''), th(''), th('Details'), th('Duration'), th('File Size'), th('Resolution'), th('Frame Rate'), th('Bit Rate'), th('Video Codec'), th('Phash'), th('Oshash'), th(''))),
        el('tbody', {}, rows)),
      splitBtn);
    splitBtn.onclick = () => openSplitModal(scene, chosen(), block);
    block.dataset.dmScene = scene.id;
    return block;
  }

  let multiBusy = false;
  async function ensureMulti() {
    const root = document.querySelector(ROOT);
    if (!root || multiBusy || root.querySelector('.dm-multi')) return;
    multiBusy = true;
    try {
      const scenes = sortBySize((await gql(Q.multi)).findScenes.scenes, (s) => totalSize([s]));
      if (root.querySelector('.dm-multi')) return;
      const head = scenes.length ? [el('h5', { textContent: `Scenes that hold several files (${scenes.length})` })] : [];
      root.append(el('div', { className: 'dm-multi' }, head, scenes.map(sceneBlock)));
      probeMany(scenes, (scene) => document.querySelector(`[data-dm-scene="${scene.id}"]`)?.replaceWith(sceneBlock(scene)));
    } catch (e) {
      console.error('duplicate-merger', e);
    } finally {
      multiBusy = false;
    }
  }

  new MutationObserver(() => requestAnimationFrame(annotate)).observe(document.body, { childList: true, subtree: true });
})();
