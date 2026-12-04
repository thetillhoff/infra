const test = require('node:test');
const assert = require('node:assert');
const { buildBlocks, verdict, pageParams, clampPage } = require('./groups.js');

const file = (id, o = {}) => ({ id, duration: 600, size: 1, ...o, fingerprints: [{ type: 'phash', value: o.ph ?? 'ff00' }, { type: 'oshash', value: o.os ?? id }].filter((x) => x.value) });
const sc = (id, ...files) => ({ id, files });

test('groups that share a scene become one block, largest first', () => {
  const a = sc('1', file('10')), b = sc('2', file('20')), c = sc('3', file('30'));
  const big = sc('4', file('40', { size: 50 }), file('41', { size: 50 }));
  const blocks = buildBlocks([[a, b], [b, c]], [big, a]);
  assert.deepEqual(blocks.map((x) => x.scenes.map((s) => s.id).sort()), [['4'], ['1', '2', '3']]);
  assert.equal(blocks[0].files.length, 2);
  assert.equal(blocks[0].files[0].scene.id, '4');
});
test('a scene with several files in a duplicate group is listed once', () => {
  const multi = sc('1', file('10'), file('11'));
  const blocks = buildBlocks([[multi, sc('2', file('20'))]], [multi]);
  assert.equal(blocks.length, 1);
  assert.deepEqual(blocks[0].files.map((x) => x.file.id), ['10', '11', '20']);
});
test('a scene without a second file makes no block of its own', () => {
  assert.deepEqual(buildBlocks([], [sc('1', file('10'))]), []);
});
test('verdicts', () => {
  const key = (...fs) => verdict(fs).key;
  assert.equal(key(file('1', { os: 'a' }), file('2', { os: 'a', duration: 700 })), 'identical');
  assert.equal(key(file('1'), file('2', { duration: 603 })), 'length');
  assert.equal(key(file('1'), file('2', { ph: '' })), 'no-phash');
  assert.equal(key(file('1', { ph: '0' }), file('2', { ph: 'f' }), file('3', { ph: 'ff' })), 'picture');
  assert.equal(key(file('1', { ph: '0' }), file('2', { ph: 'f' }), file('3', { duration: 602, ph: '3' })), 'same');
});
test('only identical and same get a suggestion', () => {
  assert.deepEqual(verdict([file('1'), file('2')]), { key: 'same', label: 'Same video', suggest: true });
  assert.deepEqual(verdict([file('1'), file('2', { duration: 700 })]), { key: 'length', label: 'Check: length differs', suggest: false });
});

test('page parameters have the native defaults', () => {
  assert.deepEqual(pageParams(''), { distance: 0, durationDiff: 1, size: 20, page: 1 });
  assert.deepEqual(pageParams('?distance=8&durationDiff=-1&size=50&page=3'), { distance: 8, durationDiff: -1, size: 50, page: 3 });
  assert.deepEqual(pageParams('?distance=x&size=0&page=-2'), { distance: 0, durationDiff: 1, size: 20, page: 1 });
});
test('a page past the end shows the last page', () => {
  assert.equal(clampPage(2, 10, 10), 1);
  assert.equal(clampPage(2, 11, 10), 2);
  assert.equal(clampPage(1, 0, 10), 1);
});
