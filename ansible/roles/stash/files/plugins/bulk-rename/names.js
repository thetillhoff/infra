// Pure logic of the rename pages. No DOM: loaded by the pages and by the tests.
// A scene title and the file name of its file must be equal. A scene with several files numbers them: "Title 1", "Title 2".
(function (root) {
  'use strict';

  const Q = {
    scenes: 'query { findScenes(filter: { per_page: -1 }) { scenes { id title files { id basename path } } } }',
    move: 'mutation ($input: MoveFilesInput!) { moveFiles(input: $input) }',
    title: 'mutation ($input: SceneUpdateInput!) { sceneUpdate(input: $input) { id } }',
  };

  const extOf = (b) => (b.lastIndexOf('.') > 0 ? b.slice(b.lastIndexOf('.')) : '');
  const stemOf = (b) => b.slice(0, b.length - extOf(b).length);
  const dirOf = (p) => p.slice(0, p.lastIndexOf('/'));
  // A file name cannot hold these characters, so they become a space.
  const safeName = (t) => (t || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '');
  // A name that can stay as it is. A file share cannot hold a space or a dot at the end.
  const validStem = (t) => !!t && !/[\\/:*?"<>|\u0000-\u001f]/.test(t) && !/[. ]$/.test(t);
  // The file name for a title: a valid title stays, so that two spaces in a name are no mismatch.
  const stemFor = (t) => (validStem(t) ? t : safeName(t));
  const byId = (files) => [...files].sort((a, b) => Number(a.id) - Number(b.id));

  // ---- title and file name must be equal -----------------------------------------------------------
  // The stem each file should have after its title. An empty title means "Stash shows the file name": no target.
  function expectedStems(scene) {
    const base = stemFor(scene.title);
    if (!base) return [];
    const files = byId(scene.files || []);
    return files.map((file, i) => ({ file, stem: files.length === 1 ? base : `${base} ${i + 1}` }));
  }

  // The title that a file name implies. For several files the number at the end of the first file is dropped.
  function titleFromFiles(scene) {
    const files = byId(scene.files || []);
    if (!files.length) return '';
    const stem = stemOf(files[0].basename);
    return files.length > 1 ? stem.replace(/\s\d+$/, '') : stem;
  }

  // Scenes whose files do not carry the name of the title.
  function mismatches(scenes) {
    return scenes.flatMap((scene) => {
      const rows = expectedStems(scene).filter((r) => stemOf(r.file.basename) !== r.stem);
      return rows.length ? [{ scene, rows, fileTitle: titleFromFiles(scene) }] : [];
    });
  }

  const moveInput = (file, stem) => ({ ids: [file.id], destination_folder: dirOf(file.path), destination_basename: stem + extOf(file.basename) });

  const op = (query, variables, label) => ({ query, variables, label });
  const moveOp = (file, stem) => op(Q.move, { input: moveInput(file, stem) }, `${file.basename} -> ${stem + extOf(file.basename)}`);

  // The operations for the rows with a choice. 'title': the title wins and the files are renamed.
  // 'file': the file name wins and the title is set. { custom: text }: a third name for both, the extensions stay.
  // A group is a list that stops at its first failure.
  function syncGroups(items, choices) {
    return items.filter((it) => choices.has(it.scene.id)).flatMap((it) => {
      const choice = choices.get(it.scene.id);
      if (choice === 'file') return [[op(Q.title, { input: { id: it.scene.id, title: it.fileTitle } }, `scene ${it.scene.id} title -> ${it.fileTitle}`)]];
      if (choice === 'title') return it.rows.map((r) => [moveOp(r.file, r.stem)]);
      const title = (choice.custom || '').trim();
      if (!stemFor(title)) return [];
      // The files first: when a move fails the title keeps its old value, so the row shows up again.
      const moves = expectedStems({ ...it.scene, title }).filter((r) => stemOf(r.file.basename) !== r.stem).map((r) => moveOp(r.file, r.stem));
      return [[...moves, op(Q.title, { input: { id: it.scene.id, title } }, `scene ${it.scene.id} title -> ${title}`)]];
    });
  }

  // ---- regex rename --------------------------------------------------------------------------------
  // -> {re} or {error}. The match is always global.
  function compile(pattern, ignoreCase) {
    if (!pattern) return { error: null };
    try { return { re: new RegExp(pattern, ignoreCase ? 'gi' : 'g') }; } catch (e) { return { error: e.message }; }
  }

  // Every file whose name stem matches. `ranges` are [start, end) of the non-empty matches, for the highlight.
  function findMatches(scenes, re) {
    const out = [];
    for (const scene of scenes) {
      for (const file of scene.files || []) {
        const stem = stemOf(file.basename);
        const ranges = [...stem.matchAll(re)].filter((m) => m[0]).map((m) => [m.index, m.index + m[0].length]);
        if (ranges.length) out.push({ scene, file, stem, ranges });
      }
    }
    return out;
  }

  // Adds `newStem` and a `problem` (or null) to each match. `replacement` follows String.replace ($1, $&).
  function planWith(matches, rename, scenes) {
    const taken = new Map();
    for (const s of scenes) for (const f of s.files || []) taken.set(f.path, f.id);
    const targets = new Map();
    const planned = matches.map((m) => {
      const newStem = rename(m.stem);
      const path = `${dirOf(m.file.path)}/${newStem}${extOf(m.file.basename)}`;
      targets.set(path, (targets.get(path) || 0) + 1);
      return { ...m, newStem, path };
    });
    return planned.map((p) => {
      let problem = null;
      if (p.newStem === p.stem) problem = null;
      else if (!validStem(p.newStem)) problem = 'a file share cannot hold the new name: it is empty, ends with a space or dot, or has one of \\ / : * ? " < > |';
      else if (targets.get(p.path) > 1) problem = 'two files get this name';
      else if (taken.has(p.path)) problem = 'a file with this name exists';
      return { ...p, problem };
    });
  }

  const planRename = (matches, re, replacement, scenes) => planWith(matches, (stem) => stem.replace(re, replacement), scenes);

  // ---- saved renames: { p: pattern, r: replacement, i: ignore case } ---------------------------------
  const ruleKey = (x) => JSON.stringify([x.p, x.r, !!x.i]);
  const parseSaved = (text) => {
    try {
      const list = JSON.parse(text || '[]');
      return Array.isArray(list) ? list.filter((x) => typeof x?.p === 'string' && typeof x.r === 'string').map((x) => ({ p: x.p, r: x.r, i: !!x.i })) : [];
    } catch { return []; }
  };
  const addRule = (list, rule) => (list.some((x) => ruleKey(x) === ruleKey(rule)) ? list : [...list, { p: rule.p, r: rule.r, i: !!rule.i }]);
  const removeRule = (list, rule) => list.filter((x) => ruleKey(x) !== ruleKey(rule));

  // The rules in order: each one sees the name that the one before left. -> {plan} or {error}. One plan, so a file moves once.
  function planRules(scenes, rules) {
    const steps = [];
    for (const rule of rules) {
      const c = compile(rule.p, rule.i);
      if (!c.re) return { error: `${rule.p}: ${c.error || 'the pattern is empty'}` };
      steps.push([c.re, rule.r]);
    }
    const rename = (stem) => steps.reduce((acc, [re, r]) => acc.replace(re, r), stem);
    const matches = scenes.flatMap((scene) => (scene.files || []).map((file) => ({ scene, file, stem: stemOf(file.basename), ranges: [] }))).filter((m) => rename(m.stem) !== m.stem);
    return { plan: planWith(matches, rename, scenes) };
  }

  // One group for each file that changes and has no problem: the move, then (when a scene with one file
  // has a title that equals the old name) the title. The title op runs only after the move succeeded.
  function renameGroups(plan) {
    return plan.filter((p) => p.newStem !== p.stem && !p.problem).map((p) => {
      const group = [moveOp(p.file, p.newStem)];
      if (p.scene.files.length === 1 && p.scene.title && stemFor(p.scene.title) === p.stem) group.push(op(Q.title, { input: { id: p.scene.id, title: p.newStem } }, `scene ${p.scene.id} title -> ${p.newStem}`));
      return group;
    });
  }

  const api = { Q, extOf, stemOf, dirOf, safeName, validStem, expectedStems, titleFromFiles, mismatches, syncGroups, compile, findMatches, planRename, renameGroups, parseSaved, addRule, removeRule, planRules };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Names = api;
})(typeof window !== 'undefined' ? window : globalThis);
