const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const comics = require('../lib/comicsLibrary');
const { refusal } = require('../lib/safeMode');

const origin = 'https://bookorbit.example.com';

beforeEach(t => {
  for (const [key, value] of Object.entries({
    BOOKORBIT_URL: origin + '/', BOOKORBIT_API_KEY: 'test-key',
    BOOKORBIT_COMICS_LIBRARY_ID: '4', BOOKORBIT_PUBLIC_URL: origin + '/'
  })) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  comics.resetCache();
  t.mock.method(axios, 'get', () => { throw new Error('Unexpected GET'); });
  t.mock.method(axios, 'post', () => { throw new Error('Unexpected POST'); });
});

const issue = (id, series, index, day, hasCover = true) => ({
  id, title: `${series || 'One-shot'} ${index || ''}`.trim(), seriesName: series, seriesIndex: index,
  addedAt: `2026-12-${String(day).padStart(2, '0')}T12:00:00.000Z`, hasCover
});

test('unset or invalid library id hides the tile', t => {
  delete process.env.BOOKORBIT_COMICS_LIBRARY_ID;
  assert.equal(comics.isConfigured(), false);
  process.env.BOOKORBIT_COMICS_LIBRARY_ID = '4/../x';
  assert.equal(comics.isConfigured(), false);
  assert.equal(comics.listUrl(), undefined);
});

test('groups issues by series, newest first, and caches', async () => {
  const cards = [
    issue(1, 'Batman V3 (2016)', '10', 3), issue(2, 'Saga', '5', 5),
    issue(3, 'Batman V3 (2016)', '11', 4), issue(4, null, null, 1), issue(5, 'Batman V3 (2016)', '12', 2, false)
  ];
  axios.post.mock.mockImplementation(async (url, body, config) => {
    assert.equal(url, origin + '/api/v1/libraries/4/books');
    assert.equal(config.headers['x-api-key'], 'test-key');
    assert.deepEqual(body.sort, [{ field: 'addedAt', dir: 'desc' }]);
    return { data: { total: cards.length, page: 0, size: 200, items: cards } };
  });
  const items = await comics.fetchRecent();
  assert.deepEqual(items.map(i => i.series), ['Saga', 'Batman V3 (2016)', 'One-shot']);
  const batman = items[1];
  assert.equal(batman.count, 3);
  assert.equal(batman.newestIssue, '#11');
  assert.equal(batman.cover, '/api/comics/cover/3');
  assert.equal(batman.link, `${origin}/book/3`);
  assert.ok(!JSON.stringify(items).includes('test-key'));
  await comics.fetchRecent();
  assert.equal(axios.post.mock.callCount(), 1);
});

test('rejects malformed responses', async () => {
  axios.post.mock.mockImplementation(async () => ({ data: { items: [{ id: 'x' }] } }));
  await assert.rejects(comics.fetchRecent(), /Unexpected BookOrbit comics response/);
});

test('safe mode allows the comics list POST only', () => {
  assert.equal(refusal('post', origin + '/api/v1/libraries/4/books'), null);
  assert.ok(refusal('post', origin + '/api/v1/libraries/5/books'));
});
