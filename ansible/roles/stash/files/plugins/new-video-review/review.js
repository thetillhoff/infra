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
    queue: 'query ($filter: FindFilterType, $scene_filter: SceneFilterType) { findScenes(filter: $filter, scene_filter: $scene_filter) { scenes { id } } }',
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

  function createReview(gql) {
    let ids = [];

    async function tagId(name) {
      const { tags } = (await gql(Q.findTags, { q: name })).findTags;
      return tags.find((t) => t.name.toLowerCase() === name)?.id ?? null;
    }

    async function start() {
      const filter = { per_page: -1, sort: 'created_at', direction: 'ASC' };
      ids = (await gql(Q.queue, { filter, scene_filter: QUEUE_FILTER(await tagId(BAD_QUALITY)) })).findScenes.scenes.map((s) => s.id);
      return ids.length;
    }

    return { start };
  }

  const api = { Q, QUEUE_FILTER, createReview, BAD_QUALITY, TO_DELETE };
  if (typeof window !== 'undefined') window.Review = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
