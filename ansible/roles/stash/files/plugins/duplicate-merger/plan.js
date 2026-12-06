// Builds and runs the steps that resolve one duplicate group. `gql` is injected, so the tests use a fake.
(function (root) {
  'use strict';

  const SCENE_FIELDS = `
    id title code details director date rating100 urls
    studio { id name }
    performers { id name }
    tags { id }
    galleries { id }
    groups { group { id } scene_index }
    stash_ids { endpoint stash_id }
    paths { sprite stream }
    files { id path basename width height duration frame_rate bit_rate size audio_codec video_codec mod_time fingerprints { type value } }`;

  const Q = {
    multi: `query { findScenes(scene_filter: { file_count: { value: 1, modifier: GREATER_THAN } }, filter: { per_page: -1 }) { scenes { ${SCENE_FIELDS} } } }`,
    scenes: `query ($ids: [ID!]) { findScenes(ids: $ids, filter: { per_page: -1 }) { scenes { ${SCENE_FIELDS} } } }`,
    update: `mutation ($input: SceneUpdateInput!) { sceneUpdate(input: $input) { id } }`,
    merge: `mutation ($input: SceneMergeInput!) { sceneMerge(input: $input) { id } }`,
    duplicates: `query ($distance: Int, $duration: Float) { findDuplicateScenes(distance: $distance, duration_diff: $duration) { ${SCENE_FIELDS} } }`,
    noPhash: `query { findScenes(scene_filter: { is_missing: "phash" }, filter: { per_page: 1 }) { count } }`,
    phash: `mutation { metadataGenerate(input: { phashes: true }) }`, // overwrite is off: only scenes without a phash
    jobs: `query { jobQueue { id status progress } }`,
    deleteFiles: `mutation ($ids: [ID!]!) { deleteFiles(ids: $ids) }`,
    move: `mutation ($input: MoveFilesInput!) { moveFiles(input: $input) }`,
    create: `mutation ($input: SceneCreateInput!) { sceneCreate(input: $input) { id } }`,
    assign: `mutation ($input: AssignSceneFileInput!) { sceneAssignFile(input: $input) }`,
    studios: `query { findStudios(filter: { per_page: -1 }) { studios { id name aliases } } }`,
    performers: `query { findPerformers(filter: { per_page: -1 }) { performers { id name alias_list } } }`,
    fileAt: `query ($path: String) { findFile(path: $path) { id path } }`,
    prune: `mutation ($d: String, $folders: Map) { runPluginTask(plugin_id: "empty-folders", task_name: "Remove empty folders", description: $d, args_map: { folders: $folders }) }`,
  };

  const uniq = (xs) => [...new Set(xs)];
  const ids = (xs) => (xs || []).map((x) => String(x.id));

  const dirOf = (p) => p.slice(0, p.lastIndexOf('/'));
  const stemOf = (b) => (b.lastIndexOf('.') > 0 ? b.slice(0, b.lastIndexOf('.')) : b);
  const extOf = (b) => (b.lastIndexOf('.') > 0 ? b.slice(b.lastIndexOf('.')) : '');

  // As the name-sync page: a title that is a valid file name stays, any other one is tidied.
  const BAD = /[\\/:*?"<>|\u0000-\u001f]/g;
  const asStem = (title) => (title.search(BAD) < 0 && !/[. ]$/.test(title) ? title : title.replace(BAD, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, ''));

  // The names that the kept file and its scene can get, without extension. The first is the default:
  // the title of the kept scene, which a person wrote, else the name of the kept file.
  function nameOptions(keep, scenes) {
    const own = scenes.find((s) => s.files.some((f) => f.id === keep.id));
    const titles = (list) => list.filter((s) => s?.title).map((s) => ({ stem: asStem(s.title), from: 'scene title' }));
    const files = [keep, ...scenes.flatMap((s) => s.files).filter((f) => f.id !== keep.id)].map((f) => ({ stem: stemOf(f.basename), from: 'file name' }));
    const all = [...titles([own]), files[0], ...titles(scenes), ...files.slice(1)].filter((o) => o.stem);
    return all.filter((o, i) => all.findIndex((x) => x.stem === o.stem) === i);
  }

  // The moveFiles input that gives the kept file the name of nameFrom and the folder of folderFrom
  // (both default to the kept file itself). The extension always stays the one of the kept file.
  function moveInput(keep, nameFrom = keep, folderFrom = keep) {
    const basename = stemOf(nameFrom.basename) + extOf(keep.basename);
    const folder = dirOf(folderFrom.path);
    if (basename === keep.basename && folder === dirOf(keep.path)) return null;
    // Stash rejects a rename without a folder, so the folder is always sent.
    return { ids: [keep.id], destination_folder: folder, ...(basename !== keep.basename && { destination_basename: basename }) };
  }

  // Starts the task of the plugin empty-folders. A failure is logged only: the delete is done and the folders can be removed later.
  async function pruneFolders(folders, gql, log) {
    const list = uniq(folders.filter(Boolean));
    if (!list.length) return;
    try {
      log(`run Remove empty folders ${JSON.stringify(list)}`);
      await gql(Q.prune, { d: 'Remove empty folders after a delete', folders: list });
    } catch (e) { log(`empty folders were not removed: ${e.message}`); }
  }

  // The plugin file-sprites in the page. Without it nothing is kept and nothing is pruned.
  const NO_SPRITES = { withKeptSprites: (ids, run) => run(), remove: async () => {} };
  const oshashes = (files) => uniq(files.map((f) => (f.fingerprints || []).find((p) => p.type === 'oshash')?.value).filter(Boolean));
  async function removeSprites(hashes, sprites, log) {
    try { await sprites.remove(hashes); } catch (e) { log(`sprites of the deleted files were not removed: ${e.message}`); }
  }

  // Runs after the delete, so the name and the folder of a deleted file are free. A failure here
  // leaves the merge and the delete in place, so it is reported and not retried.
  async function runMove(input, gql, log) {
    log(`run moveFiles ${JSON.stringify(input)}`);
    try {
      await gql(Q.move, { input });
    } catch (e) {
      e.partial = true;
      e.message = `merge and delete are done, only the move failed: ${e.message}`;
      throw e;
    }
  }

  // After the move, so that a failed move never leaves a title that differs from the file name.
  async function setTitle(sceneId, title, current, gql, log) {
    if (!title || title === current) return;
    log(`run title of scene ${sceneId} -> ${title}`);
    try {
      await gql(Q.update, { input: { id: sceneId, title } });
    } catch (e) {
      e.partial = true;
      e.message = `all is done, only the title was not set: ${e.message}`;
      throw e;
    }
  }

  const metaInput = (m) => ({ performer_ids: m.performerIds, tag_ids: m.tagIds, studio_id: m.studioId });

  // keeper: {scene, file}; losers: [{scene, file}]; choices: {field: sceneId} for flagged single-value fields.
  function buildPlan(scenes, keeper, losers, conflicts, choices = {}, move = {}) {
    const dest = keeper.scene;
    const others = scenes.filter((s) => s.id !== dest.id);
    const input = { id: dest.id };
    const fromScene = (field) => {
      const c = conflicts.find((x) => x.field === field);
      if (c && choices[field] != null) return scenes.find((s) => s.id === choices[field]);
      return null;
    };
    for (const f of ['title', 'code', 'details', 'director', 'date', 'rating100']) {
      const pick = fromScene(f);
      const val = pick ? pick[f] : dest[f] || (others.find((s) => s[f]) || {})[f];
      if (val != null && val !== '' && val !== dest[f]) input[f] = val;
    }
    const studio = fromScene('studio');
    const studioId = studio ? studio.studio?.id : dest.studio?.id || others.find((s) => s.studio)?.studio?.id;
    if (studioId && studioId !== dest.studio?.id) input.studio_id = studioId;

    input.performer_ids = uniq(scenes.flatMap((s) => ids(s.performers)));
    input.tag_ids = uniq(scenes.flatMap((s) => ids(s.tags)));
    input.gallery_ids = uniq(scenes.flatMap((s) => ids(s.galleries)));
    input.urls = uniq(scenes.flatMap((s) => s.urls || []));
    const sid = new Map();
    scenes.forEach((s) => (s.stash_ids || []).forEach((x) => sid.set(x.endpoint + '|' + x.stash_id, { endpoint: x.endpoint, stash_id: x.stash_id })));
    input.stash_ids = [...sid.values()];
    const grp = new Map();
    scenes.forEach((s) => (s.groups || []).forEach((g) => grp.has(g.group.id) || grp.set(g.group.id, { group_id: g.group.id, scene_index: g.scene_index })));
    input.groups = [...grp.values()];

    if (move.title) delete input.title; // set after the move
    if (move.meta) Object.assign(input, metaInput(move.meta)); // the fields of the window win over the union

    const gone = losers.filter((l) => l.file.id !== keeper.file.id);
    if (gone.length !== losers.length) throw new Error('keeper file is in the delete list');
    return {
      dest,
      sceneIds: [dest.id, ...others.map((s) => s.id)],
      update: input,
      mergeSources: others.map((s) => s.id),
      keepFileId: keeper.file.id,
      keeperBasename: keeper.file.basename,
      deleteIds: gone.map((l) => l.file.id),
      deleteFolders: uniq(gone.map((l) => dirOf(l.file.path))),
      deleteHashes: oshashes(gone.map((l) => l.file)),
      keeperFolder: dirOf(keeper.file.path),
      move: moveInput(keeper.file, move.nameFrom, move.folderFrom),
      title: move.title,
      required: { performers: input.performer_ids, tags: input.tag_ids },
    };
  }

  // The file that stays must be on the disk: a delete of the other files then leaves no copy. Only an
  // "ok" answer of `probe` passes, so an unknown answer also stops. Call it after the keeper is primary.
  // The path that a move would take, when another file of Stash holds it already; else null. A file that
  // this run deletes does not count: its name is free by the time of the move. Stash answers a free path with an error.
  async function targetTaken(keep, input, deleteIds, gql) {
    if (!input) return null;
    const path = `${input.destination_folder}/${input.destination_basename ?? keep.basename}`;
    let other;
    try { other = (await gql(Q.fileAt, { path })).findFile; } catch (e) { if (/file not found/.test(e.message)) return null; throw e; }
    return other && other.id !== keep.id && !deleteIds.includes(other.id) ? path : null;
  }

  async function assertTargetFree(keep, input, deleteIds, gql) {
    const path = await targetTaken(keep, input, deleteIds, gql);
    if (path) throw new Error(`nothing was changed: a file with the target name exists: ${path}`);
  }

  // On a failure the old primary file comes back, so the scene still plays.
  async function assertKeeperOnDisk(sceneId, gql, probe, oldPrimaryId, keepFileId, log) {
    const fresh = (await gql(Q.scenes, { ids: [sceneId] })).findScenes.scenes[0];
    const status = await probe(fresh);
    if (status === 'ok') return;
    let restored = '';
    if (oldPrimaryId && oldPrimaryId !== keepFileId) {
      try {
        await gql(Q.update, { input: { id: sceneId, primary_file_id: oldPrimaryId } });
        restored = ' The old primary file is back.';
        log(`run primary file ${oldPrimaryId} (restored)`);
      } catch (e) { restored = ` The old primary file could not be restored: ${e.message}`; }
    }
    const e = new Error(`aborted before any delete: the file to keep could not be read from the disk (${status}). Nothing was deleted.${restored}`);
    e.keeperUnreadable = true;
    throw e;
  }

  // The page can be old. The files of the scenes must still be those that the dialog listed.
  async function assertSameFiles(plan, gql) {
    const now = (await gql(Q.scenes, { ids: plan.sceneIds })).findScenes.scenes.flatMap((s) => s.files.map((f) => f.id));
    const listed = [plan.keepFileId, ...plan.deleteIds];
    if (now.length !== listed.length || !listed.every((id) => now.includes(id))) throw new Error('nothing was changed: the files of these scenes changed. Reload the page.');
  }

  // Runs the plan. Every mutation goes through `call`; with dry=true nothing is sent.
  // With `collect` (an array), the folders to prune are added to it and the caller starts one task for all groups.
  async function runPlan(plan, gql, log, dry, probe, sprites = NO_SPRITES, collect = null) {
    const call = async (label, q, v) => {
      log(`${dry ? '[dry run] would run' : 'run'} ${label} ${JSON.stringify(v)}`);
      return dry ? null : gql(q, v);
    };
    if (!dry) await assertSameFiles(plan, gql);
    if (!dry) await assertTargetFree({ id: plan.keepFileId, basename: plan.keeperBasename }, plan.move, plan.deleteIds, gql);
    await call('sceneUpdate (combine metadata)', Q.update, { input: plan.update });
    if (!dry) {
      const d = (await gql(Q.scenes, { ids: [plan.dest.id] })).findScenes.scenes[0];
      const miss = (have, want) => want.filter((x) => !have.includes(x));
      const lost = [...miss(ids(d.performers), plan.required.performers), ...miss(ids(d.tags), plan.required.tags)];
      if (lost.length) throw new Error(`aborted before any delete: ${lost.length} tag/performer id(s) missing after update: ${lost.join(',')}`);
      log('check ok: all tags and performers are on the destination');
    }
    if (plan.mergeSources.length) {
      const merge = () => call('sceneMerge (history, markers, files)', Q.merge, { input: { source: plan.mergeSources, destination: plan.dest.id, play_history: true, o_history: true } });
      await (dry ? merge() : sprites.withKeptSprites(plan.mergeSources, merge));
    }
    // After the merge the page is out of date, and a second run would fail on the merged scenes.
    const merged = (e) => Object.assign(e, { merged: plan.mergeSources.length > 0 });
    try {
      await call('sceneUpdate (primary file)', Q.update, { input: { id: plan.dest.id, primary_file_id: plan.keepFileId } });
      if (plan.deleteIds.length && !dry) await assertKeeperOnDisk(plan.dest.id, gql, probe, plan.dest.files?.[0]?.id, plan.keepFileId, log);
      // Empty folders go last, also after a failed move: the kept file may move into the folder of a deleted file.
      const folders = [];
      try {
        if (plan.deleteIds.length) {
          await call('deleteFiles (from disk)', Q.deleteFiles, { ids: plan.deleteIds });
          folders.push(...plan.deleteFolders);
          if (!dry) await removeSprites(plan.deleteHashes, sprites, log);
        }
        if (plan.move) {
          if (dry) log(`[dry run] would run moveFiles ${JSON.stringify(plan.move)}`);
          else {
            await runMove(plan.move, gql, log);
            folders.push(plan.keeperFolder); // the kept file left its old folder
          }
        }
        if (dry && plan.title) log(`[dry run] would set the title ${plan.title}`);
        if (!dry) await setTitle(plan.dest.id, plan.title, plan.dest.title, gql, log);
      } finally {
        if (!dry) await (collect ? collect.push(...folders) : pruneFolders(folders, gql, log));
      }
    } catch (e) { throw merged(e); }
    log(dry ? 'dry run done, nothing changed' : 'done');
  }

  // A scene that holds several files (made by the native Merge): keep one file, delete the rest.
  // It reads the scene again first, so a run that repeats an earlier one (or works on a stale page)
  // deletes only the files that still exist and never fails on a record that is gone.
  async function runCleanup(scene, keepFileId, gql, log, move = {}, probe, sprites = NO_SPRITES, collect = null) {
    const fresh = (await gql(Q.scenes, { ids: [scene.id] })).findScenes.scenes[0];
    const have = (fresh?.files || []).map((f) => f.id);
    if (!have.includes(keepFileId)) throw new Error('The file to keep is not in this scene any more. Reload the page.');
    const deleteIds = scene.files.map((f) => f.id).filter((id) => id !== keepFileId && have.includes(id));
    const keep = scene.files.find((f) => f.id === keepFileId);
    const input = moveInput(keep, move.nameFrom, move.folderFrom);
    await assertTargetFree(keep, input, deleteIds, gql);
    if (move.meta) {
      log('run sceneUpdate (performers, tags, studio)');
      await gql(Q.update, { input: { id: scene.id, ...metaInput(move.meta) } });
    }
    if (have[0] !== keepFileId) {
      log(`run primary file ${keepFileId}`);
      await gql(Q.update, { input: { id: scene.id, primary_file_id: keepFileId } });
    }
    // Empty folders go last, also after a failed move: the kept file may move into the folder of a deleted file.
    const folders = [];
    try {
      if (deleteIds.length) {
        await assertKeeperOnDisk(scene.id, gql, probe, have[0], keepFileId, log);
        log(`run deleteFiles ${deleteIds.join(',')}`);
        await gql(Q.deleteFiles, { ids: deleteIds });
        await removeSprites(oshashes(scene.files.filter((f) => deleteIds.includes(f.id))), sprites, log);
        folders.push(...scene.files.filter((f) => deleteIds.includes(f.id)).map((f) => dirOf(f.path)));
      }
      if (input) {
        await runMove(input, gql, log);
        folders.push(dirOf(keep.path)); // the kept file left its old folder
      }
      await setTitle(scene.id, move.title, scene.title, gql, log);
    } finally {
      await (collect ? collect.push(...folders) : pruneFolders(folders, gql, log));
    }
    log('done');
  }

  // Moves files that were merged by mistake into a new scene. Stash cannot move the primary file of a
  // scene and cannot create an empty scene, so another file becomes primary first and the new scene
  // starts with the first chosen file. It has no metadata: the old values cannot be told apart per file.
  async function runSplit(scene, fileIds, gql, log) {
    if (!fileIds.length) throw new Error('Choose at least one file to split off');
    if (fileIds.length >= scene.files.length) throw new Error('The scene must keep at least one file');
    const primary = scene.files[0].id;
    if (fileIds.includes(primary)) {
      const stay = scene.files.find((f) => !fileIds.includes(f.id)).id;
      log(`run primary file ${stay}`);
      await gql(Q.update, { input: { id: scene.id, primary_file_id: stay } });
    }
    log(`run sceneCreate with file ${fileIds[0]}`);
    const id = (await gql(Q.create, { input: { file_ids: [fileIds[0]] } })).sceneCreate.id;
    const moved = [fileIds[0]];
    for (const fileId of fileIds.slice(1)) {
      log(`run sceneAssignFile file ${fileId} -> scene ${id}`);
      try {
        await gql(Q.assign, { input: { scene_id: id, file_id: fileId } });
        moved.push(fileId);
      } catch (e) {
        e.partial = true;
        e.message = `split is half done, scene ${id} holds the files ${moved.join(', ')}: ${e.message}`;
        throw e;
      }
    }
    log('done');
    return id;
  }

  const CHECK = 'mutation ($args: Map) { runPluginOperation(plugin_id: "duplicate-merger", args: $args) }';

  // Marks the files that are not on the disk. True when a new answer marked one, so the page draws again.
  async function markMissing(files, checked, gql) {
    const ids = [...new Set(files.map((f) => f.id))].filter((id) => !checked.has(id));
    let found = false;
    if (ids.length) {
      const missing = (await gql(CHECK, { args: { fileIds: ids } })).runPluginOperation.missing;
      for (const id of ids) checked.set(id, missing.includes(id));
      found = missing.length > 0;
    }
    for (const f of files) if (checked.get(f.id)) f.missing = true;
    return found;
  }

  const api = { Q, buildPlan, pruneFolders, runPlan, runCleanup, runSplit, moveInput, targetTaken, markMissing, nameOptions };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.DupPlan = api;
})(typeof window !== 'undefined' ? window : globalThis);
