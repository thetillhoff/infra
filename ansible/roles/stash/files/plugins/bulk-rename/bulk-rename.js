// Two pages. /bulk-rename: regex search on file names, then a replacement. /name-sync: scene title or file name wins.
// All decisions live in names.js; this file draws.
(function () {
  'use strict';

  const N = window.Names;
  const MAX_ROWS = 1000; // a longer list is cut for speed; the count shows the real number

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
  // Starts the task "Apply renames" (it shows in Settings, Tasks) and waits for its end.
  async function runTask(groups, description, onProgress) {
    const { runPluginTask: id } = await gql('mutation ($d: String, $ops: Map) { runPluginTask(plugin_id: "bulk-rename", task_name: "Apply renames", description: $d, args_map: { ops: $ops }) }', { d: description, ops: groups });
    for (;;) {
      await new Promise((r) => setTimeout(r, 1000));
      const job = (await gql('query ($id: ID!) { findJob(input: { id: $id }) { status progress error } }', { id })).findJob;
      if (job?.progress != null) onProgress(Math.round(job.progress * 100));
      if (!job || ['FINISHED', 'FAILED', 'CANCELLED'].includes(job.status)) return job?.error || (job?.status === 'CANCELLED' ? 'cancelled' : null);
    }
  }
  // The saved renames live in the settings of this plugin in Stash, so every browser sees them.
  const loadSaved = async () => N.parseSaved((await gql('{ configuration { plugins } }')).configuration.plugins?.['bulk-rename']?.saved);
  const storeSaved = (list) => gql('mutation ($i: Map!) { configurePlugin(plugin_id: "bulk-rename", input: $i) }', { i: { saved: JSON.stringify(list) } });
  const loadScenes = async () => (await gql(N.Q.scenes)).findScenes.scenes;

  document.head.append(el('style', { textContent: `
    .br { max-width: 1300px; margin: 1rem auto; padding: 0 1rem; }
    .br h2 { font-size: 1.3rem; }
    .br-form { display: flex; gap: .5rem; align-items: center; flex-wrap: wrap; margin-bottom: .5rem; }
    .br-form input[type=text] { flex: 1 1 20rem; font-family: monospace; }
    .br-list { font-family: monospace; font-size: .85rem; line-height: 1.35; }
    .br-row { white-space: pre-wrap; word-break: break-all; padding: 0 .25rem; }
    .br-row:nth-child(even) { background: rgba(255,255,255,.04); }
    .br mark { background: #d9822b; color: #000; padding: 0; }
    .br-new { color: #62d96b; }
    .br-bad { color: #ff7373; }
    .br-saved { display: flex; gap: .5rem; align-items: center; font-family: monospace; font-size: .85rem; padding: .1rem 0; }
    .br-saved .br-rule { flex: 1 1 auto; word-break: break-all; }
    .br-chip { display: inline-block; margin: 0 .4rem .3rem 0; padding: 0 .5rem; border: 1px solid currentColor; border-radius: 3px; font-family: monospace; font-size: .85rem; }
    .br-chip button { background: none; border: 0; color: inherit; cursor: pointer; padding: 0 0 0 .4rem; }
    .br-muted { opacity: .65; }
    .br-log { margin-top: .75rem; white-space: pre-wrap; font-size: .85rem; }
    .br-sync { display: grid; grid-template-columns: 4rem 1fr 1fr 1fr; gap: 2px; font-family: monospace; font-size: .85rem; }
    .br-sync .br-head { font-weight: bold; padding: .2rem .4rem; }
    .br-cell { padding: .2rem .4rem; border: 2px solid transparent; cursor: pointer; white-space: pre-wrap; word-break: break-all; background: rgba(255,255,255,.04); }
    .br-cell:hover { background: rgba(255,255,255,.1); }
    .br-cell.br-active { border-color: #137cbd; background: rgba(19,124,189,.3); }
    .br-cur { outline: 1px dashed #aaa; }
    .br-custom input { width: 100%; font-family: monospace; }
  ` }));

  const highlight = (text, ranges) => {
    const out = [];
    let at = 0;
    for (const [a, b] of ranges) { out.push(text.slice(at, a), el('mark', { textContent: text.slice(a, b) })); at = b; }
    out.push(text.slice(at));
    return out;
  };
  const fileLine = (f) => `${N.dirOf(f.path)}/`;
  const note = (text, cls = 'br-muted') => el('div', { className: cls, textContent: text });

  // ---- /bulk-rename ----------------------------------------------------------------------------------
  function mountBulk(root) {
    let scenes = [];
    const pattern = el('input', { type: 'text', placeholder: 'regex on the file name, without the extension, for example \\s*\\[[^\\]]*\\]$' });
    const nocase = el('input', { type: 'checkbox' });
    const repl = el('input', { type: 'text', placeholder: 'replacement (empty removes the match; $1 and $& work)' });
    const apply = el('button', { className: 'btn btn-danger', textContent: 'Rename', disabled: true });
    const status = el('div', { className: 'br-muted' });
    const list = el('div', { className: 'br-list' });
    const log = el('div', { className: 'br-log' });
    const save = el('button', { className: 'btn btn-secondary', textContent: 'Save this rename', disabled: true });
    const savedBox = el('div');
    const chainBox = el('div');
    const step2 = el('div', {}, el('h2', { textContent: '2. Replace' }), el('div', { className: 'br-form' }, repl, save, apply));
    step2.style.display = 'none';
    const page = el('div', { className: 'br' },
      el('h2', { textContent: '1. Search file names' }),
      el('div', { className: 'br-form' }, pattern, el('label', {}, nocase, ' ignore case')),
      status, step2, savedBox, chainBox, list, log);
    root.append(page);

    let saved = [];
    const chain = []; // the saved renames that run together, in this order
    const ruleText = (x) => `${x.p}  ->  ${x.r === '' ? '(removes the match)' : x.r}${x.i ? '  [ignore case]' : ''}`;

    let plan = [];
    function draw() {
      list.replaceChildren();
      apply.disabled = true;
      log.textContent = '';
      drawBoxes();
      const { re, error } = N.compile(pattern.value, nocase.checked);
      save.disabled = !pattern.value || !!error;
      if (chain.length) return drawChain();
      if (error) { status.textContent = error; status.className = 'br-bad'; step2.style.display = 'none'; return; }
      status.className = 'br-muted';
      if (!re) { status.textContent = `${scenes.length} scenes loaded`; step2.style.display = 'none'; return drawAll(); }
      const matches = N.findMatches(scenes, re);
      status.textContent = `${matches.length} file names match`;
      step2.style.display = ''; // a rename of a chain may match nothing before the rename ahead of it ran, and must be savable
      plan = N.planRename(matches, re, repl.value, scenes);
      for (const m of plan.slice(0, MAX_ROWS)) {
        list.append(el('div', { className: 'br-row' },
          highlight(m.stem, m.ranges),
          el('span', { className: m.problem ? 'br-bad' : 'br-new', textContent: `  ->  ${m.newStem}${m.problem ? `   (${m.problem})` : ''}` }),
          el('span', { className: 'br-muted', textContent: `   ${fileLine(m.file)}` })));
      }
      if (matches.length > MAX_ROWS) list.append(note(`${matches.length - MAX_ROWS} more not shown`));
      const todo = plan.filter((p) => p.newStem !== p.stem && !p.problem).length;
      apply.disabled = !todo;
      apply.textContent = todo ? `Rename ${todo} files` : 'Rename';
    }
    function drawAll() {
      const files = scenes.flatMap((scene) => scene.files || []);
      for (const f of files.slice(0, MAX_ROWS)) {
        list.append(el('div', { className: 'br-row' }, N.stemOf(f.basename), el('span', { className: 'br-muted', textContent: `   ${fileLine(f)}` })));
      }
      if (files.length > MAX_ROWS) list.append(note(`${files.length - MAX_ROWS} more not shown`));
    }
    function drawChain() {
      const r = N.planRules(scenes, chain);
      step2.style.display = '';
      if (r.error) { status.textContent = r.error; status.className = 'br-bad'; plan = []; return; }
      status.className = 'br-muted';
      plan = r.plan;
      status.textContent = `${plan.length} file names change under the ${chain.length} renames of the run list`;
      for (const m of plan.slice(0, MAX_ROWS)) {
        list.append(el('div', { className: 'br-row' }, m.stem, el('span', { className: m.problem ? 'br-bad' : 'br-new', textContent: `  ->  ${m.newStem}${m.problem ? `   (${m.problem})` : ''}` }), el('span', { className: 'br-muted', textContent: `   ${fileLine(m.file)}` })));
      }
      if (plan.length > MAX_ROWS) list.append(note(`${plan.length - MAX_ROWS} more not shown`));
      const todo = plan.filter((p) => p.newStem !== p.stem && !p.problem).length;
      apply.disabled = !todo;
      apply.textContent = todo ? `Run ${chain.length} renames on ${todo} files` : 'Rename';
    }

    // The saved renames and the run list. A change of the run list redraws the preview.
    const persist = async (next) => {
      try { await storeSaved(next); saved = next; } catch (e) { status.textContent = `could not save: ${e.message}`; status.className = 'br-bad'; }
      draw();
    };
    function drawBoxes() {
      savedBox.replaceChildren();
      chainBox.replaceChildren();
      if (saved.length) {
        savedBox.append(el('div', { className: 'br-form' }, el('h2', { textContent: 'Saved renames' }), el('button', { className: 'btn btn-secondary', textContent: 'Add all to the run list', onclick: () => { saved.forEach((x) => chain.splice(0, chain.length, ...N.addRule(chain, x))); draw(); } })));
        for (const x of saved) {
          savedBox.append(el('div', { className: 'br-saved' }, el('span', { className: 'br-rule', textContent: ruleText(x) }),
            el('button', { className: 'btn btn-secondary btn-sm', textContent: 'Load', title: 'Fill the two fields with this rename', onclick: () => { pattern.value = x.p; nocase.checked = !!x.i; repl.value = x.r; chain.length = 0; draw(); } }),
            el('button', { className: 'btn btn-secondary btn-sm', textContent: 'Add to run list', onclick: () => { chain.splice(0, chain.length, ...N.addRule(chain, x)); draw(); } }),
            el('button', { className: 'btn btn-secondary btn-sm', textContent: 'Delete', title: 'Remove it from the saved renames', onclick: () => persist(N.removeRule(saved, x)) })));
        }
      }
      if (chain.length) {
        chainBox.append(el('div', { className: 'br-form' }, el('h2', { textContent: 'Run list, in this order' }), el('button', { className: 'btn btn-secondary btn-sm', textContent: 'Clear', onclick: () => { chain.length = 0; draw(); } })));
        for (const x of chain) {
          chainBox.append(el('span', { className: 'br-chip' }, ruleText(x), el('button', { textContent: 'x', title: 'Take it off the run list', onclick: () => { chain.splice(0, chain.length, ...N.removeRule(chain, x)); draw(); } })));
        }
        chainBox.append(note('The preview below shows what the whole run list does. Each rename sees the result of the one before.'));
      }
    }
    save.onclick = () => persist(N.addRule(saved, { p: pattern.value, r: repl.value, i: nocase.checked }));
    pattern.oninput = draw;
    nocase.onchange = draw;
    repl.oninput = draw;

    apply.onclick = async () => {
      apply.disabled = true;
      log.textContent = '';
      const groups = N.renameGroups(plan);
      const wanted = plan.filter((p) => p.newStem !== p.stem && !p.problem);
      let text;
      try {
        const error = await runTask(groups, `Rename ${groups.length} files`, (n) => (log.textContent = `task running: ${n}%`));
        scenes = await loadScenes();
        // The job does not keep the error of the task, so the result is read from the library.
        const now = new Map(scenes.flatMap((sc) => sc.files.map((f) => [f.id, f.basename])));
        const done = wanted.filter((p) => now.get(p.file.id) === p.newStem + N.extOf(p.file.basename)).length;
        text = `${done} of ${wanted.length} files renamed${error ? `, task: ${error}` : ''}${done < wanted.length ? '. The task log (Settings, Tasks) names the failures.' : ''}`;
      } catch (e) { text = e.message; scenes = await loadScenes(); }
      draw();
      log.textContent = text; // draw clears the log
    };

    status.textContent = 'loading scenes...';
    Promise.all([loadScenes(), loadSaved()]).then(([s, sv]) => { scenes = s; saved = sv; draw(); pattern.focus(); }).catch((e) => { status.textContent = e.message; status.className = 'br-bad'; });
    return () => page.remove();
  }

  // ---- /name-sync -----------------------------------------------------------------------------------------
  function mountSync(root) {
    let items = [];
    let cur = 0;
    const choice = new Map(); // scene id -> 'title' | 'file' | { custom: text }
    const customs = new Map(); // scene id -> the text of the custom field, kept while another choice is active
    const grid = el('div', { className: 'br-sync' });
    const status = el('div', { className: 'br-muted' });
    const submit = el('button', { className: 'btn btn-danger', textContent: 'Apply', disabled: true });
    const log = el('div', { className: 'br-log' });
    const page = el('div', { className: 'br' },
      el('h2', { textContent: 'Scene title and file name differ' }),
      el('div', { className: 'br-form' }, status, submit),
      note('Click the name that stays. Left: the files get the title as name. Right: the scene gets the file name as title. Or type a name for both in the last column; the extensions stay. A second click on the chosen name clears it. Keys: Up/Down move, Left/Right choose and move on, Delete clears.'),
      grid, log);
    root.append(page);

    const rowsOf = [];
    function draw() {
      grid.replaceChildren(el('div', { className: 'br-head', textContent: 'Scene' }), el('div', { className: 'br-head', textContent: 'Scene title (files are renamed)' }), el('div', { className: 'br-head', textContent: 'File name (scene is renamed)' }), el('div', { className: 'br-head', textContent: 'Custom name (both are renamed)' }));
      rowsOf.length = 0;
      items.slice(0, MAX_ROWS).forEach((it, i) => {
        const c = choice.get(it.scene.id);
        const cls = (side) => `br-cell${c === side ? ' br-active' : ''}${i === cur ? ' br-cur' : ''}`;
        const set = (side) => () => { cur = i; if (choice.get(it.scene.id) === side) choice.delete(it.scene.id); else choice.set(it.scene.id, side); draw(); }; // a second click clears
        grid.append(
          el('a', { href: `/scenes/${it.scene.id}`, textContent: it.scene.id, className: 'br-muted' }),
          el('div', { className: cls('title'), textContent: it.rows.length > 1 || it.scene.files.length > 1 ? it.rows.map((r) => r.stem).join('\n') : it.rows[0].stem, onclick: set('title') }),
          el('div', { className: cls('file'), textContent: it.scene.files.map((f) => N.stemOf(f.basename)).join('\n'), onclick: set('file') }),
          customCell(it, i, c));
      });
      summary();
      grid.querySelector('.br-cur')?.scrollIntoView({ block: 'nearest' });
    }

    // Typing sets the choice without a redraw, so the field keeps its focus.
    function customCell(it, i, c) {
      const cell = el('div', { className: `br-cell br-custom${c && c.custom !== undefined ? ' br-active' : ''}${i === cur ? ' br-cur' : ''}` });
      const input = el('input', { type: 'text', placeholder: 'type a name for both', value: customs.get(it.scene.id) || '' });
      input.oninput = () => {
        customs.set(it.scene.id, input.value);
        if (input.value.trim()) choice.set(it.scene.id, { custom: input.value });
        else if (choice.get(it.scene.id)?.custom !== undefined) choice.delete(it.scene.id);
        cell.classList.toggle('br-active', choice.get(it.scene.id)?.custom !== undefined);
        summary();
      };
      input.onkeydown = (e) => { if (e.key === 'Enter' || e.key === 'Escape') input.blur(); };
      cell.append(input);
      return cell;
    }

    function summary() {
      const n = choice.size;
      status.textContent = `${items.length} scenes differ, ${n} chosen`;
      submit.disabled = !n;
      submit.textContent = n ? `Apply ${n} changes` : 'Apply';
    }

    const onKey = (e) => {
      if (['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName) || !items.length) return;
      const it = items[cur];
      const go = (d) => { cur = Math.max(0, Math.min(Math.min(items.length, MAX_ROWS) - 1, cur + d)); draw(); e.preventDefault(); };
      if (e.key === 'ArrowDown') go(1);
      else if (e.key === 'ArrowUp') go(-1);
      else if (e.key === 'ArrowLeft') { choice.set(it.scene.id, 'title'); go(1); }
      else if (e.key === 'ArrowRight') { choice.set(it.scene.id, 'file'); go(1); }
      else if (e.key === 'Delete') { choice.delete(it.scene.id); draw(); }
    };
    window.addEventListener('keydown', onKey);

    submit.onclick = async () => {
      submit.disabled = true;
      log.textContent = '';
      const groups = N.syncGroups(items, choice);
      const chosen = new Set(choice.keys());
      let text;
      let scenesNow = [];
      try {
        const error = await runTask(groups, `Sync ${groups.length} names`, (n) => (log.textContent = `task running: ${n}%`));
        scenesNow = await loadScenes();
        const left = N.mismatches(scenesNow).filter((m) => chosen.has(m.scene.id)).length;
        text = `${chosen.size - left} of ${chosen.size} scenes synced${error ? `, task: ${error}` : ''}${left ? '. The task log (Settings, Tasks) names the failures.' : ''}`;
      } catch (e) { text = e.message; scenesNow = await loadScenes(); }
      choice.clear();
      customs.clear();
      items = N.mismatches(scenesNow);
      cur = 0;
      draw();
      log.textContent = text;
    };

    status.textContent = 'loading scenes...';
    loadScenes().then((s) => { items = N.mismatches(s); draw(); }).catch((e) => { status.textContent = e.message; });
    return () => { window.removeEventListener('keydown', onKey); page.remove(); };
  }

  // ---- registration -----------------------------------------------------------------------------------------
  const PAGES = [['/bulk-rename', 'Bulk rename files', mountBulk], ['/name-sync', 'Scene title and file name sync', mountSync]];

  // The plugin API has no hook for the settings page, so the buttons go into its "Scene Tools" card by DOM.
  // React may redraw the page, so they are added again when missing.
  function addToolButtons() {
    const h1 = [...document.querySelectorAll('.setting-section > h1')].find((h) => h.textContent.trim() === 'Scene Tools');
    const card = h1?.parentElement.querySelector('.card');
    if (!card) return;
    for (const [path, label] of PAGES) {
      if (card.querySelector(`[data-br-path="${path}"]`)) continue;
      const row = el('div', { className: 'setting' }, el('div', {}, el('h3', {}, el('a', { href: path }, el('button', { type: 'button', className: 'btn btn-primary', textContent: label })))), el('div'));
      row.dataset.brPath = path;
      card.append(row);
    }
  }
  new MutationObserver(addToolButtons).observe(document.body, { childList: true, subtree: true });

  for (const [path, , mount] of PAGES) {
    let dispose = null;
    const setRef = (node) => {
      if (node) dispose = mount(node);
      else { dispose?.(); dispose = null; }
    };
    const Page = () => window.PluginApi.React.createElement('div', { ref: setRef });
    window.PluginApi.register.route(path, Page);
  }
})();
