const test = require('node:test');
const assert = require('node:assert');
const { describeFailure } = require('./playback-notice.js');

test('404 says the file is missing and names the path', () => {
  const m = describeFailure({ status: 404, path: '/data/a.mp4', otherFiles: false, codec: 'h264' });
  assert.match(m.text, /missing/);
  assert.match(m.text, /\/data\/a\.mp4/);
});

test('404 on a scene with other files points to the duplicate checker', () => {
  assert.match(describeFailure({ status: 404, path: '/x', otherFiles: true }).hint, /Duplicate Checker/);
  assert.doesNotMatch(describeFailure({ status: 404, path: '/x', otherFiles: false }).hint, /Duplicate Checker/);
});

test('a stream that answers but does not play names the codec', () => {
  const m = describeFailure({ status: 206, path: '/x', otherFiles: false, codec: 'hevc' });
  assert.match(m.text, /hevc/);
  assert.doesNotMatch(m.text, /missing/);
});

test('no answer from the server is reported as such', () => {
  assert.match(describeFailure({ status: null, path: '/x', otherFiles: false }).text, /no answer/i);
});

test('another error status is named', () => {
  assert.match(describeFailure({ status: 500, path: '/x', otherFiles: false }).text, /500/);
});
