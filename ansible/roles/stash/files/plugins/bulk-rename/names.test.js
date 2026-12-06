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

test('syncGroups: the title wins -> moveFiles keeps folder and extension', () => {
  const [m] = N.mismatches([scene('1', 'New', [file('10', '/d/sub/old.mkv')])]);
  const [[op]] = N.syncGroups([m], new Map([['1', 'title']]));
  assert.deepEqual([op.query, op.variables], [N.Q.move, { input: { ids: ['10'], destination_folder: '/d/sub', destination_basename: 'New.mkv' } }]);
});

test('syncGroups: the file name wins -> the title is set; a row without a choice gives nothing', () => {
  const [m] = N.mismatches([scene('1', 'New', [file('10', '/d/old.mkv')])]);
  const [[op]] = N.syncGroups([m], new Map([['1', 'file']]));
  assert.deepEqual([op.query, op.variables], [N.Q.title, { input: { id: '1', title: 'old' } }]);
  assert.deepEqual(N.syncGroups([m], new Map()), []);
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

test('renameGroups: move, then the title only when it equaled the old name', () => {
  const { re } = N.compile('\\s\\[x\\]', false);
  const groups = N.renameGroups(N.planRename(N.findMatches(scenes, re), re, '', scenes));
  assert.deepEqual(groups.map((g) => g.map((o) => (o.query === N.Q.move ? 'move' : 'title'))), [['move', 'title'], ['move'], ['move']]); // scene 2 has two files: its title stays
});

test('renameGroups: a file with a problem gets no operation', () => {
  const ss = [scene('1', '', [file('1', '/d/a1.mp4'), file('2', '/d/a2.mp4')])];
  const re = N.compile('\\d', false).re;
  assert.deepEqual(N.renameGroups(N.planRename(N.findMatches(ss, re), re, '', ss)), []);
});

test('syncGroups: a custom name renames the files (extension kept, numbered) and sets the title, in one group', () => {
  const [m] = N.mismatches([scene('1', 'Movie', [file('11', '/d/a/Artist.mkv'), file('12', '/d/a/Artist 2.mp4')])]);
  const [group, ...rest] = N.syncGroups([m], new Map([['1', { custom: ' Artist - Movie ' }]]));
  assert.equal(rest.length, 0);
  assert.deepEqual(group.map((o) => o.variables.input.destination_basename || o.variables.input.title), ['Artist - Movie 1.mkv', 'Artist - Movie 2.mp4', 'Artist - Movie']);
  assert.equal(group[2].query, N.Q.title); // the title comes last
});

test('syncGroups: a custom name that is empty or only bad characters gives nothing', () => {
  const [m] = N.mismatches([scene('1', 'Movie', [file('11', '/d/a/x.mkv')])]);
  assert.deepEqual(N.syncGroups([m], new Map([['1', { custom: '  ' }]])), []);
  assert.deepEqual(N.syncGroups([m], new Map([['1', { custom: '/?' }]])), []);
});

test('syncGroups: a file that already has the custom name is not moved', () => {
  const [m] = N.mismatches([scene('1', 'Movie', [file('11', '/d/a/Custom.mkv')])]);
  const [group] = N.syncGroups([m], new Map([['1', { custom: 'Custom' }]]));
  assert.deepEqual(group.map((o) => o.query), [N.Q.title]);
});

test('saved renames: parse ignores bad data, add ignores a duplicate, remove drops one', () => {
  assert.deepEqual(N.parseSaved('not json'), []);
  assert.deepEqual(N.parseSaved('[{"p":"a","r":"b"},{"x":1},"s"]'), [{ p: 'a', r: 'b', i: false }]);
  const one = N.addRule([], { p: 'a', r: '', i: false });
  assert.deepEqual(N.addRule(one, { p: 'a', r: '' }), one);
  assert.equal(N.addRule(one, { p: 'a', r: '', i: true }).length, 2);
  assert.deepEqual(N.removeRule(one, { p: 'a', r: '' }), []);
});

test('planRules: each rule sees the result of the one before, and a file gets one plan row', () => {
  const ss = [scene('1', '', [file('1', '/d/Clip [x] (hd).mp4')])];
  const { plan } = N.planRules(ss, [{ p: '\\s*\\[x\\]', r: '' }, { p: '\\s*\\(hd\\)$', r: ' HD' }]);
  assert.deepEqual(plan.map((p) => [p.stem, p.newStem, p.problem]), [['Clip [x] (hd)', 'Clip HD', null]]);
  assert.equal(N.renameGroups(plan).length, 1);
});

test('planRules: a bad pattern gives an error, files that do not change are left out, clashes are marked', () => {
  const ss = [scene('1', '', [file('1', '/d/a1.mp4'), file('2', '/d/a2.mp4'), file('3', '/d/b.mp4')])];
  assert.match(N.planRules(ss, [{ p: '(', r: '' }]).error, /^\(:/);
  const { plan } = N.planRules(ss, [{ p: '\\d', r: '' }]);
  assert.deepEqual(plan.map((p) => p.problem), ['two files get this name', 'two files get this name']);
});

test('a name with two spaces is valid, and stays equal to its title', () => {
  const { planRename, compile, mismatches, validStem } = require('./names.js');
  const scenes = [{ id: '1', title: '', files: [{ id: '10', basename: 'Moore _ Gang.mp4', path: '/d/Moore _ Gang.mp4' }] }];
  const re = compile('_ ', false).re;
  const plan = planRename([{ scene: scenes[0], file: scenes[0].files[0], stem: 'Moore _ Gang', ranges: [] }], re, ' ', scenes);
  assert.equal(plan[0].problem, null);
  assert.equal(plan[0].newStem, 'Moore  Gang');
  assert.deepEqual(mismatches([{ id: '1', title: 'Moore  Gang', files: [{ id: '10', basename: 'Moore  Gang.mp4', path: '/d/x' }] }]), []);
  for (const bad of ['', 'a ', 'a.', 'a/b', 'a?', '  ']) assert.equal(validStem(bad), false, bad);
});
