const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const library = require('../lib/absClient');
const orbit = require('../lib/bookOrbitClient');
const { checkAudiobooks } = require('../lib/serviceHealth');
const { refusal } = require('../lib/safeMode');

const origin = 'https://bookorbit.example.com';
const listUrl = origin + '/api/v1/libraries/24/books';
const addedAt = '2026-11-29T12:00:00.000Z';
const updatedAt = '2026-11-30T12:00:00.000Z';

beforeEach(t => {
  for (const [key, value] of Object.entries({
    BOOKORBIT_URL: origin + '/',
    BOOKORBIT_API_KEY: 'test-key',
    BOOKORBIT_LIBRARY_ID: '24',
    BOOKORBIT_PUBLIC_URL: origin + '/',
    ABS_URL: 'https://abs.example.com',
    ABS_API_KEY: 'test-abs-key',
    ABS_LIBRARY_ID: 'abs-library',
    RMAB_URL: '',
    ABB_BRIDGE_URL: ''
  })) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  library._resetCache();
  t.mock.method(axios, 'get', () => { throw new Error('Unexpected GET'); });
  t.mock.method(axios, 'post', () => { throw new Error('Unexpected POST'); });
});

function card(id, overrides) {
  return {
    id, title: `Book ${id}`, authors: ['Ada', 'Bea'], narrators: ['A', 'B', 'C', 'D'],
    seriesName: 'The Series', seriesIndex: '2.5', publishedYear: 2026,
    addedAt, updatedAt, hasCover: true, files: [{ id, format: 'm4b', role: 'primary', sizeBytes: 1048576 }],
    ...overrides
  };
}

function stubPages(cards) {
  axios.post.mock.mockImplementation(async (url, body, config) => {
    if (url === origin + '/api/v1/book-requests/availability') return { data: [] };
    const { sort, pagination: { page, size } } = body;
    assert.equal(url, listUrl);
    assert.deepEqual(sort, [{ field: 'addedAt', dir: 'desc' }]);
    assert.equal(config.headers['x-api-key'], 'test-key');
    assert.equal(config.maxRedirects, 0);
    return { data: { page, size, total: cards.length, items: cards.slice(page * size, (page + 1) * size) } };
  });
}

function detail(id, overrides) {
  return { data: {
    id,
    description: '<p>One &amp; two.</p>',
    audioMetadata: {
      narrators: [], durationSeconds: 3780, abridged: false,
      chapters: null, chaptersSource: null, chaptersUpdatedAt: null
    },
    providerIds: { audible: 'B000000001', amazon: 'different-id' },
    ...overrides
  } };
}

test('maps recent audio cards and only fetches detail for the selected audiobooks', async () => {
  const ebook = card(1);
  ebook.files[0].format = 'epub';
  stubPages([ebook, card(2), card(3)]);
  axios.get.mock.mockImplementation(async () => detail(2));
  assert.deepEqual(await library.fetchRecentlyAdded(1), [{
    id: 2, title: 'Book 2', author: 'Ada, Bea', narrator: 'A, B, C, D', series: 'The Series #2.5',
    produced: true, year: 2026, hours: 1.1, overview: 'One & two.', addedAt: Date.parse(addedAt),
    cover: '/api/audiobooks/cover/2', link: origin + '/book/2'
  }]);
  assert.equal(axios.get.mock.callCount(), 1);
  assert.equal(axios.get.mock.calls[0].arguments[0], origin + '/api/v1/books/2');
});

test('keeps description and hours when the Audible provider key is absent', async () => {
  stubPages([card(1, {
    authors: [], narrators: [], seriesName: null, seriesIndex: null, publishedYear: null, updatedAt: null
  })]);
  axios.get.mock.mockImplementation(async () => detail(1, { providerIds: {} }));

  const [recent] = await library.fetchRecentlyAdded();
  assert.equal(recent.overview, 'One & two.');
  assert.equal(recent.hours, 1.1);
  assert.equal((await library.fetchLibrary())[0].asin, '');
  assert.equal(axios.get.mock.callCount(), 1);
});

test('accepts nullable detail metadata from BookOrbit', async () => {
  axios.get.mock.mockImplementation(async () => detail(1, {
    description: null, audioMetadata: null, providerIds: { audible: 'B000000001', amazon: null }
  }));
  assert.deepEqual(await orbit.fetchDetail(card(1)), { asin: 'B000000001', description: null, duration: null });
});

test('paginates past ebook-only pages and reads all audio books for the library', async () => {
  const ebooks = Array.from({ length: 200 }, (_, i) => card(i + 1, { files: [] }));
  stubPages([...ebooks, card(201), card(202)]);
  axios.get.mock.mockImplementation(async url => detail(Number(url.split('/').at(-1))));
  assert.deepEqual((await library.fetchRecentlyAdded(1)).map(book => book.id), [201]);
  assert.deepEqual((await library.fetchLibrary()).map(book => book.title), ['Book 201', 'Book 202']);
  assert.deepEqual(axios.post.mock.calls.map(call => call.arguments[1].pagination), [
    { page: 0, size: 200 }, { page: 1, size: 200 }, { page: 0, size: 200 }, { page: 1, size: 200 }
  ]);
  assert.equal(axios.get.mock.callCount(), 2);
});

test('validates numeric cover and library IDs before sending requests', async () => {
  for (const id of ['', '2\n', ' 2', '-2', '2/cover', '2?foo=bar', '2.0', '2e1', '2147483648', '00000000002']) {
    assert.equal(library.validCoverId(id), false);
    await assert.rejects(library.fetchCover(id), { status: 400 });
  }
  assert.equal(axios.get.mock.callCount(), 0);
  const buffer = Buffer.from([1, 2]);
  axios.get.mock.mockImplementation(async () => ({ data: buffer, headers: { 'content-type': 'image/jpeg' } }));
  assert.deepEqual(await library.fetchCover('42'), { buffer, contentType: 'image/jpeg' });
  assert.equal(axios.get.mock.calls[0].arguments[0], origin + '/api/v1/books/42/thumbnail');
  process.env.BOOKORBIT_LIBRARY_ID = '24/../books';
  await assert.rejects(library.fetchLibrary(), /valid numeric library ID/);
  assert.equal(axios.post.mock.callCount(), 0);
});

test('selects BookOrbit only with all required settings and never fails over on errors', async () => {
  axios.post.mock.mockImplementation(async () => { throw Object.assign(new Error('test-key'), { response: { status: 403 } }); });
  assert.equal(library.backendName(), 'BookOrbit');
  await assert.rejects(library.fetchRecentlyAdded(), { message: 'HTTP 403' });
  assert.match((await checkAudiobooks()).message, /^BookOrbit library:/);
  assert.equal(axios.get.mock.callCount(), 0);

  delete process.env.BOOKORBIT_API_KEY;
  assert.equal(library.backendName(), 'Audiobookshelf');
  axios.get.mock.mockImplementation(async () => ({ data: { results: [] } }));
  assert.deepEqual(await library.fetchRecentlyAdded(), []);
  assert.equal(axios.get.mock.calls[0].arguments[0], 'https://abs.example.com/api/libraries/abs-library/items');
});

test('shares ASIN lookups, limits total detail concurrency and invalidates on updatedAt', async () => {
  stubPages(Array.from({ length: 8 }, (_, i) => card(i + 1)));
  let active = 0;
  let peak = 0;
  axios.get.mock.mockImplementation(async url => {
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setImmediate(resolve));
    active--;
    return detail(Number(url.split('/').at(-1)));
  });
  const [books] = await Promise.all([library.fetchLibrary(), library.fetchRecentlyAdded()]);
  assert.ok(books.every(book => book.asin === 'B000000001'));
  assert.equal(peak, 4);
  await library.fetchLibrary();
  assert.equal(axios.get.mock.callCount(), 8);

  const updatedCard = card(1, { updatedAt: '2026-12-01T00:00:00.000Z' });
  axios.get.mock.mockImplementation(async () => detail(1, {
    providerIds: { audible: 'B000000002', amazon: 'different-id' }
  }));
  assert.equal((await orbit.fetchDetail(updatedCard)).asin, 'B000000002');
  assert.equal((await orbit.fetchDetail(updatedCard)).asin, 'B000000002');
  assert.equal(axios.get.mock.callCount(), 9);
});

test('keeps cards when details fail or return unexpected shapes', async () => {
  stubPages([card(1), card(2)]);
  axios.get.mock.mockImplementation(async url => {
    if (url.endsWith('/1')) throw new Error('test-key');
    return { data: { id: 2, asin: 'wrong-shape' } };
  });
  assert.deepEqual((await library.fetchRecentlyAdded()).map(({ id, hours, overview }) => ({ id, hours, overview })), [
    { id: 1, hours: null, overview: '' }, { id: 2, hours: null, overview: '' }
  ]);
  assert.deepEqual((await library.fetchLibrary()).map(book => book.asin), ['', '']);
  axios.get.mock.mockImplementation(async url => detail(Number(url.split('/').at(-1))));
  assert.ok((await library.fetchLibrary()).every(book => book.asin === 'B000000001'));
});

test('rejects malformed pages, truncated lists and invalid cards', async () => {
  for (const data of [
    { results: [] },
    { page: 0, size: 200, total: 1, items: [] },
    { page: 0, size: 200, total: 1, items: [card(1, { files: null })] },
    { page: 0, size: 200, total: 2, items: [card(1), card(1)] }
  ]) {
    axios.post.mock.mockImplementation(async () => ({ data }));
    await assert.rejects(library.fetchLibrary(), /BookOrbit library response/);
  }
  assert.equal(axios.get.mock.callCount(), 0);
});

test('names BookOrbit in the health card and allows only the configured safe-mode POST', async () => {
  stubPages([card(1)]);
  assert.equal((await checkAudiobooks()).detail, 'BookOrbit library + Requests via BookOrbit');
  assert.deepEqual(axios.post.mock.calls[0].arguments[1].pagination, { page: 0, size: 1 });
  assert.equal(refusal('post', listUrl), null);
  assert.match(refusal('patch', listUrl), /blocked/);
  assert.match(refusal('post', listUrl + '/facets'), /blocked/);
  assert.match(refusal('post', origin + '/api/v1/libraries/25/books'), /blocked/);
});

test('leaves retired ReadMeABook out of the health card while BookOrbit is configured', async () => {
  stubPages([card(1)]);
  const saved = { url: process.env.RMAB_URL, token: process.env.RMAB_API_TOKEN };
  process.env.RMAB_URL = 'http://rmab.invalid';
  process.env.RMAB_API_TOKEN = 'test-token';
  try {
    assert.equal((await checkAudiobooks()).detail, 'BookOrbit library + Requests via BookOrbit');
    assert.equal(axios.get.mock.calls.some(c => String(c.arguments[0]).startsWith('http://rmab.invalid')), false);
  } finally {
    for (const [k, v] of [['RMAB_URL', saved.url], ['RMAB_API_TOKEN', saved.token]]) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
});

test('reports a read-only request key while the BookOrbit library remains readable', async () => {
  stubPages([card(1)]);
  const response = { data: { page: 0, size: 1, total: 1, items: [card(1)] } };
  axios.post.mock.mockImplementation(async url => {
    if (url === listUrl) return response;
    throw Object.assign(new Error('test-key'), { response: { status: 403, data: { errorCode: 'API_KEY_READ_ONLY' } } });
  });
  const health = await checkAudiobooks();
  assert.deepEqual(health, { status: 'error', message: 'Requests via BookOrbit: BookOrbit key is read-only' });
  assert.equal(axios.post.mock.callCount(), 2);
  assert.deepEqual(axios.post.mock.calls.find(call => call.arguments[0].endsWith('/availability')).arguments[1], { items: [] });
});
