// The page /flatten. flatten.py decides what is safe to move or remove; this file draws and starts the task.
(function () {
  'use strict';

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
  const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const scan = async () => (await gql('mutation ($args: Map) { runPluginOperation(plugin_id: "flatten", args: $args) }', { args: { mode: 'scan' } })).runPluginOperation;

  // Starts the task "Apply flatten" (it shows in Settings, Tasks) and waits for its end.
  async function runTask(args, onProgress) {
    const { runPluginTask: id } = await gql('mutation ($d: String, $args: Map) { runPluginTask(plugin_id: "flatten", task_name: "Apply flatten", description: $d, args_map: $args) }', { d: 'Flatten folders', args });
    for (;;) {
      await new Promise((r) => setTimeout(r, 1000));
      const job = (await gql('query ($id: ID!) { findJob(input: { id: $id }) { status progress error } }', { id })).findJob;
      if (job?.progress > 0) onProgress(job.progress);
      if (!job || ['FINISHED', 'FAILED', 'CANCELLED'].includes(job.status)) return job?.error || (job?.status === 'CANCELLED' ? 'cancelled' : null);
    }
  }

  document.head.append(el('style', { textContent: `
    .fl-page { padding: 0 1rem; }
    .fl-page ul { list-style: none; padding: 0; max-height: 45vh; overflow: auto; }
    .fl-page li { padding: .25rem 0; overflow-wrap: anywhere; }
    .fl-page li small { display: block; opacity: .8; }
    .fl-page progress { width: 100%; height: 1rem; }` }));

  const parts = (path) => [path.slice(path.lastIndexOf('/') + 1), path.slice(0, path.lastIndexOf('/'))];
  function section(title, hint, paths, line) {
    if (!paths.length) return '';
    return el('section', {}, el('h2', { className: 'h5', textContent: `${title} (${paths.length})` }), el('p', { textContent: hint }),
      el('ul', { tabIndex: 0 }, paths.map(line)));
  }

  function mount(root) {
    let alive = true;
    const status = el('p', { textContent: 'Reading the folders...' });
    status.setAttribute('role', 'status');
    const bar = el('progress', { hidden: true, max: 1 });
    bar.setAttribute('aria-label', 'Progress of the task');
    const run = el('button', { type: 'button', className: 'btn btn-primary', textContent: 'Apply', disabled: true });
    const lists = el('div');
    const page = el('div', { className: 'fl-page' }, el('h1', { textContent: 'Flatten folders' }), status, el('div', {}, run), bar, lists);
    page.setAttribute('role', 'main'); // Stash has no main landmark
    root.replaceChildren(page);

    async function load(message) {
      run.disabled = true;
      const found = await scan();
      if (!alive) return;
      const { moves, empty, taken } = found;
      lists.replaceChildren(
        section('Videos to move one level up', 'The folder only repeats the name of its one file. Stash moves the file and updates its record: the scene keeps its tags, performers and sprites. The folder is removed after the move.', moves,
          (p) => { const [name, folder] = parts(p); return el('li', { textContent: name }, el('small', { textContent: `from ${folder}` })); }),
        section('Empty folders to remove', 'No file anywhere inside. A folder directly in the library stays.', empty, (p) => el('li', { textContent: p })),
        section('Left alone: the name is taken', 'The folder above already has a file with this name.', taken, (p) => el('li', { textContent: p })));
      const what = [moves.length ? `Move ${count(moves.length, 'video')}` : '', empty.length ? `remove ${count(empty.length, 'empty folder')}` : ''].filter(Boolean).join(', ');
      run.textContent = what ? what[0].toUpperCase() + what.slice(1) : 'Nothing to do';
      run.disabled = !what;
      status.textContent = message || (what ? 'Check the lists, then start.' : 'No folder to flatten and no empty folder.');
      run.onclick = async () => {
        if (!window.confirm(`${run.textContent}?`)) return;
        run.disabled = true;
        bar.hidden = false;
        bar.value = 0;
        status.textContent = 'The task runs. This page can be left: the task goes on (Settings, Tasks).';
        try {
          const error = await runTask({ mode: 'apply', moves, empty }, (p) => (bar.value = p));
          bar.hidden = true;
          await load(error ? `Task: ${error}` : 'Finished.');
        } catch (e) { status.textContent = e.message; }
      };
    }

    load().catch((e) => (status.textContent = `Failed: ${e.message}`));
    return () => { alive = false; page.remove(); };
  }

  // The plugin API has no hook for the settings page, so the button goes into its "Scene Tools" card by DOM.
  function addToolButton() {
    const h1 = [...document.querySelectorAll('.setting-section > h1')].find((h) => h.textContent.trim() === 'Scene Tools');
    const card = h1?.parentElement.querySelector('.card');
    if (!card || card.querySelector('[data-fl]')) return;
    const row = el('div', { className: 'setting' }, el('div', {}, el('h3', {}, el('a', { href: '/flatten' }, el('button', { type: 'button', className: 'btn btn-primary', textContent: 'Flatten folders' })))), el('div'));
    row.dataset.fl = '1';
    card.append(row);
  }
  new MutationObserver(addToolButton).observe(document.body, { childList: true, subtree: true });

  let dispose = null;
  const setRef = (node) => {
    if (node) dispose = mount(node);
    else { dispose?.(); dispose = null; }
  };
  window.PluginApi.register.route('/flatten', () => window.PluginApi.React.createElement('div', { ref: setRef }));
})();
