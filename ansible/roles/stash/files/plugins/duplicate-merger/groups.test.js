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

// ---- automode: one file is on the disk, all others are missing ----
{
  const { autoPicks } = require('./groups.js');
  const file = (id, missing, phash = 'ffffffffffffffff') => ({ id, missing, duration: 600, fingerprints: [{ type: 'oshash', value: `o${id}` }, { type: 'phash', value: phash }] });
  const scene = (id, files, o = {}) => ({ id, title: '', performers: [], files, ...o });
  const block = (...scenes) => ({ scenes, files: scenes.flatMap((s) => s.files.map((f) => ({ scene: s, file: f }))) });

  test('automode takes a block with exactly one file on the disk', () => {
    const picks = autoPicks([block(scene('1', [file('10', true), file('11', false)])), block(scene('2', [file('20', true)]), scene('3', [file('30', false)]))]);
    assert.deepEqual(picks.map((p) => [p.keep.file.id, p.drop.map((d) => d.file.id)]), [['11', ['10']], ['30', ['20']]]);
  });

  test('a missing file is not compared', () => {
    const { verdict } = require('./groups.js');
    const gone = { ...file('60', true, '0000000000000000'), duration: 100 };
    assert.deepEqual(verdict([file('50', false), gone]), { key: 'only', label: 'Only one file exists', suggest: true });
    assert.equal(verdict([file('50', false), file('51', false), gone]).key, 'same');
    assert.equal(autoPicks([block(scene('5', [file('50', false)]), scene('6', [gone]))]).length, 1);
  });

  test('automode leaves every other block', () => {
    assert.deepEqual(autoPicks([
      block(scene('1', [file('10', false), file('11', false), file('12', true)])), // two files exist
      block(scene('2', [file('20', true), file('21', true)])), // none exists
      block(scene('3', [file('30', false)], { title: 'a' }), scene('4', [file('40', true)], { title: 'b' })), // metadata differs
    ]), []);
  });
}
