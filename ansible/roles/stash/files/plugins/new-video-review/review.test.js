const test = require('node:test');
const assert = require('node:assert');
const { Q, QUEUE_FILTER, createReview } = require('./review.js');
const fixture = JSON.parse(require('fs').readFileSync(`${__dirname}/fixtures/scene.json`, 'utf8')).data.findScene;

const nameOf = (q) => Object.entries(Q).find(([, s]) => s === q)[0];

test('QUEUE_FILTER holds the four queue rules', () => {
  const s = JSON.stringify(QUEUE_FILTER('2'));
  for (const key of ['organized', 'performer_count', 'studio', 'tag_count']) assert.ok(s.includes(key), key);
});

test('QUEUE_FILTER without a bad-quality tag allows only untagged scenes', () => {
  assert.ok(!JSON.stringify(QUEUE_FILTER(null)).includes('INCLUDES'));
});

test('start returns the count and asks for all ids, oldest first', async () => {
  const calls = [];
  const gql = async (q, v) => {
    calls.push([nameOf(q), v]);
    if (nameOf(q) === 'findTags') return { findTags: { tags: [{ id: '2', name: 'bad-quality' }] } };
    return { findScenes: { scenes: [{ id: '3' }, { id: '1' }] } };
  };
  assert.strictEqual(await createReview(gql).start(), 2);
  const queue = calls.find(([n]) => n === 'queue')[1];
  assert.deepStrictEqual(queue.filter, { per_page: -1, sort: 'created_at', direction: 'ASC' });
  assert.deepStrictEqual(queue.scene_filter, QUEUE_FILTER('2'));
});

test('start with an empty queue returns 0', async () => {
  const gql = async (q) => (nameOf(q) === 'findTags' ? { findTags: { tags: [] } } : { findScenes: { scenes: [] } });
  assert.strictEqual(await createReview(gql).start(), 0);
});


// In-memory Stash: enough of the API for the review logic. Calls are recorded by Q name.
function fakeStash({ scenes, tags = [], performers = [], studios = [], failUpdate = false, failDestroy = [] } = {}) {
  const db = { tags: [...tags], performers: [...performers], studios: [...studios] };
  const store = new Map(scenes.map((s) => [s.id, JSON.parse(JSON.stringify(s))]));
  const calls = [];
  let nextId = 100;
  const byIds = (list, ids) => ids.map((id) => list.find((x) => x.id === id));
  const find = (list, key) => (v) => ({ [key]: { [key]: list.filter((x) => x.name.toLowerCase().includes(v.q.toLowerCase())) } });
  const create = (list, key) => (v) => { const x = { id: String(nextId++), name: v.input.name }; list.push(x); return { [key]: x }; };
  const handlers = {
    queue: () => ({ findScenes: { scenes: [...store.keys()].map((id) => ({ id })) } }),
    scene: (v) => ({ findScene: store.get(v.id) ?? null }),
    findTags: (v) => ({ findTags: { tags: db.tags.filter((x) => x.name.toLowerCase().includes(v.q.toLowerCase())) } }),
    findPerformers: (v) => ({ findPerformers: { performers: db.performers.filter((x) => x.name.toLowerCase().includes(v.q.toLowerCase())) } }),
    findStudios: (v) => ({ findStudios: { studios: db.studios.filter((x) => x.name.toLowerCase().includes(v.q.toLowerCase())) } }),
    tagCreate: create(db.tags, 'tagCreate'),
    performerCreate: create(db.performers, 'performerCreate'),
    studioCreate: create(db.studios, 'studioCreate'),
    staged: (v) => ({ findScenes: { scenes: [...store.values()].filter((x) => x.tags.some((t) => t.id === v.scene_filter.tags.value[0])) } }),
    destroy: (v) => {
      if (failDestroy.includes(v.input.id)) throw new Error('disk busy');
      store.delete(v.input.id);
      return { sceneDestroy: true };
    },
    prune: () => ({ runPluginTask: '1' }),
    update: (v) => {
      if (failUpdate) throw new Error('boom');
      const s = store.get(v.input.id);
      const i = v.input;
      if ('rating100' in i) s.rating100 = i.rating100;
      if ('organized' in i) s.organized = i.organized;
      if ('tag_ids' in i) s.tags = byIds(db.tags, i.tag_ids);
      if ('performer_ids' in i) s.performers = byIds(db.performers, i.performer_ids);
      if ('studio_id' in i) s.studio = i.studio_id ? db.studios.find((x) => x.id === i.studio_id) : null;
      return { sceneUpdate: JSON.parse(JSON.stringify(s)) };
    },
  };
  const gql = async (q, v) => {
    const name = nameOf(q);
    calls.push([name, v]);
    return handlers[name](v);
  };
  return { gql, calls, store, db, writes: () => calls.filter(([n]) => n === 'update').map(([, v]) => v.input) };
}

const scene = (id, o = {}) => ({ id, title: '', rating100: null, organized: false, files: [], tags: [], performers: [], studio: null, paths: { sprite: '', stream: '', vtt: '' }, sceneStreams: [], ...o });
const BQ = { id: '2', name: 'bad-quality' };
const three = (extra) => fakeStash({ scenes: [scene('1', { tags: [BQ] }), scene('2'), scene('3')], tags: [BQ], ...extra });

test('start shows the first scene', async () => {
  const r = createReview(three().gql);
  assert.strictEqual(await r.start(), 3);
  assert.strictEqual(r.current().id, '1');
  assert.deepStrictEqual(r.position(), { index: 0, total: 3 });
});

test('F writes rating100 100 and organized true, then shows the next scene', async () => {
  const st = three(); const r = createReview(st.gql); await r.start();
  assert.strictEqual((await r.decide('F')).id, '2');
  assert.deepStrictEqual(st.writes(), [{ id: '1', rating100: 100, organized: true }]);
});

test('K writes organized true and no rating100 key', async () => {
  const st = three(); const r = createReview(st.gql); await r.start();
  await r.decide('K');
  assert.deepStrictEqual(st.writes(), [{ id: '1', organized: true }]);
});

test('D adds to-delete to the existing tag ids, keeps bad-quality, sets no organized and no rating100', async () => {
  const st = three(); const r = createReview(st.gql); await r.start();
  await r.decide('D');
  const w = st.writes()[0];
  assert.deepStrictEqual(w.tag_ids, ['2', '100']);
  assert.ok(!('organized' in w) && !('rating100' in w));
});

test('D creates the tag to-delete once', async () => {
  const st = three(); const r = createReview(st.gql); await r.start();
  await r.decide('D'); await r.decide('D');
  assert.strictEqual(st.calls.filter(([n]) => n === 'tagCreate').length, 1);
});

test('N writes nothing and moves on', async () => {
  const st = three(); const r = createReview(st.gql); await r.start();
  assert.strictEqual((await r.skip()).id, '2');
  assert.strictEqual(st.writes().length, 0);
});

test('B restores the stored previous values of the last decision and shows that scene again', async () => {
  const st = three(); const r = createReview(st.gql); await r.start();
  await r.decide('F');
  const back = await r.back();
  assert.strictEqual(back.id, '1');
  assert.deepStrictEqual(st.store.get('1').rating100, null);
  assert.strictEqual(st.store.get('1').organized, false);
  assert.deepStrictEqual(st.store.get('1').tags, [BQ]);
});

test('B after D removes to-delete again', async () => {
  const st = three(); const r = createReview(st.gql); await r.start();
  await r.decide('D'); await r.back();
  assert.deepStrictEqual(st.store.get('1').tags, [BQ]);
});

test('B on the first scene does nothing and writes nothing', async () => {
  const st = three(); const r = createReview(st.gql); await r.start();
  assert.strictEqual((await r.back()).id, '1');
  assert.strictEqual(st.writes().length, 0);
});

test('B after N goes back without a write', async () => {
  const st = three(); const r = createReview(st.gql); await r.start();
  await r.skip();
  assert.strictEqual((await r.back()).id, '1');
  assert.strictEqual(st.writes().length, 0);
});

test('two edits on one scene store the previous values once, B restores the first state', async () => {
  const st = three({ performers: [{ id: 'p1', name: 'Pat' }], studios: [{ id: 's1', name: 'Stu' }] });
  const r = createReview(st.gql); await r.start();
  await r.addItem('performers', { id: 'p1' });
  await r.addItem('studio', { id: 's1' });
  await r.skip(); await r.back();
  assert.deepStrictEqual(st.store.get('1').performers, []);
  assert.strictEqual(st.store.get('1').studio, null);
});

test('a failed write throws, keeps the current scene, and stores no undo record', async () => {
  const st = three({ failUpdate: true }); const r = createReview(st.gql); await r.start();
  await assert.rejects(() => r.decide('F'), /boom/);
  assert.strictEqual(r.current().id, '1');
  assert.strictEqual((await r.back()).id, '1');
});

test('decide on the last scene returns null and current() is null', async () => {
  const st = fakeStash({ scenes: [scene('1')] }); const r = createReview(st.gql); await r.start();
  assert.strictEqual(await r.decide('K'), null);
  assert.strictEqual(r.current(), null);
  assert.strictEqual((await r.back()).id, '1');
});

test('load returns null for a scene that is gone, and the walk skips it', async () => {
  const st = three(); const r = createReview(st.gql);
  const queue = ['1', '2', '3'];
  st.store.delete('2');
  const gql = (q, v) => (q === Q.queue ? Promise.resolve({ findScenes: { scenes: queue.map((id) => ({ id })) } }) : st.gql(q, v));
  const rv = createReview(gql); await rv.start();
  assert.strictEqual(await rv.load('2'), null);
  assert.strictEqual((await rv.skip()).id, '3');
});

test('addItem create with the name of an existing performer uses the existing id', async () => {
  const st = three({ performers: [{ id: 'p1', name: 'Pat' }] }); const r = createReview(st.gql); await r.start();
  const s = await r.addItem('performers', { create: 'PAT' });
  assert.deepStrictEqual(s.performers.map((p) => p.id), ['p1']);
  assert.strictEqual(st.calls.filter(([n]) => n === 'performerCreate').length, 0);
});

test('addItem create with a new name calls performerCreate then sceneUpdate', async () => {
  const st = three(); const r = createReview(st.gql); await r.start();
  const s = await r.addItem('performers', { create: 'New Person' });
  assert.strictEqual(s.performers[0].name, 'New Person');
  const order = st.calls.map(([n]) => n).filter((n) => ['performerCreate', 'update'].includes(n));
  assert.deepStrictEqual(order, ['performerCreate', 'update']);
});

test('removeItem drops one tag and keeps the others', async () => {
  const st = three(); const r = createReview(st.gql); await r.start();
  const s = await r.removeItem('tags', '2');
  assert.deepStrictEqual(s.tags, []);
});

const TD = { id: '9', name: 'to-delete' };
const stagedStash = (extra) => fakeStash({ scenes: [scene('1', { tags: [TD, BQ] }), scene('2'), scene('3', { tags: [TD] })], tags: [BQ, TD], ...extra });

test('listStaged returns the scenes with the to-delete tag', async () => {
  const r = createReview(stagedStash().gql);
  assert.deepStrictEqual((await r.listStaged()).map((x) => x.id), ['1', '3']);
});

test('listStaged is empty when the tag does not exist', async () => {
  const r = createReview(three().gql);
  assert.deepStrictEqual(await r.listStaged(), []);
});

test('unstage removes only to-delete and keeps other tags', async () => {
  const st = stagedStash(); const r = createReview(st.gql);
  await r.unstage('1');
  assert.deepStrictEqual(st.store.get('1').tags, [BQ]);
});

test('destroyStaged calls sceneDestroy with delete_file and delete_generated, one scene after the other', async () => {
  const st = stagedStash(); const r = createReview(st.gql);
  const res = await r.destroyStaged(() => {});
  const inputs = st.calls.filter(([n]) => n === 'destroy').map(([, v]) => v.input);
  assert.deepStrictEqual(inputs, [{ id: '1', delete_file: true, delete_generated: true }, { id: '3', delete_file: true, delete_generated: true }]);
  assert.deepStrictEqual(res, { deleted: ['1', '3'], failed: [] });
});

test('a failed scene keeps its tag, is listed with the message, and the next scene still runs', async () => {
  const st = stagedStash({ failDestroy: ['1'] }); const r = createReview(st.gql);
  const res = await r.destroyStaged(() => {});
  assert.deepStrictEqual(res, { deleted: ['3'], failed: [{ id: '1', error: 'disk busy' }] });
  assert.ok(st.store.get('1').tags.some((t) => t.id === '9'));
});

test('onProgress is called once per scene with a rising done', async () => {
  const r = createReview(stagedStash({ failDestroy: ['1'] }).gql);
  const seen = [];
  await r.destroyStaged((p) => seen.push([p.done, p.total, p.id, p.error]));
  assert.deepStrictEqual(seen, [[1, 2, '1', 'disk busy'], [2, 2, '3', undefined]]);
});

test('upcoming returns the next scenes in queue order and stops at the end', async () => {
  const r = createReview(three().gql); await r.start();
  assert.deepStrictEqual((await r.upcoming(5)).map((x) => x.id), ['2', '3']);
  await r.skip(); await r.skip();
  assert.deepStrictEqual(await r.upcoming(2), []);
});

test('start puts the scene with the largest total file size first, and keeps the queue order for equal sizes', async () => {
  const gql = async (q, v) => {
    const name = nameOf(q);
    if (name === 'findTags') return { findTags: { tags: [] } };
    if (name === 'scene') return { findScene: { id: v.id, tags: [], performers: [], studio: null, paths: { sprite: '' } } };
    return { findScenes: { scenes: [
      { id: '1', files: [{ size: 5 }] }, { id: '2', files: [{ size: 3 }, { size: 9 }] }, { id: '3', files: [{ size: 5 }] }, { id: '4', files: [] },
    ] } };
  };
  const r = createReview(gql);
  await r.start();
  const order = [r.current().id];
  for (let s; (s = await r.skip());) order.push(s.id);
  assert.deepStrictEqual(order, ['2', '1', '3', '4']);
});

test('destroyStaged sends the folders of the deleted files to the empty-folders task once', async () => {
  const st = fakeStash({ scenes: [scene('1', { tags: [{ id: '9' }], files: [{ path: '/d/a/x.mp4' }, { path: '/d/a/y.mp4' }] }), scene('3', { tags: [{ id: '9' }], files: [{ path: '/d/b/z.mp4' }] })], tags: [{ id: '9', name: 'to-delete' }] });
  await createReview(st.gql).destroyStaged(() => {});
  const prunes = st.calls.filter(([n]) => n === 'prune');
  assert.strictEqual(prunes.length, 1);
  assert.deepStrictEqual(prunes[0][1].folders.sort(), ['/d/a', '/d/b']);
});
