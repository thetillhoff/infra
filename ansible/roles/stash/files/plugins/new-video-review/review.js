// Review logic for new videos: queue, decisions, undo, staged deletion. No DOM code, so tests use a fake gql.
(function () {
  'use strict';

  const BAD_QUALITY = 'bad-quality';
  const TO_DELETE = 'to-delete';

  const SCENE_FIELDS = `id title rating100 organized created_at
    files { id path basename size duration width height frame_rate bit_rate video_codec }
    tags { id name } performers { id name } studio { id name }
    paths { stream sprite vtt } sceneStreams { url mime_type label }`;

  const Q = {
    queue: 'query ($filter: FindFilterType, $scene_filter: SceneFilterType) { findScenes(filter: $filter, scene_filter: $scene_filter) { scenes { id files { size } } } }',
    scene: `query ($id: ID!) { findScene(id: $id) { ${SCENE_FIELDS} } }`,
    findTags: 'query ($q: String!) { findTags(filter: { q: $q, per_page: 10 }) { tags { id name } } }',
    findPerformers: 'query ($q: String!) { findPerformers(filter: { q: $q, per_page: 10 }) { performers { id name } } }',
    findStudios: 'query ($q: String!) { findStudios(filter: { q: $q, per_page: 10 }) { studios { id name } } }',
    update: `mutation ($input: SceneUpdateInput!) { sceneUpdate(input: $input) { ${SCENE_FIELDS} } }`,
    tagCreate: 'mutation ($input: TagCreateInput!) { tagCreate(input: $input) { id name } }',
    performerCreate: 'mutation ($input: PerformerCreateInput!) { performerCreate(input: $input) { id name } }',
    studioCreate: 'mutation ($input: StudioCreateInput!) { studioCreate(input: $input) { id name } }',
    staged: 'query ($scene_filter: SceneFilterType) { findScenes(filter: { per_page: -1 }, scene_filter: $scene_filter) { scenes { id title files { path size duration } } } }',
    destroy: 'mutation ($input: SceneDestroyInput!) { sceneDestroy(input: $input) }',
    prune: 'mutation ($d: String, $folders: Map) { runPluginTask(plugin_id: "empty-folders", task_name: "Remove empty folders", description: $d, args_map: { folders: $folders }) }',
  };

  // Top-level keys all apply; the AND block holds the tag rule so its OR does not swallow them.
  const QUEUE_FILTER = (badQualityId) => ({
    organized: false,
    performer_count: { value: 0, modifier: 'EQUALS' },
    is_missing: 'studio',
    AND: {
      tag_count: { value: 0, modifier: 'EQUALS' },
      ...(badQualityId && { OR: { tag_count: { value: 1, modifier: 'EQUALS' }, tags: { value: [badQualityId], modifier: 'INCLUDES' } } }),
    },
  });

  // Per field: the query that finds items, the create mutation, and the sceneUpdate input key.
  const FIELDS = {
    tags: { find: 'findTags', create: 'tagCreate', input: 'tag_ids', many: true },
    performers: { find: 'findPerformers', create: 'performerCreate', input: 'performer_ids', many: true },
    studio: { find: 'findStudios', create: 'studioCreate', input: 'studio_id', many: false },
  };
  const PRELOAD = 3;
  const copy = (o) => JSON.parse(JSON.stringify(o));
  const snapshot = (s) => ({ rating100: s.rating100, organized: s.organized, tag_ids: s.tags.map((t) => t.id), performer_ids: s.performers.map((p) => p.id), studio_id: s.studio?.id ?? null });

  function createReview(gql) {
    let ids = [];
    let pos = 0;
    let scene = null; // the scene on screen
    let before = null; // snapshot taken before the first write on this scene
    let toDeleteId = null;
    const visits = []; // previous scenes: { pos, before }
    const cache = new Map();

    async function load(id) {
      if (cache.has(id)) return cache.get(id);
      const s = (await gql(Q.scene, { id })).findScene;
      if (s) cache.set(id, s);
      return s;
    }

    async function tagId(name) {
      const { tags } = (await gql(Q.findTags, { q: name })).findTags;
      return tags.find((t) => t.name.toLowerCase() === name)?.id ?? null;
    }

    // Moves to the first loadable scene at or after p. Warms the cache for the next few.
    async function goto(p) {
      for (; p < ids.length; p++) {
        const s = await load(ids[p]);
        if (!s) continue;
        pos = p; scene = s; before = null;
        for (let i = 1; i <= PRELOAD; i++) if (ids[p + i]) load(ids[p + i]).catch(() => {});
        return s;
      }
      pos = ids.length; scene = null; before = null;
      return null;
    }

    async function start() {
      const filter = { per_page: -1, sort: 'created_at', direction: 'ASC' };
      const scenes = (await gql(Q.queue, { filter, scene_filter: QUEUE_FILTER(await tagId(BAD_QUALITY)) })).findScenes.scenes;
      // The scenes that take the most space come first, so the review frees the most space early. Equal sizes keep the order of the query.
      const size = (s) => (s.files || []).reduce((n, f) => n + (f.size || 0), 0);
      ids = scenes.map((s, i) => ({ id: s.id, i, size: size(s) })).sort((a, b) => b.size - a.size || a.i - b.i).map((e) => e.id);
      visits.length = 0; cache.clear();
      await goto(0);
      return ids.length;
    }

    // Takes the undo snapshot only after the write worked, so a failed write leaves no record.
    async function write(input) {
      const snap = before ?? snapshot(scene);
      const updated = (await gql(Q.update, { input: { id: scene.id, ...input } })).sceneUpdate;
      before = snap; scene = updated; cache.set(updated.id, updated);
      return updated;
    }

    async function itemId(field, item) {
      if (item.id) return item.id;
      const f = FIELDS[field];
      const name = item.create.trim();
      const found = (await gql(Q[f.find], { q: name }))[f.find];
      const hit = Object.values(found)[0].find((x) => x.name.toLowerCase() === name.toLowerCase());
      if (hit) return hit.id;
      return Object.values(await gql(Q[f.create], { input: { name } }))[0].id;
    }

    async function deleteTagId() {
      if (toDeleteId) return toDeleteId;
      toDeleteId = (await tagId(TO_DELETE)) ?? (await gql(Q.tagCreate, { input: { name: TO_DELETE } })).tagCreate.id;
      return toDeleteId;
    }

    async function advance() {
      const visit = { pos, before };
      const next = await goto(pos + 1);
      visits.push(visit);
      return next;
    }

    async function decide(kind) {
      if (!scene) return null;
      if (kind === 'F') await write({ rating100: 100, organized: true });
      else if (kind === 'K') await write({ organized: true });
      else if (kind === 'D') {
        const id = await deleteTagId();
        await write({ tag_ids: [...new Set([...scene.tags.map((t) => t.id), id])] });
      }
      return advance();
    }

    async function skip() {
      return scene ? advance() : null;
    }

    async function back() {
      const visit = visits[visits.length - 1];
      if (!visit) return scene;
      const id = ids[visit.pos];
      if (visit.before) await gql(Q.update, { input: { id, ...visit.before } });
      visits.pop();
      cache.delete(id);
      pos = visit.pos; scene = await load(id); before = null;
      return scene;
    }

    async function addItem(field, item) {
      const f = FIELDS[field];
      const id = await itemId(field, item);
      if (!f.many) return write({ [f.input]: id });
      return write({ [f.input]: [...new Set([...scene[field].map((x) => x.id), id])] });
    }

    async function removeItem(field, id) {
      return write({ [FIELDS[field].input]: scene[field].map((x) => x.id).filter((x) => x !== id) });
    }

    async function listStaged() {
      const id = await tagId(TO_DELETE);
      if (!id) return [];
      return (await gql(Q.staged, { scene_filter: { tags: { value: [id], modifier: 'INCLUDES' } } })).findScenes.scenes;
    }

    // Reads the scene fresh: its tags may have changed since the page cached it.
    async function unstage(sceneId) {
      const id = await tagId(TO_DELETE);
      const s = (await gql(Q.scene, { id: sceneId })).findScene;
      cache.delete(sceneId);
      await gql(Q.update, { input: { id: sceneId, tag_ids: s.tags.map((t) => t.id).filter((t) => t !== id) } });
    }

    async function destroyStaged(onProgress) {
      const list = await listStaged();
      const result = { deleted: [], failed: [] };
      const folders = new Set();
      for (const [i, s] of list.entries()) {
        let error;
        try {
          await gql(Q.destroy, { input: { id: s.id, delete_file: true, delete_generated: true } });
          result.deleted.push(s.id);
          s.files.forEach((f) => folders.add(f.path.slice(0, f.path.lastIndexOf('/'))));
        } catch (e) {
          error = e.message;
          result.failed.push({ id: s.id, error });
        }
        onProgress({ done: i + 1, total: list.length, id: s.id, error });
      }
      // The task of the plugin empty-folders. The delete is done, so a failure here is no reason to fail it.
      if (folders.size) await gql(Q.prune, { d: 'Remove empty folders after a delete', folders: [...folders] }).catch(() => {});
      return result;
    }

    const upcoming = async (n) => (await Promise.all(ids.slice(pos + 1, pos + 1 + n).map(load))).filter(Boolean);

    return { start, upcoming, listStaged, unstage, destroyStaged, current: () => scene, position: () => ({ index: pos, total: ids.length }), load, decide, skip, back, addItem, removeItem };
  }

  const api = { Q, QUEUE_FILTER, createReview, BAD_QUALITY, TO_DELETE };
  if (typeof window !== 'undefined') window.Review = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
