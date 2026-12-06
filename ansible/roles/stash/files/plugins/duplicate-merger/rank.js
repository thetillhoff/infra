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
  const resolutionBand = (f) => (!shortSide(f) ? null : shortSide(f) < SD ? 'low' : shortSide(f) <= HD + 15 ? 'ok' : 'high');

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
    ['better bit rate rating', (l) => best(l, (c) => bitrateOf(c.file), 0)],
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

  // ---- performer names in a text ------------------------------------------------------------------
  const MIN_NAME = 4; // a shorter name is a common part of other words
  const MIN_EDGE = 5; // letters a name needs before it is also searched at the start or end of other letters
  const MIN_EMBED = 8; // letters a name needs before it is also searched anywhere inside other letters
  const wordsOf = (text) => [...text.matchAll(/[\p{L}\p{N}]+/gu)].map((m) => ({ word: m[0].toLowerCase(), start: m.index, end: m.index + m[0].length }));
  const sameParts = (a, b) => a.length === b.length && [...a].sort().join('|') === [...b].sort().join('|');
  const orders = (parts) => (parts.length < 2 ? [parts] : parts.flatMap((p, i) => orders([...parts.slice(0, i), ...parts.slice(i + 1)]).map((rest) => [p, ...rest])));

  // The letters and digits of a text in lower case, and where each one sits in the text.
  function squash(text) {
    const chars = [];
    const at = [];
    [...text].reduce((i, c) => {
      if (/[\p{L}\p{N}]/u.test(c)) { chars.push(c.toLowerCase()); at.push(i); }
      return i + c.length;
    }, 0);
    return { text: chars.join(''), at };
  }

  // The [start, end) ranges of the names in the text, without overlaps. A name matches as a whole:
  // its parts next to each other in any order, with any separator or none. Case does not matter. A
  // different spelling is another name.
  function nameHits(text, names) {
    const words = wordsOf(text);
    const flat = squash(text);
    const found = [];
    for (const name of names) {
      const parts = wordsOf(name).map((w) => w.word);
      if (parts.join('').length < MIN_NAME) continue;
      words.forEach((w, i) => {
        const run = words.slice(i, i + parts.length);
        if (run.length === parts.length && sameParts(run.map((r) => r.word), parts)) found.push([w.start, run[run.length - 1].end]);
      });
      // Without any separator: a long name is found inside other letters, a shorter one (from MIN_EDGE)
      // only at the start or the end of the text.
      const total = parts.join('').length;
      if (total < MIN_EDGE || parts.length > 4) continue;
      for (const order of orders(parts)) {
        const joined = order.join('');
        const starts = [];
        if (total >= MIN_EMBED) for (let from = flat.text.indexOf(joined); from >= 0; from = flat.text.indexOf(joined, from + joined.length)) starts.push(from);
        else {
          if (flat.text.startsWith(joined)) starts.push(0);
          if (flat.text.endsWith(joined)) starts.push(flat.text.length - joined.length);
        }
        for (const from of starts) found.push([flat.at[from], flat.at[from + joined.length - 1] + 1]);
      }
    }
    // The longest match wins where two overlap.
    return found.sort((a, b) => (b[1] - b[0]) - (a[1] - a[0])).reduce((kept, r) => (kept.some((k) => r[0] < k[1] && k[0] < r[1]) ? kept : [...kept, r]), []).sort((a, b) => a[0] - b[0]);
  }

  // The texts that name a performer or a studio: the title and file name of each scene, and each folder of its files.
  // Each text is searched alone, so a name at its start or end counts.
  const nameTexts = (scenes) => scenes.flatMap((s) => [s.title || '', ...s.files.flatMap((f) => [f.basename.replace(/\.[^.]*$/, ''), ...f.path.split('/').slice(0, -1)])]).filter(Boolean);

  // The studio with the longest name found in the texts, else null. Ties go to the first studio of the list.
  function detectStudio(texts, studios) {
    let best = null;
    let length = 0;
    for (const s of studios) {
      const names = [s.name, ...(s.aliases || [])];
      for (const t of texts) {
        const size = Math.max(0, ...nameHits(t, names).map(([a, b]) => b - a));
        if (size > length) { best = s.id; length = size; }
      }
    }
    return best;
  }

  // What the keep window starts with. A name or alias that fits several performers adds them all.
  function prefill(scenes, keepFileId, performers, studios = []) {
    const own = scenes.find((s) => s.files.some((f) => f.id === keepFileId));
    const ordered = [own, ...scenes.filter((s) => s !== own)];
    const texts = nameTexts(ordered);
    const matched = performers.filter((p) => texts.some((t) => nameHits(t, [p.name, ...(p.alias_list || [])]).length)).map((p) => p.id);
    return {
      performerIds: [...new Set([...ordered.flatMap((s) => idsOf(s.performers)), ...matched])],
      tagIds: [...new Set(ordered.flatMap((s) => idsOf(s.tags)))],
      studioId: ordered.find((s) => s.studio)?.studio.id ?? detectStudio(texts, studios),
    };
  }

  // The [start, end) ranges of `a` that `b` does not share, found with the longest common subsequence of
  // the characters. Null when the two share less than half of the longer text: then a mark would be noise.
  function differences(a, b) {
    const x = [...a.toLowerCase()];
    const y = [...b.toLowerCase()];
    const table = Array.from({ length: x.length + 1 }, () => new Uint16Array(y.length + 1));
    for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) table[i][j] = x[i] === y[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    if (table[0][0] * 2 < Math.max(x.length, y.length)) return null;
    const shared = new Set();
    for (let i = 0, j = 0; i < x.length && j < y.length;) {
      if (x[i] === y[j]) { shared.add(i); i++; j++; } else if (table[i + 1][j] >= table[i][j + 1]) i++; else j++;
    }
    const ranges = [];
    const offsets = [0]; // code point index -> string offset
    for (const c of [...a]) offsets.push(offsets[offsets.length - 1] + c.length);
    for (let i = 0; i < x.length; i++) {
      if (shared.has(i)) continue;
      const last = ranges[ranges.length - 1];
      if (last && last[1] === offsets[i]) last[1] = offsets[i + 1]; else ranges.push([offsets[i], offsets[i + 1]]);
    }
    return ranges;
  }

  // For each text, the ranges in which it differs from the other texts that are alike enough.
  function nameDifferences(texts) {
    return texts.map((t, i) => texts.flatMap((o, j) => (i === j || t === o ? [] : differences(t, o) || [])).sort((p, q) => p[0] - q[0]).reduce((out, r) => {
      const last = out[out.length - 1];
      if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]); else out.push([...r]);
      return out;
    }, []));
  }

  // ---- how alike two files are ----------------------------------------------------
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
  const distanceBand = (distance) => PHASH_BANDS.find(([max]) => distance <= max)[1];

  // ---- order by size: the groups that free the most space come first -----------------------------
  const totalSize = (scenes) => scenes.reduce((n, s) => n + (s.files || []).reduce((m, f) => m + (f.size || 0), 0), 0);
  const sortBySize = (list, sizeOf) => list.map((x, i) => ({ x, i, size: sizeOf(x) })).sort((a, b) => b.size - a.size || a.i - b.i).map((e) => e.x);

  const api = { nameHits, prefill, nameDifferences, totalSize, sortBySize, phashDistance, distanceBand, fingerprint, pickKeeper, findConflicts, unionIds, targetSide, shortSide, resolutionBand, leanBps, bitrateRatio, bitrateBand, bandWithoutCodec, BANDS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.DupRank = api;
})(typeof window !== 'undefined' ? window : globalThis);
