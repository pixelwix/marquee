const test = require('node:test');
const assert = require('node:assert/strict');
const { testIndexer, classifyFailure, scrub } = require('../lib/indexerTest');

test('classifyFailure maps cookie and rate limit messages', () => {
  assert.equal(classifyFailure('Credentials appears to be invalid'), 'Login or cookie expired — update it in Prowlarr');
  assert.equal(classifyFailure('Unable to connect: HTTP 429 Too Many Requests'), 'Rate limited by Prowlarr (it has this indexer disabled)');
});

test('scrub strips apikey values and URLs', () => {
  const out = classifyFailure('fail https://h.example.com/dl?apikey=SECRET123&x=1 apikey=SECRET123');
  assert.ok(!out.includes('SECRET123'));
  assert.ok(!out.includes('example.com'));
  assert.equal(scrub('a?apikey=abc&b=2'), 'a?apikey=***&b=2');
});

function setEnv() {
  Object.assign(process.env, { PROWLARR_URL: 'http://p', PROWLARR_API_KEY: 'k1', SONARR_URL: 'http://s', SONARR_API_KEY: 'k2', RADARR_URL: 'http://r', RADARR_API_KEY: 'k3' });
}

test('testIndexer runs tests per app and reports failures', async () => {
  setEnv();
  const posts = [];
  const http = {
    get: async (url) => {
      if (url.startsWith('http://p')) return { data: [{ id: 5, name: 'Foo' }] };
      if (url.startsWith('http://s')) return { data: [{ id: 9, name: 'Foo (Prowlarr)' }] };
      return { data: [] };
    },
    post: async (url, body) => {
      posts.push([url, body.id]);
      if (url.startsWith('http://s')) {
        const e = new Error('x');
        e.response = { status: 400, data: [{ errorMessage: 'Credentials appears to be invalid' }] };
        throw e;
      }
      return { data: {} };
    },
  };
  const out = await testIndexer(5, http);
  assert.equal(out.name, 'Foo');
  assert.deepEqual(out.results.map(r => [r.app, r.ok]), [['prowlarr', true], ['sonarr', false], ['radarr', false]]);
  assert.match(out.results[1].message, /cookie expired/);
  assert.equal(out.results[2].message, 'Not synced to this app');
  assert.deepEqual(posts, [['http://p/api/v1/indexer/test', 5], ['http://s/api/v3/indexer/test', 9]]);
});

test('testIndexer returns null for an unknown id', async () => {
  setEnv();
  assert.equal(await testIndexer(1, { get: async () => ({ data: [] }) }), null);
});

test('the Prowlarr route file loads (all of its requires resolve)', () => {
  assert.doesNotThrow(() => require('../routes/prowlarr'));
});
