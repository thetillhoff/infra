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
  const byId = (files) => [...files].sort((a, b) => Number(a.id) - Number(b.id));

  // ---- title and file name must be equal -----------------------------------------------------------
  // The stem each file should have after its title. An empty title means "Stash shows the file name": no target.
  function expectedStems(scene) {
    const base = safeName(scene.title);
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

  // choice 'title': the title wins and the files are renamed. 'file': the file name wins and the title is set.
  async function applySync(item, choice, gql, log = () => {}) {
    if (choice === 'file') {
      log(`run sceneUpdate title of scene ${item.scene.id}`);
      await gql(Q.title, { input: { id: item.scene.id, title: item.fileTitle } });
      return;
    }
    for (const { file, stem } of item.rows) {
      log(`run moveFiles ${file.id} -> ${stem + extOf(file.basename)}`);
      await gql(Q.move, { input: moveInput(file, stem) });
    }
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
  function planRename(matches, re, replacement, scenes) {
    const taken = new Map();
    for (const s of scenes) for (const f of s.files || []) taken.set(f.path, f.id);
    const targets = new Map();
    const planned = matches.map((m) => {
      const newStem = m.stem.replace(re, replacement);
      const path = `${dirOf(m.file.path)}/${newStem}${extOf(m.file.basename)}`;
      targets.set(path, (targets.get(path) || 0) + 1);
      return { ...m, newStem, path };
    });
    return planned.map((p) => {
      let problem = null;
      if (p.newStem === p.stem) problem = null;
      else if (!safeName(p.newStem) || safeName(p.newStem) !== p.newStem) problem = 'the new name is empty or has a character that a file name cannot hold';
      else if (targets.get(p.path) > 1) problem = 'two files get this name';
      else if (taken.has(p.path)) problem = 'a file with this name exists';
      return { ...p, problem };
    });
  }

  // Renames the files without a problem. A scene with one file whose title equals the old name gets the new name as title.
  async function applyRename(plan, gql, log = () => {}) {
    const results = [];
    for (const p of plan.filter((x) => x.newStem !== x.stem)) {
      if (p.problem) { results.push({ p, error: p.problem }); continue; }
      try {
        log(`run moveFiles ${p.file.id} -> ${p.newStem + extOf(p.file.basename)}`);
        await gql(Q.move, { input: moveInput(p.file, p.newStem) });
        let titleSynced = false;
        if (p.scene.files.length === 1 && p.scene.title && safeName(p.scene.title) === p.stem) {
          await gql(Q.title, { input: { id: p.scene.id, title: p.newStem } });
          titleSynced = true;
        }
        results.push({ p, titleSynced });
      } catch (e) { results.push({ p, error: e.message }); }
    }
    return results;
  }

  const api = { Q, extOf, stemOf, dirOf, safeName, expectedStems, titleFromFiles, mismatches, applySync, compile, findMatches, planRename, applyRename };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Names = api;
})(typeof window !== 'undefined' ? window : globalThis);
