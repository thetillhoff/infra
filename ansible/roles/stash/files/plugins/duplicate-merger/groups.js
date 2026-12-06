// The blocks of the duplicate list and their verdicts. No DOM, no network: loaded by the page and by the tests.
(function (root) {
  'use strict';

  const { totalSize, sortBySize, phashDistance, fingerprint, findConflicts } = typeof require === 'function' ? require('./rank.js') : root.DupRank;
  const MAX_LENGTH_DIFF = 2; // seconds, as the "longer duration" rule
  const MAX_DISTANCE = 4; // the accuracy "High" of Stash

  // groups: the answer of findDuplicateScenes. multi: the scenes with several files.
  // Groups that share a scene become one block, so each scene shows once. Largest total size first.
  function buildBlocks(groups, multi) {
    let blocks = [];
    for (const group of [...groups, ...multi.filter((s) => s.files.length > 1).map((s) => [s])]) {
      const ids = new Set(group.map((s) => s.id));
      const touching = blocks.filter((b) => [...ids].some((id) => b.has(id)));
      const merged = new Map([...touching.flatMap((b) => [...b]), ...group.map((s) => [s.id, s])]);
      blocks = [...blocks.filter((b) => !touching.includes(b)), merged];
    }
    return sortBySize(blocks.map((b) => [...b.values()]), totalSize).map((scenes) => ({ scenes, files: scenes.flatMap((scene) => scene.files.map((file) => ({ scene, file }))) }));
  }

  const result = (key, label, suggest) => ({ key, label, suggest });

  // Each condition applies to all files on the disk, because Stash chains matches. The first match wins.
  function verdict(all) {
    const present = all.filter((f) => !f.missing);
    if (all.length > 1 && present.length === 1) return result('only', 'Only one file exists', true);
    const files = present.length ? present : all;
    const oshashes = files.map((f) => fingerprint(f, 'oshash'));
    if (oshashes.every((h) => h && h === oshashes[0])) return result('identical', 'Identical copy', true);
    const durations = files.map((f) => f.duration || 0);
    if (Math.max(...durations) - Math.min(...durations) > MAX_LENGTH_DIFF) return result('length', 'Check: length differs', false);
    const phashes = files.map((f) => fingerprint(f, 'phash'));
    if (phashes.some((h) => !h)) return result('no-phash', 'Check: phash missing', false);
    if (phashes.some((a, i) => phashes.slice(i + 1).some((b) => phashDistance(a, b) > MAX_DISTANCE))) return result('picture', 'Check: picture differs', false);
    return result('same', 'Same video', true);
  }

  // Automode: the blocks where exactly one file is on the disk. Scenes whose metadata differs
  // still need a person.
  function autoPicks(blocks) {
    return blocks.flatMap((block) => {
      const present = block.files.filter((c) => !c.file.missing);
      if (present.length !== 1 || block.files.length < 2) return [];
      const keep = present[0];
      const others = block.scenes.filter((s) => s.id !== keep.scene.id);
      if (findConflicts(keep.scene, others).length) return [];
      return [{ block, keep, drop: block.files.filter((c) => c !== keep) }];
    });
  }

  // The URL parameters and defaults of the native Duplicate Checker.
  function pageParams(search) {
    const query = new URLSearchParams(search);
    const read = (key, fallback, min) => {
      const n = Number.parseFloat(query.get(key) ?? '');
      return Number.isFinite(n) && n >= min ? n : fallback;
    };
    return { distance: read('distance', 0, 0), durationDiff: read('durationDiff', 1, -1), size: read('size', 20, 1), page: read('page', 1, 1) };
  }
  const clampPage = (page, count, size) => Math.min(page, Math.max(1, Math.ceil(count / size)));

  const api = { buildBlocks, autoPicks, verdict, pageParams, clampPage };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.DupGroups = api;
})(typeof window !== 'undefined' ? window : globalThis);
