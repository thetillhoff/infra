const test = require('node:test');
const assert = require('node:assert');
const { planGenerate, needsPrune, withKept, taskError } = require('./hooks.js');

test('without sprites the request stays as it is', () => {
  assert.deepEqual(planGenerate({ covers: true }), { forward: { covers: true }, sprites: null });
});
test('sprites only: nothing goes to Stash', () => {
  assert.deepEqual(planGenerate({ sprites: true, sceneIDs: ['1'], overwrite: true }), { forward: null, sprites: { sceneIds: ['1'], overwrite: true } });
});
test('with covers, Stash gets the request without sprites', () => {
  const r = planGenerate({ sprites: true, covers: true });
  assert.deepEqual(r.forward, { sprites: false, covers: true });
  assert.deepEqual(r.sprites, { overwrite: false });
});
test('paths are passed on', () => {
  assert.deepEqual(planGenerate({ sprites: true, paths: ['/data/a'] }).sprites, { paths: ['/data/a'], overwrite: false });
});
test('a selection of images or markers starts no sprite run', () => {
  assert.equal(planGenerate({ sprites: true, imageIDs: ['3'], imageThumbnails: true }).sprites, null);
  assert.equal(planGenerate({ sprites: true, markerIDs: ['3'], markers: true }).sprites, null);
  assert.equal(planGenerate({ sprites: true, galleryIDs: ['3'] }).sprites, null);
});
test('empty id lists are no selection', () => {
  assert.deepEqual(planGenerate({ sprites: true, sceneIDs: [], markerIDs: [], paths: [] }).sprites, { overwrite: false });
});
test('which calls prune', () => {
  for (const op of ['DeleteFiles', 'SceneDestroy', 'ScenesDestroy']) assert.ok(needsPrune(op, {}));
  assert.ok(needsPrune('MetadataClean', { input: { dryRun: false } }));
  assert.ok(!needsPrune('MetadataClean', { input: { dryRun: true } }));
  assert.ok(!needsPrune('SceneUpdate', {}));
});
test('a merge runs between keep and restore', async () => {
  const calls = [];
  const ops = { keep: async (ids) => (calls.push(`keep ${ids}`), 't'), restore: async (t) => calls.push(`restore ${t}`) };
  assert.equal(await withKept(['2'], async () => (calls.push('merge'), 'done'), ops), 'done');
  assert.deepEqual(calls, ['keep 2', 'merge', 'restore t']);
});
test('a failed merge still restores', async () => {
  const calls = [];
  const ops = { keep: async () => (calls.push('keep'), 't'), restore: async (t) => calls.push(`restore ${t}`) };
  await assert.rejects(withKept(['2'], async () => { throw new Error('merge'); }, ops), /merge/);
  assert.deepEqual(calls, ['keep', 'restore t']);
});
test('a failed keep does not stop the merge', async () => {
  const ops = { keep: async () => { throw new Error('x'); }, restore: async () => assert.fail('nothing to restore') };
  assert.equal(await withKept(['2'], async () => 'done', ops), 'done');
});
test('a failed restore does not hide the result of the merge', async () => {
  const ops = { keep: async () => 't', restore: async () => { throw new Error('x'); } };
  assert.equal(await withKept(['2'], async () => 'done', ops), 'done');
});

test('the error of a stopped task is read from the log', () => {
  const log = (time, level, message) => ({ time, level, message });
  const logs = [log('2026-01-01T10:00:05Z', 'Info', 'x'), log('2026-01-01T10:00:04Z', 'Error', '[Plugin / File Sprites] stopped at /a.mp4: no video stream'), log('2026-01-01T09:00:00Z', 'Error', '[Plugin / File Sprites] stopped at /old.mp4: x')];
  assert.equal(taskError(logs, '2026-01-01T10:00:00Z'), 'stopped at /a.mp4: no video stream');
  assert.equal(taskError(logs, '2026-01-01T10:00:04Z'), null);
  assert.equal(taskError([log('2026-01-01T10:00:05Z', 'Error', '[Plugin / Other] stopped at /a: x')], ''), null);
});
