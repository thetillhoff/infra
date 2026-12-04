// What the plugin does for a GraphQL call of the UI. No DOM, no network: loaded by the page and the tests.
(function (root) {
  'use strict';

  // Options of Generate that make files by themselves.
  const OTHER = ['covers', 'previews', 'imagePreviews', 'markers', 'markerImagePreviews', 'markerScreenshots', 'transcodes', 'phashes', 'interactiveHeatmapsSpeeds', 'imagePhashes', 'imageThumbnails', 'clipPreviews'];
  const some = (list) => Array.isArray(list) && list.length > 0;

  // -> { forward: the input for Stash or null, sprites: the arguments of our task or null }
  function planGenerate(input) {
    const sceneSelection = some(input.sceneIDs) || some(input.paths);
    // A selection of images, markers or galleries must not start a run over all scenes.
    if (!input.sprites || (!sceneSelection && [input.markerIDs, input.imageIDs, input.galleryIDs].some(some))) return { forward: input, sprites: null };
    return {
      forward: OTHER.some((key) => input[key]) ? { ...input, sprites: false } : null,
      sprites: { ...(some(input.sceneIDs) && { sceneIds: input.sceneIDs }), ...(some(input.paths) && { paths: input.paths }), overwrite: !!input.overwrite },
    };
  }

  const DELETES = ['DeleteFiles', 'SceneDestroy', 'ScenesDestroy'];
  const needsPrune = (operation, variables) => DELETES.includes(operation) || (operation === 'MetadataClean' && !variables?.input?.dryRun);

  // Runs `run` (a merge) while a copy of the sprites exists. A failed copy never stops the merge.
  async function withKept(sceneIds, run, ops) {
    let token = null;
    try { token = await ops.keep(sceneIds); } catch (e) { console.error('file-sprites: the sprites could not be kept', e); }
    try {
      return await run();
    } finally {
      if (token) await ops.restore(token).catch((e) => console.error('file-sprites: the sprites could not be restored', e));
    }
  }

  // Stash shows a plugin task as finished also when it failed. The reason is only in the log.
  function taskError(logs, after) {
    const mark = '[Plugin / File Sprites] ';
    const found = logs.find((l) => l.level === 'Error' && l.message.startsWith(`${mark}stopped`) && Date.parse(l.time) > (Date.parse(after) || 0));
    return found ? found.message.slice(mark.length) : null;
  }

  const api = { planGenerate, needsPrune, withKept, taskError };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SpriteHooks = api;
})(typeof window !== 'undefined' ? window : globalThis);
