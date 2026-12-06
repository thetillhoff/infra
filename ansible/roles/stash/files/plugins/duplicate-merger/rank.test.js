const test = require('node:test');
const assert = require('node:assert');
const { pickKeeper, findConflicts, unionIds, resolutionBand } = require('./rank.js');

let n = 0;
const file = (o) => ({ id: ++n, width: 1280, height: 720, duration: 600, frame_rate: 30, bit_rate: 500000, size: 1e8, audio_codec: 'aac', mod_time: '2026-01-01', ...o });
const scene = (f, o = {}) => ({ id: String(f.id), rating100: 0, files: [f], ...o });
const run = (files, o) => pickKeeper(files.map((f) => scene(f, o)));

test('higher resolution below 1080 wins', () => {
  const a = file({ width: 854, height: 480 }), b = file({});
  const r = run([a, b]);
  assert.equal(r.keeper.file.id, b.id);
  assert.equal(r.manual, null);
});

test('1080p next to 480p resolves to 1080p', () => {
  const a = file({ width: 854, height: 480 }), b = file({ width: 1920, height: 1080 });
  const r = run([a, b]);
  assert.equal(r.keeper.file.id, b.id);
  assert.equal(r.manual, null);
});

test('720p next to 1080p needs a human; target picks the suggestion', () => {
  const a = file({}), b = file({ width: 1920, height: 1080 });
  const low = run([a, b]);
  assert.ok(low.manual);
  assert.equal(low.keeper.file.id, a.id);
  const hi = pickKeeper([scene(a, { rating100: 100 }), scene(b)]);
  assert.ok(hi.manual);
  assert.equal(hi.keeper.file.id, b.id);
});

test('portrait uses the short side', () => {
  const a = file({ width: 720, height: 1280 }), b = file({ width: 480, height: 854 });
  assert.equal(run([a, b]).keeper.file.id, a.id);
});

test('a truncated file loses', () => {
  const a = file({ duration: 100 }), b = file({ duration: 600, bit_rate: 1000 });
  assert.equal(run([a, b]).keeper.file.id, b.id);
});

test('audio beats no audio', () => {
  const a = file({ audio_codec: null }), b = file({});
  assert.equal(run([a, b]).keeper.file.id, b.id);
});

test('frame rate above 30 is a tie; 24 loses to 30', () => {
  const a = file({ frame_rate: 40, size: 3e8 }), b = file({ frame_rate: 30 });
  assert.equal(run([a, b]).keeper.file.id, b.id); // tie on fps, then smaller size
  const c = file({ frame_rate: 24 }), d = file({ frame_rate: 30, size: 9e8 });
  assert.equal(run([c, d]).keeper.file.id, d.id);
});

// The cap is the bottom of the "ok" band: 2.5 times the lean limit, so 875 kb/s for hevc at 720p.
test('bitrate counts up to the ok band, then size decides', () => {
  const a = file({ bit_rate: 200000, size: 1e6 }), b = file({ bit_rate: 500000, size: 9e8 });
  assert.equal(run([a, b]).keeper.file.id, b.id); // 200k is starved
  const c = file({ bit_rate: 1000000, size: 1e8 }), d = file({ bit_rate: 2000000, size: 9e8 });
  assert.equal(run([c, d]).keeper.file.id, c.id); // both ok: smaller wins
});

test('a file rated low loses to a file rated ok, also when the ok file is larger', () => {
  const low = file({ bit_rate: 700000, size: 1e6 }), ok = file({ bit_rate: 1200000, size: 9e8 });
  assert.equal(run([low, ok]).keeper.file.id, ok.id);
});

test('the codec factor applies before the cap: h264 needs more bits for the same rating', () => {
  const h264 = file({ video_codec: 'h264', bit_rate: 1000000, size: 1e6 }); // 714k after the factor
  const hevc = file({ video_codec: 'hevc', bit_rate: 800000, size: 9e8 });
  assert.equal(run([h264, hevc]).keeper.file.id, hevc.id);
  const h264big = file({ video_codec: 'h264', bit_rate: 1500000, size: 9e8 }); // 1071k after the factor: capped
  const hevcok = file({ video_codec: 'hevc', bit_rate: 900000, size: 1e6 }); // capped too
  assert.equal(run([h264big, hevcok]).keeper.file.id, hevcok.id); // both ok: smaller wins
});

test('last tiebreakers: older, then lower id', () => {
  const a = file({ mod_time: '2026-03-01' }), b = file({ mod_time: '2026-01-01' });
  assert.equal(run([a, b]).keeper.file.id, b.id);
  const c = file({}), d = file({});
  assert.equal(run([d, c]).keeper.file.id, c.id);
});

test('one scene with several files is ranked per file', () => {
  const a = file({ width: 854, height: 480 }), b = file({});
  const r = pickKeeper([{ id: '1', rating100: 0, files: [a, b] }]);
  assert.equal(r.keeper.file.id, b.id);
  assert.equal(r.losers.length, 1);
});

test('conflicts only when both sides have a different value', () => {
  const k = { id: '1', title: 'A', date: '2020-01-01', rating100: 0, studio: { id: '1', name: 'S' }, performers: [{ id: '1', name: 'P' }] };
  const o = { id: '2', title: 'B', date: '', rating100: 80, studio: null, performers: [{ id: '2', name: 'Q' }] };
  const c = findConflicts(k, [o]).map((x) => x.field).sort();
  assert.deepEqual(c, ['performers', 'title']);
});

test('performers union keeps every id', () => {
  const k = { id: '1', performers: [{ id: '1' }] }, o = { id: '2', performers: [{ id: '2' }, { id: '1' }] };
  assert.deepEqual(unionIds([k, o], 'performers').sort(), ['1', '2']);
});

test('a file above 1080 loses to its shrunk copy', () => {
  const old = file({ width: 3222, height: 1660, bit_rate: 60e6, size: 4e9, video_codec: 'h264' }), shrunk = file({ width: 1398, height: 720, bit_rate: 930000, size: 6e7 });
  const r = run([old, shrunk]);
  assert.equal(r.keeper.file.id, shrunk.id);
  assert.equal(r.manual, null);
  assert.ok(r.trail.includes('already shrunk'));
});

test('only files above 1080 still need a human', () => {
  const r = run([file({ width: 3840, height: 2160 }), file({ width: 2560, height: 1440 })]);
  assert.ok(r.manual);
});

test('bitrate band is relative to the resolution and the codec', () => {
  const { bitrateBand } = require('./rank.js');
  const hevc720 = (kbps, o) => file({ width: 1280, height: 720, bit_rate: kbps * 1000, video_codec: 'hevc', ...o });
  assert.equal(bitrateBand(hevc720(930)), 'ok'); // 2.7x the limit
  assert.equal(bitrateBand(hevc720(200)), 'very low');
  assert.equal(bitrateBand(hevc720(2360)), 'high');
  assert.equal(bitrateBand(hevc720(5000)), 'very high');
  assert.equal(bitrateBand(hevc720(1450, { video_codec: 'h264' })), 'ok'); // 4.1x raw, 3x after the codec factor
  assert.equal(bitrateBand(hevc720(2300, { video_codec: 'h264' })), 'ok'); // 6.6x raw, 4.7x after the factor
  assert.equal(bitrateBand(hevc720(2300, { video_codec: 'mpeg4' })), 'high'); // other codecs count as hevc
  assert.equal(bitrateBand(file({ width: 3222, height: 1660, bit_rate: 60.8e6, video_codec: 'h264' })), 'very high');
  assert.equal(bitrateBand(file({ bit_rate: 0 })), null);
});

// ---- file similarity inside one scene ----
const fpFile = (id, phash, oshash) => ({ id, fingerprints: [...(phash ? [{ type: 'phash', value: phash }] : []), ...(oshash ? [{ type: 'oshash', value: oshash }] : [])] });

test('phashDistance counts the differing bits of two hex phashes', () => {
  const { phashDistance } = require('./rank.js');
  assert.strictEqual(phashDistance('d5802a7f807faa55', 'd5802a7f807faa55'), 0);
  assert.strictEqual(phashDistance('d5802a7f807faa55', 'd5802a7f807faa54'), 1);
  assert.strictEqual(phashDistance('0000000000000000', 'ffffffffffffffff'), 64);
  assert.strictEqual(phashDistance(null, 'ffffffffffffffff'), null);
});

test('distance bands follow the accuracy levels of Stash: 0, 4, 8', () => {
  const { distanceBand } = require('./rank.js');
  assert.deepStrictEqual([0, 1, 4, 5, 8, 9, 64].map(distanceBand), ['same', 'close', 'close', 'similar', 'similar', 'differs', 'differs']);
});

// ---- files that are missing on disk ----
test('a missing file never wins, even when it is longer and larger', () => {
  const gone = file({ width: 1920, height: 1080, duration: 900, missing: true });
  const here = file({});
  const r = run([gone, here]);
  assert.equal(r.keeper.file.id, here.id);
  assert.ok(r.trail.includes('exists on disk'));
  assert.equal(r.manual, null);
});

test('a missing file loses inside a scene with several files', () => {
  const gone = file({ width: 1920, height: 1080, missing: true });
  const here = file({});
  const r = pickKeeper([{ id: '1', rating100: 0, files: [gone, here] }]);
  assert.equal(r.keeper.file.id, here.id);
});

test('a group where every file is missing needs a human', () => {
  const r = run([file({ missing: true }), file({ missing: true })]);
  assert.match(r.manual, /exists on disk|no file/);
});

test('a file with no missing flag counts as present', () => {
  const r = run([file({ width: 854, height: 480 }), file({})]);
  assert.ok(!r.trail.includes('exists on disk'));
});

test('a file without dimensions or bit rate does not break the bitrate rule', () => {
  const a = file({ width: 0, height: 0, bit_rate: 0 }), b = file({});
  assert.ok(run([a, b]).keeper);
});

// ---- order by the size of the files ----
test('totalSize adds the files of all scenes', () => {
  const { totalSize } = require('./rank.js');
  assert.strictEqual(totalSize([{ files: [{ size: 5 }, { size: 7 }] }, { files: [{ size: 10 }] }, { files: [] }, {}]), 22);
  assert.strictEqual(totalSize([{ files: [{ size: null }] }]), 0);
});

test('sortBySize puts the largest first and keeps the order of equal sizes', () => {
  const { sortBySize } = require('./rank.js');
  const items = [{ n: 'a', s: 5 }, { n: 'b', s: 9 }, { n: 'c', s: 5 }, { n: 'd', s: 1 }];
  assert.deepStrictEqual(sortBySize(items, (x) => x.s).map((x) => x.n), ['b', 'a', 'c', 'd']);
  assert.deepStrictEqual(items.map((x) => x.n), ['a', 'b', 'c', 'd']); // the input stays as it was
});

test('the bitrate rating follows the frame rate: bits per frame count', () => {
  const { bitrateBand } = require('./rank.js');
  const hevc = (kbps, fps) => file({ bit_rate: kbps * 1000, frame_rate: fps, video_codec: 'hevc' });
  assert.equal(bitrateBand(hevc(930, 30)), 'ok');
  assert.equal(bitrateBand(hevc(930, 60)), 'very low'); // 1.3x the limit of 60 fps
  assert.equal(bitrateBand(hevc(1860, 60)), 'ok');
  assert.equal(bitrateBand(hevc(465, 15)), 'ok');
  assert.equal(bitrateBand(file({ bit_rate: 930000, frame_rate: 0, video_codec: 'hevc' })), 'ok'); // unknown rate counts as 30
});

test('bandWithoutCodec names the band only when the codec alone keeps the file below ok', () => {
  const { bandWithoutCodec } = require('./rank.js');
  const f = (kbps, codec) => file({ bit_rate: kbps * 1000, video_codec: codec });
  assert.equal(bandWithoutCodec(f(1030, 'h264')), 'ok'); // 2.9x raw, 2.1x after the factor: low
  assert.equal(bandWithoutCodec(f(920, 'hevc')), null); // no codec factor
  assert.equal(bandWithoutCodec(f(1470, 'h264')), null); // ok with the factor too
  assert.equal(bandWithoutCodec(f(500, 'h264')), null); // low even without the factor
});

test('resolution band: below 720 low, 720 to 1080 ok, above high, by the short side', () => {
  const band = (width, height) => resolutionBand({ width, height });
  assert.equal(band(854, 480), 'low');
  assert.equal(band(1278, 718), 'low');
  assert.equal(band(1280, 720), 'ok');
  assert.equal(band(720, 1280), 'ok'); // portrait
  assert.equal(band(1920, 1080), 'ok');
  assert.equal(band(1920, 1088), 'ok'); // the padded 1080p of some encoders
  assert.equal(band(2560, 1440), 'high');
  assert.equal(band(0, 0), null);
});

// ---- performer names in a file name or title ----
{
  const { nameHits } = require('./rank.js');
  const hit = (text, names) => nameHits(text, names).map(([a, b]) => text.slice(a, b));

  test('a performer name is found whatever the case and the separators are', () => {
    for (const text of ['x Allie James y', 'x_allie_james_480p', 'x.ALLIE.JAMES.y', 'x alliejames y', 'allie - james']) assert.equal(hit(text, ['Allie James']).length, 1, text);
    assert.deepEqual(hit('x_allie_james_480p', ['Allie James']), ['allie_james']);
  });

  test('no typo counts: a different spelling is another name', () => {
    assert.deepEqual(hit('Anghela Smith', ['Angela Smith']), []);
    assert.deepEqual(hit('Veronica Avlov', ['Veronica Avluv']), []);
    assert.deepEqual(hit('allie janes', ['Allie James']), []);
  });

  test('the parts of a name can come in any order', () => {
    assert.deepEqual(hit('x James_Allie y', ['Allie James']), ['James_Allie']);
    assert.deepEqual(hit('x lastname-firstname y', ['Firstname Lastname']), ['lastname-firstname']);
    assert.deepEqual(hit('Lee Ann Marie', ['Ann Marie Lee']), ['Lee Ann Marie']);
    assert.deepEqual(hit('Ann Lee Marie', ['Ann Marie Lee']), ['Ann Lee Marie']);
    assert.deepEqual(hit('Ann Lee and Marie', ['Ann Marie Lee']), []); // the parts stay next to each other
  });

  test('only full names, at word ends, and each place once', () => {
    assert.deepEqual(hit('James and Allie', ['Allie James']), []);
    assert.deepEqual(hit('xannleeds', ['Ann Lee']), []); // inside other letters: only a long name
    assert.deepEqual(hit('Lexy and Al', ['Al', 'Lexy']), ['Lexy']); // a name under four letters is too common
    assert.deepEqual(hit('Allie James', ['Allie James', 'allie james', 'James']), ['Allie James']);
  });
}

// ---- performers, tags and studio that the keep window starts with ----
test('prefill: performers of the scenes and every name or alias match, tags of all scenes once', () => {
  const { prefill } = require('./rank.js');
  const scenes = [
    { id: '1', title: '', performers: [{ id: 'p9' }], tags: [{ id: 't1' }, { id: 't2' }], studio: null, files: [{ id: '10', basename: 'allie_james_and_lexy.mp4', path: '/data/allie_james_and_lexy.mp4' }] },
    { id: '2', title: 'Veronica Avluv', performers: [], tags: [{ id: 't2' }], studio: { id: 's2' }, files: [{ id: '20', basename: 'x.mp4', path: '/data/x.mp4' }] },
  ];
  const people = [
    { id: 'p1', name: 'Allie James', alias_list: [] },
    { id: 'p2', name: 'Alexis', alias_list: ['Lexy'] },
    { id: 'p3', name: 'Other', alias_list: ['Lexy'] }, // the same alias: both
    { id: 'p4', name: 'Veronica Avluv', alias_list: [] },
    { id: 'p5', name: 'Nobody Here', alias_list: [] },
  ];
  assert.deepEqual(prefill(scenes, '10', people), { performerIds: ['p9', 'p1', 'p2', 'p3', 'p4'], tagIds: ['t1', 't2'], studioId: 's2' });
});

// ---- names that are written without spaces ----
{
  const { nameHits } = require('./rank.js');
  const hit = (text, names) => nameHits(text, names).map(([a, b]) => text.slice(a, b));

  test('a long name is found inside other letters, also across separators', () => {
    assert.deepEqual(hit('foofirstnamelastnamebar', ['Firstname Lastname']), ['firstnamelastname']);
    assert.deepEqual(hit('foolastnamefirstnamebar', ['Firstname Lastname']), ['lastnamefirstname']);
    assert.deepEqual(hit('xx_allie_jamesbar.mp4', ['Allie James']), ['allie_james']);
    assert.deepEqual(hit('ALLIEJAMES', ['allie james']), ['ALLIEJAMES']);
  });

  test('a short name is not searched inside other letters', () => {
    assert.deepEqual(hit('hannleeds', ['Ann Lee']), []); // 6 letters
    assert.deepEqual(hit('foolexybar', ['Lexy']), []);
  });

  test('one place gets one range, the longest', () => {
    assert.deepEqual(hit('allie james', ['Allie James', 'AllieJames']), ['allie james']);
  });
}

test('a name of five letters or more is found at the start or the end of other letters, not inside', () => {
  const { nameHits } = require('./rank.js');
  const hit = (text, names) => nameHits(text, names).map(([a, b]) => text.slice(a, b));
  assert.deepEqual(hit('taliapregnanthdplus', ['Talia']), ['talia']);
  assert.deepEqual(hit('hdplustalia', ['Talia']), ['talia']);
  assert.deepEqual(hit('xxtaliaxx', ['Talia']), []);
  assert.deepEqual(hit('annalise_x', ['Anna']), []); // four letters: still too common
});

test('prefill: the studio comes from titles, file names and folders when no scene has one', () => {
  const { prefill } = require('./rank.js');
  const file = (id, path) => ({ id, path, basename: path.split('/').pop() });
  const scenes = [{ id: '1', title: '', performers: [], tags: [], studio: null, files: [file('10', '/data/new/x.mp4'), file('11', '/data/Brazzers Exxtra/y.mp4')] }];
  const studios = [{ id: 's1', name: 'Brazzers', aliases: [] }, { id: 's2', name: 'Brazzers Exxtra', aliases: [] }, { id: 's3', name: 'Other', aliases: [] }];
  assert.equal(prefill(scenes, '10', [], studios).studioId, 's2'); // the longest name wins
  scenes[0].studio = { id: 's3' };
  assert.equal(prefill(scenes, '10', [], studios).studioId, 's3'); // a set studio stays
  const folder = [{ id: '2', title: '', performers: [], tags: [], studio: null, files: [file('20', '/data/roxy raye [anal]/a.mp4')] }];
  assert.deepEqual(prefill(folder, '20', [{ id: 'p', name: 'Roxy Raye', alias_list: [] }]).performerIds, ['p']);
});

test('nameDifferences marks the characters that differ in names that are alike', () => {
  const { nameDifferences } = require('./rank.js');
  const a = 'good karma - throated', b = 'good karma - thraoted';
  const [ra, rb] = nameDifferences([a, b]);
  assert.deepEqual(ra.map(([s, e]) => a.slice(s, e)), ['o']);
  assert.deepEqual(rb.map(([s, e]) => b.slice(s, e)), ['a']);
  assert.deepEqual(nameDifferences(['abc def ghi', 'zzz yyy xxx']), [[], []]); // too little in common
  assert.deepEqual(nameDifferences(['same', 'same']), [[], []]);
});
