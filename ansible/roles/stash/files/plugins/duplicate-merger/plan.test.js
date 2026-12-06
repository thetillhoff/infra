const test = require('node:test');
const assert = require('node:assert');
const { Q, buildPlan, runPlan, markMissing } = require('./plan.js');
const { pickKeeper, findConflicts } = require('./rank.js');

const ok = async () => 'ok';

const f = (id, o = {}) => ({ id, path: `/data/${id}.mp4`, basename: `${id}.mp4`, width: 1280, height: 720, duration: 600, frame_rate: 30, bit_rate: 500000, size: 1e8, audio_codec: 'aac', mod_time: '2026-01-01', ...o });
const sc = (id, files, o = {}) => ({ id, title: '', rating100: 0, studio: null, performers: [], tags: [], galleries: [], urls: [], stash_ids: [], groups: [], files, ...o });

function setup(overrides = {}) {
  const good = sc('1', [f('10')], { tags: [{ id: 't1' }], performers: [{ id: 'p1', name: 'P' }], ...overrides.good });
  const bad = sc('2', [f('20', { width: 854, height: 480 }), f('21', { width: 640, height: 360 })], { tags: [{ id: 't2' }], performers: [{ id: 'p2', name: 'Q' }], title: 'T', ...overrides.bad });
  const scenes = [good, bad];
  const r = pickKeeper(scenes);
  const conflicts = findConflicts(r.keeper.scene, scenes.filter((s) => s !== r.keeper.scene));
  return { scenes, r, conflicts };
}

function fakeGql({ dropTag, files = ['10', '20', '21'] } = {}) {
  const calls = [];
  const gql = async (q, v) => {
    const name = Object.entries(Q).find(([, s]) => s === q)[0];
    calls.push([name, v]);
    if (name === 'scenes') return { findScenes: { scenes: [{ id: '1', files: files.map((id) => ({ id })), tags: dropTag ? [{ id: 't1' }] : [{ id: 't1' }, { id: 't2' }], performers: [{ id: 'p1' }, { id: 'p2' }] }] } };
    return {};
  };
  return { gql, calls };
}

test('plan: keeper is the 720p file; the others are deleted', () => {
  const { scenes, r, conflicts } = setup();
  const p = buildPlan(scenes, r.keeper, r.losers, conflicts);
  assert.equal(p.dest.id, '1');
  assert.deepEqual(p.deleteIds, ['20', '21']);
  assert.deepEqual(p.update.tag_ids.sort(), ['t1', 't2']);
  assert.deepEqual(p.update.performer_ids.sort(), ['p1', 'p2']);
  assert.equal(p.update.title, 'T'); // destination has none, so the other one fills in
});

test('real run: update, check, merge, primary, deleteFiles - in that order', async () => {
  const { scenes, r, conflicts } = setup();
  const { gql, calls } = fakeGql();
  await runPlan(buildPlan(scenes, r.keeper, r.losers, conflicts), gql, () => {}, false, ok);
  assert.deepEqual(calls.map((c) => c[0]), ['scenes', 'update', 'scenes', 'merge', 'update', 'scenes', 'deleteFiles', 'prune']);
  assert.deepEqual(calls[4][1].input, { id: '1', primary_file_id: '10' });
});

test('dry run sends nothing', async () => {
  const { scenes, r, conflicts } = setup();
  const { gql, calls } = fakeGql();
  const out = [];
  await runPlan(buildPlan(scenes, r.keeper, r.losers, conflicts), gql, (m) => out.push(m), true);
  assert.equal(calls.length, 0);
  assert.ok(out.some((m) => m.includes('would run deleteFiles')));
});

test('a tag missing after the update aborts before merge and delete', async () => {
  const { scenes, r, conflicts } = setup();
  const { gql, calls } = fakeGql({ dropTag: true });
  await assert.rejects(runPlan(buildPlan(scenes, r.keeper, r.losers, conflicts), gql, () => {}, false, ok), /aborted before any delete/);
  assert.deepEqual(calls.map((c) => c[0]), ['scenes', 'update', 'scenes']);
});

test('a chosen value wins a single-value conflict', () => {
  const { scenes, r, conflicts } = setup({ good: { title: 'Mine' } });
  assert.ok(conflicts.some((c) => c.field === 'title'));
  const p = buildPlan(scenes, r.keeper, r.losers, conflicts, { title: '2' });
  assert.equal(p.update.title, 'T');
  const q = buildPlan(scenes, r.keeper, r.losers, conflicts, {});
  assert.equal(q.update.title, undefined); // no choice: destination keeps its own
});

test('the keeper file can never be in the delete list', () => {
  const { scenes, r, conflicts } = setup();
  assert.throws(() => buildPlan(scenes, r.keeper, [...r.losers, r.keeper], conflicts), /keeper file/);
});

// Answers the fresh read of runCleanup with the files that still exist (default: all) and records the other calls.
function cleanupGql(scene, present = scene.files.map((x) => x.id)) {
  const calls = [];
  const gql = async (q, v) => {
    const name = Object.entries(Q).find(([, s]) => s === q)[0];
    if (name === 'scenes') return { findScenes: { scenes: [{ ...scene, files: scene.files.filter((x) => present.includes(x.id)) }] } };
    calls.push([name, v]);
    return {};
  };
  return { gql, calls };
}

test('cleanup: the chosen file becomes primary and the other files are deleted', async () => {
  const one = sc('1', [f('10'), f('11', { width: 854, height: 480 }), f('12')]);
  const { runCleanup } = require('./plan.js');
  const { gql, calls } = cleanupGql(one);
  await runCleanup(one, '11', gql, () => {}, {}, ok);
  assert.deepEqual(calls.map((c) => c[0]), ['update', 'deleteFiles', 'prune']);
  assert.deepEqual(calls[0][1].input, { id: '1', primary_file_id: '11' });
  assert.deepEqual(calls[1][1], { ids: ['10', '12'] });
});

const named = (id, path) => f(id, { path, basename: path.slice(path.lastIndexOf('/') + 1) });

test('move: the name and the folder come from the chosen files, the extension stays', () => {
  const { moveInput } = require('./plan.js');
  const keep = named('1', '/data/dump/b.mkv'), lq = named('2', '/data/structured/a.mp4');
  assert.deepEqual(moveInput(keep, lq, lq), { ids: ['1'], destination_basename: 'a.mkv', destination_folder: '/data/structured' });
  assert.deepEqual(moveInput(keep, lq), { ids: ['1'], destination_folder: '/data/dump', destination_basename: 'a.mkv' });
  assert.deepEqual(moveInput(keep, keep, lq), { ids: ['1'], destination_folder: '/data/structured' });
  assert.equal(moveInput(keep), null);
  assert.equal(moveInput(keep, named('3', '/data/other/b.mp4')), null);
});

test('cleanup: the move runs after the delete', async () => {
  const keep = named('11', '/data/dump/b.mp4'), lq = named('10', '/data/structured/a.mp4');
  const { runCleanup } = require('./plan.js');
  const scene = sc('1', [lq, keep]);
  const { gql, calls } = cleanupGql(scene);
  await runCleanup(scene, '11', gql, () => {}, { nameFrom: lq, folderFrom: lq }, ok);
  assert.deepEqual(calls.map((c) => c[0]), ['fileAt', 'update', 'deleteFiles', 'move', 'prune']);
  assert.deepEqual(calls[3][1].input, { ids: ['11'], destination_basename: 'a.mp4', destination_folder: '/data/structured' });
});

test('a failed move is reported as partial, after the merge and delete', async () => {
  const keep = named('11', '/data/dump/b.mp4'), lq = named('10', '/data/structured/a.mp4');
  const { runCleanup, Q: Qs } = require('./plan.js');
  const scene = sc('1', [lq, keep]);
  const inner = cleanupGql(scene).gql;
  const gql = async (q, v) => { if (q === Qs.move) throw new Error('exists'); return inner(q, v); };
  await assert.rejects(runCleanup(scene, '11', gql, () => {}, { nameFrom: lq }, ok), (e) => e.partial && /only the move failed: exists/.test(e.message));
});

test('cleanup: a file that is already gone is not deleted again, and the move still runs', async () => {
  const keep = named('11', '/data/dump/b.mp4'), lq = named('10', '/data/structured/a.mp4'), other = named('12', '/data/x/c.mp4');
  const { runCleanup } = require('./plan.js');
  const scene = sc('1', [lq, keep, other]);
  const { gql, calls } = cleanupGql(scene, ['11', '12']); // file 10 was deleted by an earlier run
  await runCleanup(scene, '11', gql, () => {}, { nameFrom: lq, folderFrom: lq }, ok);
  assert.deepEqual(calls.map((c) => c[0]), ['fileAt', 'deleteFiles', 'move', 'prune']); // 11 is already the first (primary) file
  assert.deepEqual(calls[1][1], { ids: ['12'] });
});

test('cleanup: with nothing left to delete the delete is skipped and the move still runs', async () => {
  const keep = named('11', '/data/dump/b.mp4'), lq = named('10', '/data/structured/a.mp4');
  const { runCleanup } = require('./plan.js');
  const scene = sc('1', [lq, keep]);
  const { gql, calls } = cleanupGql(scene, ['11']);
  await runCleanup(scene, '11', gql, () => {}, { nameFrom: lq }, ok);
  assert.deepEqual(calls.map((c) => c[0]), ['fileAt', 'move', 'prune']); // 11 is already the only (primary) file
});

test('cleanup: a file that is not in the scene any more is refused before any write', async () => {
  const { runCleanup } = require('./plan.js');
  const scene = sc('1', [f('10'), f('11')]);
  const { gql, calls } = cleanupGql(scene, ['10']);
  await assert.rejects(runCleanup(scene, '11', gql, () => {}), /not in this scene any more/);
  assert.equal(calls.length, 0);
});

// ---- split: move files out of a scene into a new one ----
const splitScene = () => sc('1', [f('10'), f('11'), f('12')]); // files[0] is the primary file
function splitGql({ failAssign = [] } = {}) {
  const calls = [];
  const gql = async (q, v) => {
    const name = Object.entries(Q).find(([, s]) => s === q)[0];
    calls.push([name, v]);
    if (name === 'create') return { sceneCreate: { id: '99' } };
    if (name === 'assign' && failAssign.includes(v.input.file_id)) throw new Error('assign failed');
    return {};
  };
  return { gql, calls };
}

test('split creates a scene with the first chosen file, then moves the others into it', async () => {
  const { runSplit } = require('./plan.js');
  const { gql, calls } = splitGql();
  const id = await runSplit(splitScene(), ['11', '12'], gql, () => {});
  assert.strictEqual(id, '99');
  assert.deepStrictEqual(calls[0], ['create', { input: { file_ids: ['11'] } }]);
  assert.deepStrictEqual(calls.slice(1), [['assign', { input: { scene_id: '99', file_id: '12' } }]]);
});

test('split makes another file primary first when the primary file moves out', async () => {
  const { runSplit } = require('./plan.js');
  const { gql, calls } = splitGql();
  await runSplit(splitScene(), ['10', '12'], gql, () => {});
  assert.deepStrictEqual(calls[0], ['update', { input: { id: '1', primary_file_id: '11' } }]);
  assert.strictEqual(calls[1][0], 'create');
});

test('split leaves the primary file alone when it stays', async () => {
  const { runSplit } = require('./plan.js');
  const { gql, calls } = splitGql();
  await runSplit(splitScene(), ['11'], gql, () => {});
  assert.ok(!calls.some(([n]) => n === 'update'));
});

test('split refuses no file and all files, before any call', async () => {
  const { runSplit } = require('./plan.js');
  const { gql, calls } = splitGql();
  await assert.rejects(() => runSplit(splitScene(), [], gql, () => {}), /choose/i);
  await assert.rejects(() => runSplit(splitScene(), ['10', '11', '12'], gql, () => {}), /at least one file/i);
  assert.strictEqual(calls.length, 0);
});

test('a failed move says which scene holds the files already moved', async () => {
  const { runSplit } = require('./plan.js');
  const { gql } = splitGql({ failAssign: ['12'] });
  await assert.rejects(() => runSplit(splitScene(), ['11', '12'], gql, () => {}), (e) => e.partial && /scene 99/.test(e.message));
});

for (const status of ['missing', 'unknown']) {
  test(`cleanup: a keeper that reads "${status}" deletes nothing`, async () => {
    const { runCleanup } = require('./plan.js');
    const scene = sc('1', [f('10'), f('11')]);
    const { gql, calls } = cleanupGql(scene);
    await assert.rejects(runCleanup(scene, '11', gql, () => {}, {}, async () => status), /Nothing was deleted/);
    assert.ok(!calls.some((c) => c[0] === 'deleteFiles'));
  });

  test(`merge: a keeper that reads "${status}" deletes nothing`, async () => {
    const { scenes, r, conflicts } = setup();
    const { gql, calls } = fakeGql();
    await assert.rejects(runPlan(buildPlan(scenes, r.keeper, r.losers, conflicts), gql, () => {}, false, async () => status), /Nothing was deleted/);
    assert.ok(!calls.some((c) => c[0] === 'deleteFiles'));
  });
}

test('the folders of the deleted files and the old folder of the moved keeper are sent to the empty-folders task', async () => {
  const keep = named('11', '/data/dump/b.mp4'), lq = named('10', '/data/structured/a.mp4'), lq2 = named('12', '/data/structured/c.mp4');
  const { runCleanup } = require('./plan.js');
  const scene = sc('1', [lq, keep, lq2]);
  const { gql, calls } = cleanupGql(scene);
  await runCleanup(scene, '11', gql, () => {}, { nameFrom: lq, folderFrom: lq }, ok);
  const folders = calls.filter((c) => c[0] === 'prune').map((c) => c[1].folders);
  assert.deepEqual(folders, [['/data/structured', '/data/dump']]); // one call, after the move
});

test('a failing empty-folders task does not fail the cleanup', async () => {
  const { runCleanup, Q: Qs } = require('./plan.js');
  const scene = sc('1', [f('10'), f('11')]);
  const inner = cleanupGql(scene).gql;
  const out = [];
  await runCleanup(scene, '11', (q, v) => (q === Qs.prune ? Promise.reject(new Error('no plugin')) : inner(q, v)), (m) => out.push(m), {}, ok);
  assert.ok(out.some((m) => /empty folders were not removed: no plugin/.test(m)));
});

test('the empty folders are removed after the move, so the keeper can move into the folder of a deleted file', async () => {
  const keep = named('11', '/data/dump/b.mp4'), lq = named('10', '/data/structured/a.mp4');
  const { runCleanup } = require('./plan.js');
  const scene = sc('1', [lq, keep]);
  const { gql, calls } = cleanupGql(scene);
  await runCleanup(scene, '11', gql, () => {}, { folderFrom: lq }, ok);
  const names = calls.map((c) => c[0]);
  assert.deepEqual(names.slice(-2), ['move', 'prune']);
  assert.equal(names.filter((n) => n === 'prune').length, 1);
});

test('a failed move still removes the empty folders of the deleted files, but not the folder of the kept file', async () => {
  const keep = named('11', '/data/dump/b.mp4'), lq = named('10', '/data/structured/a.mp4');
  const { runCleanup, Q: Qs } = require('./plan.js');
  const scene = sc('1', [lq, keep]);
  const inner = cleanupGql(scene);
  const gql = async (q, v) => { if (q === Qs.move) throw new Error('exists'); return inner.gql(q, v); };
  await assert.rejects(runCleanup(scene, '11', gql, () => {}, { folderFrom: lq }, ok), /only the move failed/);
  assert.deepEqual(inner.calls.filter((c) => c[0] === 'prune').map((c) => c[1].folders), [['/data/structured']]);
});

test('cleanup: a keeper that cannot be read gives the old primary file back', async () => {
  const { runCleanup } = require('./plan.js');
  const scene = sc('1', [f('10'), f('11')]);
  const { gql, calls } = cleanupGql(scene);
  await assert.rejects(runCleanup(scene, '11', gql, () => {}, {}, async () => 'missing'), /The old primary file is back/);
  assert.deepEqual(calls.filter((c) => c[0] === 'update').map((c) => c[1].input.primary_file_id), ['11', '10']);
  assert.ok(!calls.some((c) => c[0] === 'deleteFiles'));
});

test('merge: a keeper that cannot be read gives the old primary file of the destination back', async () => {
  const scenes = [sc('3', [f('30'), f('31')]), sc('4', [f('40')])];
  const keeper = { scene: scenes[0], file: scenes[0].files[1] };
  const losers = [{ scene: scenes[0], file: scenes[0].files[0] }, { scene: scenes[1], file: scenes[1].files[0] }];
  const { gql, calls } = fakeGql({ files: ['30', '31', '40'] });
  await assert.rejects(runPlan(buildPlan(scenes, keeper, losers, []), gql, () => {}, false, async () => 'missing'), /The old primary file is back/);
  assert.deepEqual(calls.filter((c) => c[0] === 'update' && c[1].input.primary_file_id).map((c) => c[1].input.primary_file_id), ['31', '30']);
  assert.ok(!calls.some((c) => c[0] === 'deleteFiles'));
});

// cleanupGql plus an answer for the path check: `taken` maps a path to the file id that holds it.
function pathGql(scene, taken = {}) {
  const inner = cleanupGql(scene);
  const gql = async (q, v) => {
    if (q === Q.fileAt) {
      if (!(v.path in taken)) throw new Error('file not found');
      return { findFile: { id: taken[v.path], path: v.path } };
    }
    return inner.gql(q, v);
  };
  return { gql, calls: inner.calls };
}

test('cleanup: a target path that another file holds stops the run before any write', async () => {
  const keep = named('11', '/data/dump/b.mp4'), lq = named('10', '/data/structured/a.avi');
  const { runCleanup } = require('./plan.js');
  const scene = sc('1', [lq, keep]);
  const { gql, calls } = pathGql(scene, { '/data/structured/a.mp4': '99' });
  await assert.rejects(runCleanup(scene, '11', gql, () => {}, { nameFrom: lq, folderFrom: lq }, ok), /nothing was changed: a file with the target name exists: \/data\/structured\/a.mp4/);
  assert.deepEqual(calls, []);
});

test('cleanup: the path of a file that this run deletes is free', async () => {
  const keep = named('11', '/data/dump/b.mp4'), lq = named('10', '/data/structured/a.mp4');
  const { runCleanup } = require('./plan.js');
  const scene = sc('1', [lq, keep]);
  const { gql, calls } = pathGql(scene, { '/data/structured/a.mp4': '10' });
  await runCleanup(scene, '11', gql, () => {}, { nameFrom: lq, folderFrom: lq }, ok);
  assert.ok(calls.some((c) => c[0] === 'move'));
});

test('targetTaken: no move or a free path gives null, a path of another file gives the path', async () => {
  const { targetTaken } = require('./plan.js');
  const keep = named('11', '/data/dump/b.mp4');
  const free = async () => { throw new Error('file not found'); };
  assert.equal(await targetTaken(keep, null, [], free), null);
  assert.equal(await targetTaken(keep, { ids: ['11'], destination_folder: '/x' }, [], free), null);
  const held = async () => ({ findFile: { id: '5' } });
  assert.equal(await targetTaken(keep, { ids: ['11'], destination_folder: '/x', destination_basename: 'n.mp4' }, [], held), '/x/n.mp4');
  assert.equal(await targetTaken(keep, { ids: ['11'], destination_folder: '/x' }, [], held), '/x/b.mp4'); // the name stays: the basename of the kept file
  await assert.rejects(targetTaken(keep, { ids: ['11'], destination_folder: '/x' }, [], async () => { throw new Error('boom'); }), /boom/);
});

test('merge: a target path that another file holds stops the run before any write', async () => {
  const scenes = [sc('3', [f('30'), f('31')]), sc('4', [f('40')])];
  const keeper = { scene: scenes[0], file: scenes[0].files[1] };
  const losers = [{ scene: scenes[0], file: scenes[0].files[0] }, { scene: scenes[1], file: scenes[1].files[0] }];
  const plan = buildPlan(scenes, keeper, losers, [], {}, { nameFrom: scenes[1].files[0], folderFrom: scenes[1].files[0] });
  const calls = [];
  const gql = async (q, v) => { calls.push(q); if (q === Q.fileAt) return { findFile: { id: '99', path: v.path } }; return { findScenes: { scenes: [{ files: ['30', '31', '40'].map((id) => ({ id })) }] } }; };
  assert.ok(plan.move);
  await assert.rejects(runPlan(plan, gql, () => {}, false, ok), /a file with the target name exists/);
  assert.deepEqual(calls, [Q.scenes, Q.fileAt]); // reads only
});

// ---- sprites: kept over the merge, pruned after the delete ----
const spriteSpy = (calls) => ({ withKeptSprites: async (ids, run) => { calls.push(['keep', ids]); return run(); }, remove: async (hashes) => { calls.push(['spritePrune', hashes]); } });

test('the merge keeps the sprites and the delete prunes them', async () => {
  const { scenes, r, conflicts } = setup();
  const { gql, calls } = fakeGql();
  await runPlan(buildPlan(scenes, r.keeper, r.losers, conflicts), gql, () => {}, false, ok, spriteSpy(calls));
  assert.deepEqual(calls.map((c) => c[0]), ['scenes', 'update', 'scenes', 'keep', 'merge', 'update', 'scenes', 'deleteFiles', 'spritePrune', 'prune']);
  assert.deepEqual(calls[3][1], ['2']);
});

test('cleanup: the delete prunes the sprites, and a failed prune only goes to the log', async () => {
  const { runCleanup } = require('./plan.js');
  const one = sc('1', [f('10', { fingerprints: [{ type: 'oshash', value: 'h10' }] }), f('11')]);
  const { gql, calls } = cleanupGql(one);
  const out = [];
  await runCleanup(one, '11', gql, (m) => out.push(m), {}, ok, { remove: async (hashes) => { calls.push(['spritePrune', hashes]); throw new Error('boom'); } });
  assert.deepEqual(calls.find((c) => c[0] === 'spritePrune')[1], ['h10']);
  const names = calls.map((c) => c[0]);
  assert.equal(names.indexOf('spritePrune'), names.indexOf('deleteFiles') + 1);
  assert.ok(out.some((m) => m.includes('boom')));
});

// ---- a stale page must not delete a file that is no longer part of these scenes ----
for (const [what, now] of [['moved away', ['10', '20']], ['added', ['10', '20', '21', '99']]]) {
  test(`merge: a file that was ${what} since the page loaded stops the run before any change`, async () => {
    const { scenes, r, conflicts } = setup();
    const { gql, calls } = fakeGql({ files: now });
    await assert.rejects(runPlan(buildPlan(scenes, r.keeper, r.losers, conflicts), gql, () => {}, false, ok), /files of these scenes changed/);
    assert.deepEqual(calls.map((c) => c[0]), ['scenes']);
    assert.deepEqual(calls[0][1], { ids: ['1', '2'] });
  });
}

test('a failure after the merge says that the scenes are merged already', async () => {
  const { scenes, r, conflicts } = setup();
  const inner = fakeGql();
  const gql = async (q, v) => { if (q === Q.deleteFiles) throw new Error('permission denied'); return inner.gql(q, v); };
  await assert.rejects(runPlan(buildPlan(scenes, r.keeper, r.losers, conflicts), gql, () => {}, false, ok), (e) => e.merged === true && /permission denied/.test(e.message));
});

test('a failure before the merge leaves the run repeatable', async () => {
  const { scenes, r, conflicts } = setup();
  const { gql } = fakeGql({ dropTag: true });
  await assert.rejects(runPlan(buildPlan(scenes, r.keeper, r.losers, conflicts), gql, () => {}, false, ok), (e) => !e.merged);
});

// ---- files that are gone from the disk ----
test('missing files: every file is asked once and marked, also one that is not primary', async () => {
  const files = [{ id: '1' }, { id: '2' }], again = [{ id: '2' }];
  const calls = [];
  const gql = async (q, v) => { calls.push(v.args.fileIds); return { runPluginOperation: { missing: ['2'] } }; };
  const checked = new Map();
  assert.equal(await markMissing(files, checked, gql), true);
  assert.equal(files[0].missing, undefined);
  assert.equal(files[1].missing, true);
  assert.equal(await markMissing(again, checked, gql), false); // known: no second call, no redraw
  assert.equal(again[0].missing, true);
  assert.deepEqual(calls, [['1', '2']]);
});

// ---- file name and scene title stay equal ----
test('name options: the title of the kept scene first, then file names, each once and without extension', () => {
  const { nameOptions } = require('./plan.js');
  const keep = f('10', { basename: 'a.mp4' });
  const scenes = [sc('1', [keep], { title: 'Good: Name' }), sc('2', [f('20', { basename: 'b.mkv' })], { title: 'a' })];
  assert.deepEqual(nameOptions(keep, scenes).map((o) => [o.stem, o.from]), [['Good Name', 'scene title'], ['a', 'file name'], ['b', 'file name']]);
  assert.deepEqual(nameOptions(keep, [sc('1', [keep])]).map((o) => o.stem), ['a']);
});

test('the chosen name renames the file and then sets the title', async () => {
  const { runCleanup } = require('./plan.js');
  const one = sc('1', [f('10'), f('11')], { title: 'old' });
  const { gql, calls } = cleanupGql(one);
  await runCleanup(one, '10', gql, () => {}, { nameFrom: { basename: 'New.mp4' }, title: 'New' }, ok);
  const names = calls.map((c) => c[0]);
  assert.ok(names.indexOf('move') < names.lastIndexOf('update'));
  assert.deepEqual(calls.filter((c) => c[0] === 'update').pop()[1], { input: { id: '1', title: 'New' } });
});

test('a merge sets the chosen title last, not with the combined metadata', () => {
  const { scenes, r, conflicts } = setup();
  const plan = buildPlan(scenes, r.keeper, r.losers, conflicts, {}, { title: 'Chosen' });
  assert.equal(plan.update.title, undefined);
  assert.equal(plan.title, 'Chosen');
});

// ---- the fields of the keep window decide the metadata ----
test('a merge writes the chosen performers, tags and studio, also fewer than before', () => {
  const { scenes, r, conflicts } = setup();
  const plan = buildPlan(scenes, r.keeper, r.losers, conflicts, {}, { meta: { performerIds: ['p2'], tagIds: [], studioId: null } });
  assert.deepEqual([plan.update.performer_ids, plan.update.tag_ids, plan.update.studio_id], [['p2'], [], null]);
  assert.deepEqual(plan.required, { performers: ['p2'], tags: [] });
});

test('cleanup writes the chosen metadata before the delete', async () => {
  const { runCleanup } = require('./plan.js');
  const one = sc('1', [f('10'), f('11')]);
  const { gql, calls } = cleanupGql(one);
  await runCleanup(one, '10', gql, () => {}, { meta: { performerIds: ['p2'], tagIds: ['t9'], studioId: 's1' } }, ok);
  const names = calls.map((c) => c[0]);
  assert.deepEqual(calls[names.indexOf('update')][1], { input: { id: '1', performer_ids: ['p2'], tag_ids: ['t9'], studio_id: 's1' } });
  assert.ok(names.indexOf('update') < names.indexOf('deleteFiles'));
});

test('with collect, runCleanup starts no empty-folders task and hands over the folders', async () => {
  const keep = named('11', '/data/dump/b.mp4'), lq = named('10', '/data/structured/a.mp4');
  const { runCleanup } = require('./plan.js');
  const scene = sc('1', [lq, keep]);
  const { gql, calls } = cleanupGql(scene);
  const collect = [];
  await runCleanup(scene, '11', gql, () => {}, {}, ok, undefined, collect);
  assert.equal(calls.filter((c) => c[0] === 'prune').length, 0);
  assert.deepEqual(collect, ['/data/structured']);
});
