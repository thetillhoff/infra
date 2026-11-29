const test = require('node:test');
const assert = require('node:assert');
const N = require('./names.js');

const file = (id, path) => ({ id, path, basename: path.slice(path.lastIndexOf('/') + 1) });
const scene = (id, title, files) => ({ id, title, files });

test('a scene whose title equals the file name is not a mismatch', () => {
  assert.deepEqual(N.mismatches([scene('1', 'Alpha', [file('10', '/d/Alpha.mp4')])]), []);
});

test('an empty title is not a mismatch: Stash shows the file name', () => {
  assert.deepEqual(N.mismatches([scene('1', '', [file('10', '/d/x.mp4')])]), []);
});

test('a mismatch lists the file, its target stem and the title that the file name implies', () => {
  const [m] = N.mismatches([scene('1', 'Alpha', [file('10', '/d/Alpha-converted.mp4')])]);
  assert.equal(m.rows[0].stem, 'Alpha');
  assert.equal(m.fileTitle, 'Alpha-converted');
});

test('several files are numbered by file id', () => {
  const [m] = N.mismatches([scene('1', 'T', [file('12', '/d/b.mp4'), file('11', '/d/a.mkv')])]);
  assert.deepEqual(m.rows.map((r) => [r.file.id, r.stem]), [['11', 'T 1'], ['12', 'T 2']]);
  assert.equal(m.fileTitle, 'a'); // from the first file; a trailing number would be dropped
  assert.equal(N.mismatches([scene('1', 'T', [file('1', '/d/T 1.mp4'), file('2', '/d/T 2.mp4')])]).length, 0);
});

test('characters that a file name cannot hold become a space in the target', () => {
  const [m] = N.mismatches([scene('1', 'a/b: c?', [file('1', '/d/x.mp4')])]);
  assert.equal(m.rows[0].stem, 'a b c');
});

test('applySync: the title wins -> moveFiles keeps folder and extension', async () => {
  const calls = [];
  const [m] = N.mismatches([scene('1', 'New', [file('10', '/d/sub/old.mkv')])]);
  await N.applySync(m, 'title', async (q, v) => calls.push([q, v]));
  assert.deepEqual(calls, [[N.Q.move, { input: { ids: ['10'], destination_folder: '/d/sub', destination_basename: 'New.mkv' } }]]);
});

test('applySync: the file name wins -> the title is set', async () => {
  const calls = [];
  const [m] = N.mismatches([scene('1', 'New', [file('10', '/d/old.mkv')])]);
  await N.applySync(m, 'file', async (q, v) => calls.push([q, v]));
  assert.deepEqual(calls, [[N.Q.title, { input: { id: '1', title: 'old' } }]]);
});

const scenes = [
  scene('1', 'Alpha one [x]', [file('10', '/d/Alpha one [x].mp4')]),
  scene('2', 'Beta', [file('20', '/d/Beta [x].mp4'), file('21', '/d/Beta [x] 2.mp4')]),
  scene('3', 'Gamma', [file('30', '/d/Gamma.mp4')]),
];

test('findMatches returns the ranges of the match and skips files without one', () => {
  const { re } = N.compile('\\s\\[x\\]', false);
  const m = N.findMatches(scenes, re);
  assert.deepEqual(m.map((x) => [x.file.id, x.ranges]), [['10', [[9, 13]]], ['20', [[4, 8]]], ['21', [[4, 8]]]]);
});

test('compile reports a bad regex and accepts an empty one', () => {
  assert.ok(N.compile('(', false).error);
  assert.equal(N.compile('', false).error, null);
  assert.ok(N.compile('a', true).re.flags.includes('i'));
});

test('planRename: an empty replacement removes the match; a name clash is a problem', () => {
  const { re } = N.compile('\\s\\[x\\]', false);
  const plan = N.planRename(N.findMatches(scenes, re), re, '', scenes);
  assert.deepEqual(plan.map((p) => [p.newStem, p.problem]), [['Alpha one', null], ['Beta', null], ['Beta 2', null]]);
  const g = N.compile('Gamma', false).re;
  const taken = N.planRename(N.findMatches(scenes, g), g, 'Alpha one [x]', scenes);
  assert.match(taken[0].problem, /exists/);
});

test('planRename: two files with one target and an empty or bad name are problems', () => {
  const ss = [scene('1', '', [file('1', '/d/a1.mp4'), file('2', '/d/a2.mp4'), file('3', '/d/x.mp4')])];
  const re = N.compile('\\d', false).re;
  assert.deepEqual(N.planRename(N.findMatches(ss, re), re, '', ss).map((p) => p.problem), ['two files get this name', 'two files get this name']);
  const re2 = N.compile('x', false).re;
  assert.match(N.planRename(N.findMatches(ss, re2), re2, '', ss)[0].problem, /empty/);
  assert.match(N.planRename(N.findMatches(ss, re2), re2, 'a/b', ss)[0].problem, /cannot hold/);
});

test('applyRename: moves the file and syncs the title only when it equaled the old name', async () => {
  const { re } = N.compile('\\s\\[x\\]', false);
  const calls = [];
  const plan = N.planRename(N.findMatches(scenes, re), re, '', scenes);
  const res = await N.applyRename(plan, async (q, v) => calls.push([q === N.Q.move ? 'move' : 'title', v.input]));
  assert.deepEqual(calls.map((c) => c[0]), ['move', 'title', 'move', 'move']); // scene 2 has two files: title stays
  assert.deepEqual(res.map((r) => r.titleSynced || false), [true, false, false]);
});

test('applyRename: a problem is reported and nothing is sent for it; a failed move does not stop the rest', async () => {
  const ss = [scene('1', '', [file('1', '/d/a1.mp4'), file('2', '/d/a2.mp4')]), scene('2', '', [file('3', '/d/b1.mp4')])];
  const re = N.compile('\\d', false).re;
  const calls = [];
  const res = await N.applyRename(N.planRename(N.findMatches(ss, re), re, '', ss), async (q, v) => { calls.push(v.input.ids[0]); if (v.input.ids[0] === '3') throw new Error('boom'); });
  assert.deepEqual(calls, ['3']);
  assert.deepEqual(res.map((r) => r.error), ['two files get this name', 'two files get this name', 'boom']);
});
