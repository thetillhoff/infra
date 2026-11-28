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

