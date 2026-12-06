const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { Readable, PassThrough } = require('node:stream');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const sqlite3 = require('sqlite3');
const axios = require('axios');
const requests = require('../lib/bookRequests');
const orbit = require('../lib/bookOrbitRequests');
const orbitClient = require('../lib/bookOrbitClient');
const rmab = require('../lib/rmabClient');
const bridge = require('../lib/abbBridge');
const push = require('../lib/pushNotify');
const abs = require('../lib/absClient');
const safeMode = require('../lib/safeMode');

const base = 'https://bookorbit.example.com/api/v1';
const candidate = {
  provider: 'audible', providerId: 'B000000001', title: 'Book',
  authors: ['Ada', 'Bea'], narrators: ['Ned', 'Jo'], description: '<p>One &amp; two</p>',
  coverUrl: 'https://images.example.com/book.jpg', durationSeconds: 5400, publishedYear: 2026,
  seriesName: 'Series', seriesIndex: '2.5', language: 'english'
};
const item = (status, extra) => ({ id: 41, mediaKind: 'audiobook', status, ...extra });
const submitted = (status, subscribed = false) => ({ data: { request: item(status), subscribed } });
const noMatch = { ownedBookId: null, existingRequestId: null, existingRequestStatus: null, alreadySubscribed: false };
const book = { asin: candidate.providerId, title: candidate.title, author: 'Ada', edition: 'narrated' };
const frame = data => `id: 1\r\ndata: ${JSON.stringify(data)}\r\n\r\n`;
const sse = chunks => ({ data: Readable.from(chunks), headers: { 'content-type': 'text/event-stream; charset=utf-8' } });
const deny = () => {
  throw Object.assign(new Error('stub-key'), {
    config: { headers: { 'x-api-key': 'stub-key' } },
    response: { status: 403, data: { errorCode: 'API_KEY_READ_ONLY', message: 'This API key is read-only' } }
  });
};

beforeEach(t => {
  orbitClient.resetCache();
  for (const [key, value] of Object.entries({
    BOOKORBIT_URL: 'https://bookorbit.example.com/', BOOKORBIT_API_KEY: 'stub-key', BOOKORBIT_LIBRARY_ID: '24',
    RMAB_URL: 'https://rmab.example.com', RMAB_API_TOKEN: 'stub-token'
  })) {
    const before = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (before === undefined) delete process.env[key];
      else process.env[key] = before;
    });
  }
  const unexpected = () => { throw new Error('Unexpected upstream call'); };
  t.mock.method(axios, 'get', unexpected);
  t.mock.method(axios, 'post', unexpected);
  t.mock.method(axios, 'create', unexpected);
});

const libraryUrl = base + '/libraries/24/books';
const availabilityUrl = base + '/book-requests/availability';
const ownedCard = {
  id: 72, title: 'Book: Series, Book 1 (Unabridged)', authors: ['Ada'], narrators: [],
  seriesName: null, seriesIndex: null, publishedYear: null,
  addedAt: '2026-12-01T00:00:00Z', updatedAt: null, hasCover: false,
  files: [{ format: 'm4b', role: 'primary' }]
};
const libraryPage = ({ pagination }, items = []) => ({ data: { ...pagination, total: items.length, items } });
const ownedDetail = { data: { id: 72, description: null, audioMetadata: null, providerIds: { audible: book.asin } } };

test('search and ownership checks reuse the library ASIN despite a different title', async () => {
  axios.get.mock.mockImplementation(async url => {
    if (url === base + '/books/72') return ownedDetail;
    assert.equal(url, base + '/metadata-fetch/stream');
    return sse([frame(candidate), frame({ ...candidate, providerId: 'B000000002' })]);
  });
  axios.post.mock.mockImplementation(async (url, body) => {
    if (url === libraryUrl) return libraryPage(body, [ownedCard]);
    assert.equal(url, availabilityUrl);
    return { data: [noMatch, { ...noMatch, existingRequestId: 41, existingRequestStatus: 'approved' }] };
  });
  const [results, owned] = await Promise.all([orbit.search('Book'), orbit.findOwnedBook(book)]);
  assert.equal(owned, true);
  assert.deepEqual(results.map(r => r.availability), ['available', 'requested']);
  assert.equal(await orbit.findOwnedBook(book), true);
  assert.equal(axios.post.mock.calls.filter(call => call.arguments[0] === libraryUrl).length, 1);
  assert.equal(axios.get.mock.calls.filter(call => call.arguments[0] === base + '/books/72').length, 1);
});

test('library ownership beats a BookOrbit request match and search falls back when details fail', async () => {
  let detailFails = true;
  axios.get.mock.mockImplementation(async url => {
    if (url === base + '/books/72') {
      if (detailFails) throw new Error('detail failure');
      return ownedDetail;
    }
    assert.equal(url, base + '/metadata-fetch/stream');
    return sse([frame(candidate)]);
  });
  axios.post.mock.mockImplementation(async (url, body) => {
    if (url === libraryUrl) return libraryPage(body, [ownedCard]);
    assert.equal(url, availabilityUrl);
    return { data: [{ ...noMatch, existingRequestId: 41, existingRequestStatus: 'approved' }] };
  });
  assert.equal((await orbit.search('Book'))[0].availability, 'requested');
  detailFails = false;
  assert.equal((await orbit.search('Book'))[0].availability, 'available');
});

test('selects BookOrbit with all three settings and never retries a failed search against RMAB', async t => {
  t.mock.method(rmab, 'search', async () => ['RMAB']);
  assert.equal(requests.isConfigured(), true);
  assert.equal(requests.backendName(), 'BookOrbit');
  await assert.rejects(requests.search('Book'), { message: 'BookOrbit search failed' });
  assert.equal(rmab.search.mock.callCount(), 0);
  delete process.env.BOOKORBIT_LIBRARY_ID;
  assert.equal(requests.backendName(), 'ReadMeABook');
  assert.deepEqual(await requests.search('Book'), ['RMAB']);
  delete process.env.RMAB_API_TOKEN;
  assert.equal(requests.isConfigured(), false);
});

test('maps chunked Audible SSE results and annotates available, requested and new books', async () => {
  const raw = frame(candidate) + frame(candidate) + frame({ ...candidate, providerId: 'B000000002' }) +
    frame({ ...candidate, providerId: 'B000000003' });
  axios.get.mock.mockImplementation(async (url, options) => {
    assert.equal(url, base + '/metadata-fetch/stream');
    assert.deepEqual(options.params, { title: 'Book Ada', providers: 'audible', mediaKind: 'audiobook' });
    assert.equal(options.headers['x-api-key'], 'stub-key');
    assert.ok(options.signal);
    return sse([raw.slice(0, 18), raw.slice(18)]);
  });
  axios.post.mock.mockImplementation(async (url, body) => {
    if (url === libraryUrl) return libraryPage(body);
    const { items } = body;
    assert.equal(url, availabilityUrl);
    assert.deepEqual(items[0], {
      title: 'Book', author: 'Ada, Bea', providerKey: 'audible', providerId: 'B000000001', mediaKind: 'audiobook'
    });
    assert.equal(items.length, 3);
    return { data: [{ ...noMatch, ownedBookId: 72 }, { ...noMatch, existingRequestId: 41, existingRequestStatus: 'approved' }, noMatch] };
  });
  const results = await orbit.search('Book Ada');
  assert.deepEqual(results[0], {
    asin: 'B000000001', title: 'Book', author: 'Ada, Bea', narrator: 'Ned, Jo', narratorCount: 2,
    cover: candidate.coverUrl, description: 'One & two', year: '2026', language: 'english',
    series: 'Series #2.5', seriesName: 'Series', seriesPart: '2.5', hours: 1.5, availability: 'available'
  });
  assert.deepEqual(results.map(r => r.availability), ['available', 'requested', 'none']);
});

test('rejects malformed SSE and availability, accepts a genuinely empty stream', async () => {
  for (const body of ['{}', 'data: {oops}\n\n', frame({ title: 'Incomplete' }), 'event: error\ndata: "private detail"\n\n']) {
    axios.get.mock.mockImplementation(async () => sse([body]));
    await assert.rejects(orbit.search('Book'), { message: 'BookOrbit search failed' });
  }
  axios.get.mock.mockImplementation(async () => sse([]));
  assert.deepEqual(await orbit.search('Book'), []);
  axios.get.mock.mockImplementation(async () => sse([frame(candidate)]));
  axios.post.mock.mockImplementation(async () => ({ data: [{}] }));
  await assert.rejects(orbit.search('Book'), /Unexpected BookOrbit availability response/);
});

test('tries an author search when no title matches, sharing the overall deadline', async () => {
  let deadline;
  axios.get.mock.mockImplementation(async (_, { params, signal }) => {
    if (params.title) {
      deadline = signal;
      return sse([]);
    }
    assert.equal(signal, deadline);
    assert.deepEqual(params, { author: 'Ada', providers: 'audible', mediaKind: 'audiobook' });
    return sse([frame(candidate)]);
  });
  axios.post.mock.mockImplementation(async () => ({ data: [noMatch] }));
  assert.equal((await orbit.search('Ada'))[0].author, 'Ada, Bea');
  assert.equal(axios.get.mock.callCount(), 2);
});

test('cancels a stalled SSE body at the overall deadline', async t => {
  t.mock.method(AbortSignal, 'timeout', ms => {
    assert.equal(ms, 6000);
    const controller = new AbortController();
    setImmediate(() => controller.abort());
    return controller.signal;
  });
  const body = new PassThrough();
  axios.get.mock.mockImplementation(async (_, { signal }) => {
    signal.addEventListener('abort', () => body.destroy(new Error('deadline')));
    return { data: body, headers: { 'content-type': 'text/event-stream' } };
  });
  await assert.rejects(orbit.search('Book'), { message: 'BookOrbit search failed' });
  assert.equal(body.destroyed, true);
});

test('submits under the key account, accepts join and already-available responses', async () => {
  for (const [status, state, linked] of [['approved', 'searching', false], ['grabbed', 'downloading', true], ['available', 'available', false]]) {
    axios.post.mock.mockImplementation(async (url, body, config) => {
      assert.equal(url, base + '/book-requests');
      assert.deepEqual(body, {
        title: 'Book', authors: ['Ada'], mediaKind: 'audiobook',
        providerKey: 'audible', providerId: 'B000000001',
        metadataSources: [{ providerKey: 'audible', providerId: 'B000000001', providerLabel: 'Audible' }],
        targetLibraryId: 24
      });
      assert.equal(config.headers['x-api-key'], 'stub-key');
      return submitted(status, linked);
    });
    assert.deepEqual(await orbit.createRequest({ ...book, userId: 99 }), {
      ok: true, requestId: '41', status: state, searchAttempts: null, linked
    });
  }
  axios.post.mock.mockImplementation(async () => ({ data: { request: item('approved') } }));
  await assert.rejects(orbit.createRequest(book), /Unexpected BookOrbit submission response/);
});

test('refuses a read-only key and strips upstream error data', async () => {
  axios.post.mock.mockImplementation(deny);
  await assert.rejects(orbit.createRequest(book), err => {
    assert.deepEqual(Object.keys(err), ['status']);
    return err.message === 'BookOrbit key is read-only' && err.status === 403;
  });
  assert.equal(safeMode.refusal('post', base + '/book-requests/availability'), null);
  assert.match(safeMode.refusal('post', base + '/book-requests'), /blocked/);
  assert.match(safeMode.refusal('post', base + '/book-requests/41/cancel'), /blocked/);
});

test('maps BookOrbit request status, including manual handbacks and exposed attempt counts', async () => {
  const states = {
    pending: 'pending', approved: 'searching', searching: 'searching', grabbed: 'downloading',
    downloading: 'downloading', importing: 'downloading', needs_review: 'downloading',
    available: 'available', cancelled: 'failed', rejected: 'failed', failed: 'failed'
  };
  for (const [status, expected] of Object.entries(states)) {
    axios.get.mock.mockImplementation(async url => {
      assert.equal(url, base + '/book-requests/41');
      return { data: item(status) };
    });
    assert.equal((await orbit.getRequest('41')).status, expected);
  }
  axios.get.mock.mockImplementation(async () => ({
    data: item('approved', { failureCode: 'ATTEMPT_LIMIT', failureMeta: { attempts: 3 } })
  }));
  assert.deepEqual(await orbit.getRequest(41), { id: '41', status: 'stuck', searchAttempts: 3, releaseTitle: null });
  axios.get.mock.mockImplementation(async () => ({ data: item('unknown') }));
  await assert.rejects(orbit.getRequest(41), /Unexpected BookOrbit request response/);
});

test('rejects invalid path IDs, invalid ASINs and mismatched response IDs', async () => {
  for (const bad of ['1/..', '1\n', '-1', '1e2', '0', 2.5, 2147483648, {}]) {
    await assert.rejects(orbit.getRequest(bad), /Invalid BookOrbit request ID/);
  }
  assert.equal(axios.get.mock.callCount(), 0);
  await assert.rejects(orbit.createRequest({ ...book, asin: book.asin + '\n' }), /Invalid audiobook ASIN/);
  process.env.BOOKORBIT_LIBRARY_ID = '24?other';
  await assert.rejects(orbit.createRequest(book), /valid numeric library ID/);
  assert.equal(axios.post.mock.callCount(), 0);
  axios.get.mock.mockImplementation(async () => ({ data: item('approved', { id: 42 }) }));
  await assert.rejects(orbit.getRequest(41), /Unexpected BookOrbit request ID/);
});

test('migrates legacy requests, keeps approval and edition order, and syncs both backends', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'book-orbit-requests-'));
  const previous = process.env.SESSION_DB_DIR;
  process.env.SESSION_DB_DIR = dir;
  t.after(() => {
    requests._resetForTests();
    if (previous === undefined) delete process.env.SESSION_DB_DIR;
    else process.env.SESSION_DB_DIR = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const legacy = new sqlite3.Database(path.join(dir, 'book-requests.sqlite'));
  await new Promise((resolve, reject) => legacy.exec(`
    CREATE TABLE book_requests (
      id INTEGER PRIMARY KEY, user_id TEXT, username TEXT, asin TEXT, title TEXT, author TEXT,
      narrator TEXT, description TEXT, cover TEXT, status TEXT, rmab_request_id TEXT, rmab_status TEXT,
      rmab_error TEXT, search_attempts INTEGER, notified INTEGER DEFAULT 0,
      created_at INTEGER, updated_at INTEGER
    );
    INSERT INTO book_requests (id, user_id, asin, title, status, rmab_request_id, rmab_status, created_at)
      VALUES (1, '7', 'A000000001', 'Legacy Book', 'sent', 'old-req', 'pending', 100);
  `, err => err ? reject(err) : legacy.close(closeErr => closeErr ? reject(closeErr) : resolve())));
  t.mock.method(abs, 'fetchLibrary', async () => []);
  t.mock.method(rmab, 'listRequests', async () => [{ id: 'old-req', status: 'available', searchAttempts: 3 }]);
  t.mock.method(rmab, 'createRequest', () => { throw new Error('Unexpected RMAB write'); });
  t.mock.method(push, 'notifyOwners', async () => {});
  t.mock.method(push, 'notifyUser', async () => {});
  const submitWith = submit => async (url, body) => {
    if (url === libraryUrl) return libraryPage(body);
    if (url === availabilityUrl) return { data: [noMatch] };
    assert.equal(url, base + '/book-requests');
    return submit();
  };
  const order = [];
  t.mock.method(bridge, 'setEdition', async (_, edition) => { order.push(edition); });
  axios.post.mock.mockImplementation(submitWith(() => { order.push('submit'); return submitted('approved'); }));
  const family = { id: 7, username: 'Family', isOwner: false };
  const local = await requests.create(family, book);
  assert.equal(local.state, 'pending');
  assert.deepEqual(order, []);
  assert.ok((await requests.openAsinsForUser(7)).has(book.asin));
  assert.equal((await requests.approve(local.id)).state, 'searching');
  assert.deepEqual(order, ['narrated', 'submit']);
  assert.equal(rmab.createRequest.mock.callCount(), 0);

  axios.get.mock.mockImplementation(async () => ({ data: item('available') }));
  await requests.sync();
  await requests.sync();
  const mine = await requests.listForUser(7);
  assert.deepEqual(mine.map(row => [row.id, row.state, row.searchAttempts]), [[local.id, 'available', null], [1, 'available', 3]]);
  assert.equal(mine[0].grabbedEdition, null);
  assert.equal(mine[0].editionMismatch, undefined);
  assert.equal(rmab.listRequests.mock.callCount(), 1);
  assert.equal(axios.get.mock.callCount(), 2, 'the list retries detection when the sync had no release title');
  const ready = push.notifyUser.mock.calls.map(call => call.arguments).filter(([, msg]) => msg.title === 'Your book is ready');
  assert.equal(ready.length, 2);
  assert.ok(ready.every(([user]) => user === '7'));

  const owner = { id: 8, username: 'Owner', isOwner: true };
  axios.post.mock.mockImplementation(submitWith(deny));
  await assert.rejects(requests.create(owner, book), /BookOrbit key is read-only/);
  assert.equal((await requests.listForUser(8))[0].state, 'pending');
  axios.post.mock.mockImplementation(submitWith(() => submitted('available')));
  assert.equal((await requests.create(owner, book)).state, 'available');
  assert.equal((await requests.listForUser(8)).length, 1);
  assert.equal(rmab.createRequest.mock.callCount(), 0);

  const another = await requests.create(family, { ...book, asin: 'B000000009' });
  axios.post.mock.mockImplementation(submitWith(() => submitted('approved')));
  await requests.approve(another.id);
  axios.get.mock.mockImplementation(async () => {
    throw Object.assign(new Error('Deleted'), { response: { status: 404 } });
  });
  axios.post.mock.mockImplementation(async (url, body) => {
    if (url === libraryUrl) return libraryPage(body);
    const { items } = body;
    assert.equal(url, availabilityUrl);
    assert.equal(items[0].providerId, 'B000000009');
    return { data: [{ ...noMatch, ownedBookId: 72 }] };
  });
  await requests.sync();
  assert.equal((await requests.listForUser(7)).find(row => row.id === another.id).state, 'available');
});

test('a failed ownership check keeps an owner request pending and retry rejects an owned ASIN', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'book-orbit-ownership-'));
  const previous = process.env.SESSION_DB_DIR;
  process.env.SESSION_DB_DIR = dir;
  t.after(() => {
    requests._resetForTests();
    if (previous === undefined) delete process.env.SESSION_DB_DIR;
    else process.env.SESSION_DB_DIR = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  t.mock.method(bridge, 'setEdition', async () => {});
  const owner = { id: 8, username: 'Owner', isOwner: true };
  axios.post.mock.mockImplementation(async url => {
    assert.equal(url, libraryUrl);
    throw new Error('Library unavailable');
  });
  await assert.rejects(requests.create(owner, book), { message: orbit.LIBRARY_CHECK_ERROR });
  const [pending] = await requests.listPending();
  assert.equal(pending.state, 'pending');

  axios.post.mock.mockImplementation(async (url, body) => {
    assert.equal(url, libraryUrl);
    return libraryPage(body, [ownedCard]);
  });
  // A missing detail is also an incomplete ownership check.
  await assert.rejects(requests.create(owner, book), { message: orbit.LIBRARY_CHECK_ERROR });
  assert.equal((await requests.listPending())[0].id, pending.id);

  axios.get.mock.mockImplementation(async url => {
    assert.equal(url, base + '/books/72');
    return ownedDetail;
  });
  const rejected = await requests.create(owner, book);
  assert.equal(rejected.id, pending.id);
  assert.equal(rejected.state, 'available');
  assert.deepEqual(await requests.listPending(), []);
  assert.equal(bridge.setEdition.mock.callCount(), 0);
  assert.deepEqual(axios.post.mock.calls.map(call => call.arguments[0]), [libraryUrl, libraryUrl]);
  const db = new sqlite3.Database(path.join(dir, 'book-requests.sqlite'), sqlite3.OPEN_READONLY);
  try {
    const row = await new Promise((resolve, reject) => db.get(
      'SELECT status, rmab_error, bo_request_id FROM book_requests WHERE id=?', [pending.id],
      (err, result) => err ? reject(err) : resolve(result)
    ));
    assert.deepEqual(row, { status: 'rejected', rmab_error: 'AlreadyAvailable', bo_request_id: null });
  } finally {
    await new Promise((resolve, reject) => db.close(err => err ? reject(err) : resolve()));
  }
});


test('uses BookOrbit release titles for grabbed editions and ready notifications', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'book-orbit-editions-'));
  const previous = process.env.SESSION_DB_DIR;
  process.env.SESSION_DB_DIR = dir;
  t.after(() => {
    requests._resetForTests();
    if (previous === undefined) delete process.env.SESSION_DB_DIR;
    else process.env.SESSION_DB_DIR = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  t.mock.method(bridge, 'setEdition', async () => {});
  t.mock.method(push, 'notifyUser', async () => {});
  const owner = { id: 8, isOwner: true };
  const cases = [
    ['produced', { releaseTitle: 'Project Hail Mary - Andy Weir [M4B]' }, 'narrated', 'Standard grabbed, no full cast found'],
    ['narrated', { releaseTitle: 'Book [GraphicAudio]' }, 'produced', 'Full cast grabbed, no standard reading found'],
    ['any', { releaseTitle: 'Book [Full Cast]' }, 'produced'],
    ['produced', { releaseTitle: 'Book [Dramatized]' }, 'produced'],
    ['produced', null, null],
    ['narrated', { releaseTitle: '  ' }, null]
  ];

  const details = new Map();
  axios.get.mock.mockImplementation(async url => {
    assert.ok(details.has(url));
    return { data: details.get(url) };
  });
  for (const [index, [edition, download, grabbed, mismatch]] of cases.entries()) {
    const id = 50 + index;
    const asin = `B0000000${id}`;
    axios.post.mock.mockImplementation(async (url, body) => {
      if (url === libraryUrl) return libraryPage(body);
      if (url === availabilityUrl) return { data: [noMatch] };
      assert.equal(url, base + '/book-requests');
      return { data: { request: item('grabbed', { id }), subscribed: false } };
    });
    const created = await requests.create(owner, { ...book, asin, edition });
    assert.equal(created.grabbedEdition, null);

    const url = `${base}/book-requests/${id}`;
    details.set(url, item('downloading', { id, download }));
    const checkView = view => {
      assert.equal(view.grabbedEdition, grabbed);
      assert.equal(view.editionMismatch, mismatch ? true : undefined);
      assert.equal(view.editionMismatchText, mismatch);
    };
    checkView((await requests.listForUser(owner.id)).find(row => row.id === created.id));

    details.set(url, item('available', { id, download }));
    await requests.sync();
    const { body, title } = push.notifyUser.mock.calls.at(-1).arguments[1];
    assert.equal(title, 'Your book is ready');
    assert.equal(body.includes('no full cast found') || body.includes('no standard reading found'), !!mismatch);
    if (mismatch) assert.ok(body.endsWith(mismatch));
    checkView((await requests.listForUser(owner.id)).find(row => row.id === created.id));
  }
  assert.equal(push.notifyUser.mock.callCount(), cases.length);
});
