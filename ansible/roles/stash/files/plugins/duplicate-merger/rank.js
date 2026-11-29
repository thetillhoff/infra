// Pure decision logic of the duplicate plugin. No DOM, no network: loaded by the page and by the tests.
// A candidate is one file of one scene. Rules run in order; each keeps only the best survivors.
(function (root) {
  'use strict';

  const MAX_FPS = 30; // same cap as `video shrink`
  const LIMIT_FPS = 30; // the frame rate at which the lean limit was measured
  const DUR_TOLERANCE = 2; // seconds, same as `video`
  const LEAN_KBPS_720 = 350; // same as `video`: at 720p a bitrate above this is "enough"
  const HD = 1080;
  const SD = 720;

  const shortSide = (f) => Math.min(f.width || 0, f.height || 0);
  const fpsOf = (f) => Math.min(f.frame_rate || 0, MAX_FPS);
  const leanBps = (f) => (LEAN_KBPS_720 * 1000 * shortSide(f) ** 2) / (SD * SD);
  // The lean limit was measured on hevc, so other codecs count as hevc. h264 needs more bits for the same quality.
  const CODEC_FACTOR = { h264: 1.4 };
  const BANDS = [['very low', 1.5], ['low', 2.5], ['ok', 6], ['high', 12], ['very high', Infinity]];
  // The limit was measured at 30 fps. The bits per frame count, so a file at 60 fps needs twice the bits for the same rating.
  const fpsFactor = (f) => (f.frame_rate || LIMIT_FPS) / LIMIT_FPS;
  const codecFactor = (f) => CODEC_FACTOR[f.video_codec] || 1;
  const bitrateRatio = (f) => (f.bit_rate || 0) / leanBps(f) / codecFactor(f) / fpsFactor(f);
  const bandOf = (ratio) => BANDS.find(([, hi]) => ratio < hi)[0];
  const bitrateBand = (f) => (f.bit_rate && shortSide(f) ? bandOf(bitrateRatio(f)) : null);
  // The band the file would have without the codec factor, when only the codec keeps it below "ok". Else null.
  const OK_BAND = 'ok';
  const bandWithoutCodec = (f) => {
    const band = bitrateBand(f);
    if (!band || codecFactor(f) === 1) return null;
    const plain = bandOf(bitrateRatio(f) * codecFactor(f));
    const rank = (b) => BANDS.findIndex(([name]) => name === b);
    return rank(band) < rank(OK_BAND) && rank(plain) >= rank(OK_BAND) ? plain : null;
  };
  // More bits help only up to the bottom of the "ok" band, so the ranking and the rating agree.
  const OK_FROM = BANDS[1][1];
  const bitrateOf = (f) => (shortSide(f) ? Math.min(bitrateRatio(f), OK_FROM) : 0);
  const resClass = (s) => (s >= 1000 ? HD : s >= 600 ? SD : 0);

  function candidates(scenes) {
    return scenes.flatMap((scene) => (scene.files || []).map((file) => ({ scene, file })));
  }

  // Keep the survivors whose key is within `tol` of the best key (higher is better).
  function best(list, key, tol = 0) {
    const top = Math.max(...list.map(key));
    return list.filter((c) => key(c) >= top - tol);
  }

  // Target short side of a group: HD when any scene is rated high enough, else SD.
  function targetSide(scenes, ratingForHd) {
    return scenes.some((s) => (s.rating100 || 0) >= ratingForHd) ? HD : SD;
  }

  const RULES = [
    // `missing` is set by the page when the stream of the primary file answers 404; unknown counts as present.
    ['exists on disk', (l) => best(l, (c) => (c.file.missing ? 0 : 1))],
    ['longer duration', (l) => best(l, (c) => c.file.duration || 0, DUR_TOLERANCE)],
    ['has audio', (l) => best(l, (c) => (c.file.audio_codec ? 1 : 0))],
    ['higher frame rate (up to 30)', (l) => best(l, (c) => fpsOf(c.file), 0.5)],
    ['higher bitrate (up to "ok")', (l) => best(l, (c) => bitrateOf(c.file), 0)],
    ['smaller file', (l) => best(l, (c) => -(c.file.size || 0))],
    ['older file', (l) => best(l, (c) => -new Date(c.file.mod_time || 0).getTime())],
    ['lower file id', (l) => best(l, (c) => -Number(c.file.id))],
  ];

  // Resolution rule: bigger wins, except a group that holds both an HD and an SD file
  // needs a human. `target` only picks which of the two is suggested.
  function byResolution(list, target) {
    const fits = list.filter((c) => shortSide(c.file) <= HD + 15);
    if (fits.length && fits.length < list.length) return { ...byResolution(fits, target), label: 'already shrunk' };
    const top = Math.max(...list.map((c) => shortSide(c.file)));
    if (top > HD + 15) return { survivors: list.filter((c) => shortSide(c.file) === top), manual: 'short side above 1080 - run video shrink first' };
    const classes = new Set(list.map((c) => resClass(shortSide(c.file))).filter(Boolean));
    if (classes.size > 1) {
      const want = list.filter((c) => resClass(shortSide(c.file)) === target);
      return { survivors: want.length ? want : list, manual: 'both 720p and 1080p present' };
    }
    if (classes.size === 1) return { survivors: list.filter((c) => resClass(shortSide(c.file))), manual: null };
    return { survivors: best(list, (c) => shortSide(c.file), 8), manual: null };
  }

  // -> {keeper, losers, manual, trail}. `manual` is a reason string when a human must confirm.
  function pickKeeper(scenes, opts = {}) {
    const target = targetSide(scenes, opts.ratingForHd ?? 100);
    let list = candidates(scenes);
    const trail = [];
    let manual = null;
    const step = (name, fn) => {
      if (list.length < 2) return;
      const next = fn(list);
      if (next.length < list.length) trail.push(name);
      list = next;
    };
    for (const [name, fn] of RULES.slice(0, 3)) step(name, fn);
    if (list.length > 1) {
      const r = byResolution(list, target);
      if (r.survivors.length < list.length) trail.push(r.label || 'higher resolution');
      list = r.survivors;
      manual = r.manual;
    }
    for (const [name, fn] of RULES.slice(3)) step(name, fn);
    if (candidates(scenes).every((c) => c.file.missing)) manual = 'no file of this group exists on disk';
    const keeper = list[0];
    const losers = candidates(scenes).filter((c) => c.file.id !== keeper.file.id);
    return { keeper, losers, manual, trail, target };
  }

  const SINGLE = ['title', 'code', 'details', 'director', 'date', 'rating100'];
  const idsOf = (xs) => (xs || []).map((x) => String(x.id)).sort();

  // Fields where two scenes both have a value and the values differ.
  // Tags, URLs, galleries and stash IDs are unioned without asking; performers and
  // single-value fields are flagged. `proposal` is what a plain confirm would write.
  function findConflicts(keeperScene, otherScenes) {
    const out = [];
    const all = [keeperScene, ...otherScenes];
    for (const f of SINGLE) {
      const vals = all.filter((s) => s[f] != null && s[f] !== '' && s[f] !== 0);
      if (new Set(vals.map((s) => String(s[f]))).size > 1)
        out.push({ field: f, values: vals.map((s) => ({ scene: s.id, value: s[f] })), proposal: keeperScene[f] ?? vals[0][f] });
    }
    const studios = all.filter((s) => s.studio);
    if (new Set(studios.map((s) => s.studio.id)).size > 1)
      out.push({ field: 'studio', values: studios.map((s) => ({ scene: s.id, value: s.studio.name })), proposal: (keeperScene.studio || studios[0].studio).id });
    const withPerf = all.filter((s) => (s.performers || []).length);
    if (new Set(withPerf.map((s) => idsOf(s.performers).join(','))).size > 1) {
      const union = [...new Set(withPerf.flatMap((s) => idsOf(s.performers)))];
      out.push({ field: 'performers', values: withPerf.map((s) => ({ scene: s.id, value: (s.performers || []).map((p) => p.name).join(', ') })), proposal: union });
    }
    return out;
  }

  // Ids that sceneUpdate must put on the keeper scene so nothing is lost.
  function unionIds(scenes, field) {
    return [...new Set(scenes.flatMap((s) => idsOf(s[field])))];
  }

  // ---- how alike the files of one scene are ----------------------------------------------------
  const fingerprint = (file, type) => (file.fingerprints || []).find((x) => x.type === type)?.value ?? null;

  // Bits that differ between two hex phashes, or null when one is missing.
  function phashDistance(a, b) {
    if (!a || !b) return null;
    let x = BigInt('0x' + a) ^ BigInt('0x' + b);
    let n = 0;
    for (; x; x >>= 1n) n += Number(x & 1n);
    return n;
  }

  // Same steps as the accuracy levels of the native Duplicate Checker: exact 0, high 4, medium 8.
  const PHASH_BANDS = [[0, 'same'], [4, 'close'], [8, 'similar'], [Infinity, 'differs']];

  // Per file: the distance to the nearest other file of the scene, its band, and whether another
  // file has the same oshash (a byte-identical copy). Nearest, so a file that matches one other file is fine.
  function fileSimilarity(files) {
    return files.map((f) => {
      const others = files.filter((o) => o.id !== f.id);
      const ds = others.map((o) => phashDistance(fingerprint(f, 'phash'), fingerprint(o, 'phash'))).filter((d) => d !== null);
      const distance = ds.length ? Math.min(...ds) : null;
      const oshash = fingerprint(f, 'oshash');
      return {
        id: f.id, phash: fingerprint(f, 'phash'), oshash, distance,
        band: distance === null ? null : PHASH_BANDS.find(([max]) => distance <= max)[1],
        sameOshash: !!oshash && others.some((o) => fingerprint(o, 'oshash') === oshash),
      };
    });
  }

  // ---- order by size: the groups that free the most space come first -----------------------------
  const totalSize = (scenes) => scenes.reduce((n, s) => n + (s.files || []).reduce((m, f) => m + (f.size || 0), 0), 0);
  const sortBySize = (list, sizeOf) => list.map((x, i) => ({ x, i, size: sizeOf(x) })).sort((a, b) => b.size - a.size || a.i - b.i).map((e) => e.x);

  const api = { totalSize, sortBySize, phashDistance, fileSimilarity, pickKeeper, findConflicts, unionIds, targetSide, shortSide, leanBps, bitrateRatio, bitrateBand, bandWithoutCodec, BANDS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.DupRank = api;
})(typeof window !== 'undefined' ? window : globalThis);
