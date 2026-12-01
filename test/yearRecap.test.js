const test = require('node:test');
const assert = require('node:assert/strict');
const {
  DEFAULT_SETTINGS, parseSettings, isOpen, edition, friendlyName, compute,
} = require('../lib/yearRecap');
const { pageAll, fetchHistory, fetchRequests, snapshotService } = require('../lib/yearRecapSource');
const { announcement, verifyArt, sendAnnouncement, posterPlaceholder } = require('../lib/yearRecapEmail');
const { createRouter, storyFor } = require('../routes/yearRecap');
const { splitPercentages, hours, dateRange, lightHeading, lightFavorite, coverRect, fittedFont, addViewerOptions } = require('../public/year-recap');

process.env.TZ = 'America/Chicago';
process.env.SESSION_SECRET = 'fixture-only-secret';
const now = new Date(2026, 11, 20, 12);
const settings = { ...DEFAULT_SETTINGS, enabled: true, name: 'Example Cinema' };
const range = edition(settings, now);
const metadata = {
  11: { title: 'Copper Town', genres: ['Drama', 'Mystery', 'Drama'], section: '2', tmdbId: 88 },
  12: { title: 'Moving Mountain', genres: ['Animation'], section: '3', tmdbId: 99 },
  20: { title: 'Signal Beam', genres: ['Mystery'], section: '1', tmdbId: 210, thumb: '/library/metadata/20/thumb/1' },
  21: { title: 'Paper Train', genres: ['Drama'], section: '1', tmdbId: 220 },
};

let rowId = 0;
function play(user, key, day, { sec = 1800, hour = 21, type = key < 20 ? 'episode' : 'movie',
  month = 9, min = 0 } = {}) {
  return {
    row_id: ++rowId, user_id: user, media_type: type, date: +new Date(2026, month, day, hour, min) / 1000,
    rating_key: type === 'episode' ? key * 100 : key, grandparent_rating_key: key,
    title: metadata[key]?.title, grandparent_title: metadata[key]?.title, duration: sec,
  };
}

test('recap hour figures and streak dates use the mockup formats', () => {
  assert.equal(hours(318.4 * 3600), '318');
  assert.equal(hours(1893.8 * 3600), '1,894');
  assert.equal(hours(36000), '10');
  assert.equal(hours(34199), '9.5');
  assert.equal(hours(1800), '0.5');
  assert.equal(dateRange('2026-10-13', '2026-10-21'), 'October 13–21');
  assert.equal(dateRange('2026-10-30', '2026-11-02'), 'October 30–November 2');
  assert.equal(dateRange('2026-10-13', '2026-10-13'), 'October 13');
});

test('light stories describe short sessions and the most-played title', () => {
  assert.equal(lightHeading(3599), 'You watched for under an hour');
  assert.equal(lightHeading(3600), 'You watched for one hour');
  assert.equal(lightHeading(25200), 'You watched for seven hours');
  assert.equal(lightHeading(36000), 'You watched for ten hours');
  assert.equal(lightHeading(39600), 'You watched for 11 hours');
  const movie = { title: 'Paper Train', plays: 4, seconds: 8400 };
  const show = { title: 'Copper Town', plays: 4, seconds: 8800 };
  assert.deepEqual(lightFavorite(show, movie), { kind: 'show', title: 'Copper Town' });
  assert.deepEqual(lightFavorite({ ...show, plays: 2 }, movie), { kind: 'movie', title: 'Paper Train' });
  assert.deepEqual(lightFavorite(null, movie), { kind: 'movie', title: 'Paper Train' });
  assert.equal(lightFavorite(undefined, undefined), undefined);
});

test('canvas cover fits intrinsic poster dimensions and skips unavailable images', () => {
  assert.deepEqual(coverRect({ naturalWidth: 240, naturalHeight: 360, width: 300, height: 150 }, 360, 540),
    [0, 0, 360, 540]);
  assert.deepEqual(coverRect({ naturalWidth: 600, naturalHeight: 300 }, 360, 540), [-360, 0, 1080, 540]);
  assert.deepEqual(coverRect({ naturalWidth: 100, naturalHeight: 300 }, 360, 540), [0, -270, 360, 1080]);
  assert.equal(coverRect({ naturalWidth: 0, naturalHeight: 300 }, 360, 540), null);
  assert.equal(coverRect({ width: 300, height: 150 }, 360, 540), null);
});

test('canvas reduces the font size proportionally for long text', () => {
  const ctx = {
    measureText(text) { return { width: text.length * Number(this.font.match(/(\d+)px/)[1]) }; },
  };
  assert.equal(fittedFont(ctx, 'Short', '900 158px sans-serif', 932), '900 158px sans-serif');
  assert.equal(fittedFont(ctx, 'A much longer server beside the harbor', '900 158px sans-serif', 932),
    '900 24px sans-serif');
});

test('edition uses configured local dates, inclusive close and calendar-year cutoff', () => {
  assert.equal(isOpen(DEFAULT_SETTINGS, now), false);
  assert.equal(isOpen(settings, new Date('2026-12-15T05:59:59Z')), false);
  assert.equal(isOpen(settings, new Date('2026-12-15T06:00:00Z')), true);
  assert.equal(isOpen(settings, new Date('2027-01-16T05:59:59Z')), true);
  assert.equal(isOpen(settings, new Date('2027-01-16T06:00:00Z')), false);
  assert.equal(edition(settings, new Date(2027, 0, 15)).end, +new Date(2027, 0, 1));
  assert.equal(edition({ ...settings, close: '2026-12-20' }, new Date(2026, 11, 31)).end, +new Date(2026, 11, 21));
  assert.equal(edition({ ...settings, open: '2027-12-20', close: '2028-01-20' }, now).year, 2027);
  assert.throws(() => parseSettings({ ...settings, open: '2026-02-30' }));
  assert.throws(() => parseSettings({ ...settings, close: '2026-12-14' }));
  assert.throws(() => parseSettings({ ...settings, name: '\nInjected' }));
  assert.equal(parseSettings({ ...settings, name: ' Cinema 4.0 ' }).name, 'Cinema 4.0');
  assert.equal(friendlyName(' Cinema 4.0 '), 'Cinema');
  assert.equal(friendlyName('Cinema v1.2.345-beta'), 'Cinema');
  assert.equal(friendlyName('Cinema 4'), 'Cinema 4');
});

test('computes all viewers, separates show and movies, dedupes genres and uses local days and habits', () => {
  const rows = [
    play(1, 11, 16, { sec: 1 }), play(1, 11, 17), play(1, 11, 17), play(1, 12, 17),
    play(1, 20, 18), play(1, 21, 18, { sec: 900 }), play(1, 20, 18), play(1, 21, 19),
    play(1, 12, 22), play(1, 11, 22), play(2, 20, 20), play(3, 12, 18),
    play(1, 20, 17, { type: 'track' }), { ...play(1, 20, 17), date: range.end / 1000 },
  ];
  delete rows[0].duration;
  rows[0].play_duration = 900;
  rows[1].play_duration = 1;
  rows[0].started = rows[0].date - 3600;
  const result = compute(rows, metadata, { range, animeSection: '3' });
  const viewer = result.profiles[1];
  assert.equal(viewer.plays, 10);
  assert.equal(viewer.seconds, 16200);
  assert.equal(viewer.show.title, 'Copper Town');
  assert.equal(viewer.show.plays, 4);
  assert.deepEqual(viewer.movies.map(movie => movie.title), ['Signal Beam', 'Paper Train']);
  assert.deepEqual(viewer.genres, [['Drama', 6], ['Mystery', 6], ['Animation', 2]]);
  assert.deepEqual(viewer.split, { Movies: 4, TV: 4, Anime: 2 });
  assert.deepEqual(viewer.records, {
    day: '2026-10-17', plays: 3, streak: { start: '2026-10-16', end: '2026-10-19', days: 4 },
  });
  assert.deepEqual(viewer.habits, { day: 'Sunday', time: '9 pm–midnight', persona: 'Night owl', window: 7 });
  assert.equal(viewer.rank, undefined);
  assert.deepEqual(result.server, { viewers: 3, plays: 12, seconds: 19800 });
  assert.equal(result.profiles[2].show, undefined);
  assert.deepEqual(result.profiles[3].movies, []);
});

test('orders tied titles by key, limits movies, shares tied rank and suppresses incomplete metadata', () => {
  const rows = [];
  for (const user of [1, 2, 3]) {
    for (let n = 0; n < 12; n++) {
      const key = 25 - n % 6;
      rows.push({ ...play(user, key, 1, { sec: user === 3 ? 100 : 200 }), title: 'Title ' + key });
    }
  }
  rows.push(play(4, 20, 1, { sec: 40000 }));
  const result = compute(rows, metadata, { range, animeSection: '3' }).profiles;
  assert.deepEqual(result[1].movies.map(movie => movie.key), ['20', '21', '22', '23', '24']);
  assert.equal(result[1].genres, null);
  assert.deepEqual(result[1].split, { Movies: 12, TV: 0, Anime: 0 });
  assert.deepEqual(result[1].rank, { position: 1, size: 3, percentile: 50 });
  assert.deepEqual(result[2].rank, result[1].rank);
  assert.deepEqual(result[3].rank, { position: 3, size: 3, percentile: 0 });
  assert.equal(result[4].rank, undefined);
  assert.equal(compute(rows, metadata, { range }).profiles[1].split.TV, 0);
});

test('counts requests once, joins by Plex key or typed TMDB ID, and requires a later play and real first viewer', () => {
  const first = play(2, 20, 1);
  const later = play(1, 20, 17);
  const tv = play(1, 11, 18);
  const rows = [first, later, tv, play(1, 21, 2)];
  const request = (id, media, when = '2026-10-12', plexId = 1) =>
    ({ id, media, createdAt: when, requestedBy: { plexId } });
  const requests = [
    request(1, { ratingKey: '20', mediaType: 'movie' }), request('1', { ratingKey: '20', mediaType: 'movie' }),
    request(2, { tmdbId: 88, mediaType: 'tv' }), request(3, { tmdbId: 220, mediaType: 'movie' }),
    request(4, { tmdbId: 88, mediaType: 'movie' }), request(5, { ratingKey: '20', mediaType: 'movie' }, '2025-10-12'),
    request(6, { ratingKey: '20', mediaType: 'movie' }, '2026-10-12', 9000),
  ];
  const result = compute(rows, metadata, { range, requests, firstPlays: new Map([
    ['20', { userId: '2', at: first.date * 1000 }],
    ['11', { userId: '1', at: tv.date * 1000 }],
  ]) });
  assert.deepEqual(result.profiles[1].requests, { made: 4, watched: 2, first: 'Copper Town' });
  assert.equal(result.profiles[2].requests, null);
  assert.equal(compute(rows, metadata, { range, requests }).profiles[1].requests.first, undefined);
  const noMatch = compute([rows[0]], {}, { range, requests: [request(7, { tmdbId: 200, mediaType: 'movie' }, '2026-01-02', 2)] });
  assert.deepEqual(noMatch.profiles[2].requests, { made: 1, watched: null });
});

test('Plex paging checks count, stable identities and exact timestamp boundaries', async () => {
  const entries = [
    { row_id: 1, date: range.start / 1000 - 1 }, { row_id: 2, date: range.start / 1000 },
    { row_id: 3, date: range.end / 1000 - 1 }, { row_id: 4, date: range.end / 1000 },
  ];
  const filters = [];
  const verified = await fetchHistory(range, async (cmd, params) => {
    assert.equal(cmd, 'get_history');
    filters.push(params);
    return { recordsFiltered: '4', data: entries.slice(params.start, params.start + 2) };
  });
  assert.deepEqual(verified.map(item => item.row_id), [2, 3]);
  assert.deepEqual(filters.map(params => params.start), [0, 1, 2]);
  assert.equal(filters[0].after, filters[1].after);
  assert.equal(filters[0].before, filters[1].before);
  assert.ok(filters.every(params => params.grouping === 1));
  await assert.rejects(pageAll(async () => ({ items: [entries[0], entries[0]], count: 2 }), row => row.row_id), /Duplicate/);
  await assert.rejects(pageAll(async () => ({ items: [], count: 2 }), row => row.row_id), /Incomplete/);
  await assert.rejects(pageAll(async () => ({ items: [], count: null }), row => row.row_id), /count/);
  await assert.rejects(pageAll(async start => ({ items: entries.slice(start, start + 2), count: 3 + start }), row => row.row_id), /shifting/);
});

test('grouped history skips live slots across page boundaries and keeps distinct grouped plays', async () => {
  const date = range.start / 1000;
  const entries = [
    { row_id: 10, reference_id: 8, date, duration: 1800, group_count: 2 },
    { row_id: '', state: 'paused' },
    { state: 'playing' },
    { id: '20', date: String(date + 1), play_duration: 1200 },
    { row_id: 21, reference_id: 21, date: date + 1, duration: 1200 },
  ];
  const offsets = [];
  const result = await fetchHistory(range, async (_cmd, { start, grouping }) => {
    assert.equal(grouping, 1);
    offsets.push(start);
    return { recordsFiltered: entries.length, data: entries.slice(start, start + 2) };
  });
  assert.deepEqual(offsets, [0, 1, 2, 3]);
  assert.deepEqual(result, [entries[0], entries[3], entries[4]]);
  await assert.rejects(fetchHistory(range, async () => ({ recordsFiltered: 1, data: [{ date }] })), /Missing upstream row identity/);
  await assert.rejects(fetchHistory(range, async () => ({
    recordsFiltered: 2, data: [entries[0], { ...entries[0], row_id: 11 }],
  })), /Duplicate upstream row identity/);
});

test('history restarts on growth or an equal-count live-to-recorded shift', async () => {
  const date = range.start / 1000;
  const first = { row_id: 1, reference_id: 1, date };
  const second = { row_id: 2, date: date + 1 };
  const third = { row_id: 3, date: date + 2 };
  const live = { state: 'playing' };
  const beyondCutoff = { row_id: 4, date: range.end / 1000 };
  for (const initial of [[first, second, third], [first, live, third, beyondCutoff]]) {
    const final = [{ ...first, row_id: 10 }, second, third, beyondCutoff];
    const offsets = [];
    const result = await fetchHistory(range, async (_cmd, { start }) => {
      offsets.push(start);
      const entries = offsets.length === 1 ? initial : final;
      return { recordsFiltered: entries.length, data: entries.slice(start, start + 2) };
    });
    assert.deepEqual(offsets, [0, 1, 0, 1, 2]);
    assert.deepEqual(result, final.slice(0, 3));
  }
});

test('paging retries when a recorded identity repeats after the overlap', async () => {
  const entries = [1, 2, 3].map(id => ({ id }));
  const offsets = [];
  const rows = await pageAll(async start => {
    offsets.push(start);
    const items = offsets.length === 2 ? [entries[1], entries[0]] : entries.slice(start, start + 2);
    return { items, count: 3 };
  }, row => row.id);
  assert.deepEqual(offsets, [0, 1, 0, 1]);
  assert.deepEqual(rows, entries);
});

test('paging rejects persistent shrinkage and a retry that loses a recorded row', async () => {
  const original = [1, 2, 3].map(id => ({ id }));
  for (const entries of [[{ id: 2 }, { id: 3 }], [{ id: 4 }, { id: 5 }, { id: 3 }]]) {
    let calls = 0;
    await assert.rejects(pageAll(async start => {
      const source = calls++ === 0 ? original : entries;
      return { items: source.slice(start, start + 2), count: source.length };
    }, row => row.id), /row count|observed upstream rows/);
  }
});

test('Overseerr retries a newest-first insertion and rejects incomplete sources', async () => {
  const offsets = [];
  const original = [3, 2, 1].map(id => ({ id, createdAt: '2026-10-12' }));
  const inserted = { id: 4, createdAt: '2026-10-13' };
  const items = await fetchRequests({ get: async (path, { params }) => {
    assert.equal(path, '/request');
    assert.equal(params.sort, 'added');
    offsets.push(params.skip);
    const rows = offsets.length === 1 ? original : [inserted, ...original];
    return { data: { results: rows.slice(params.skip, params.skip + 2), pageInfo: { results: rows.length } } };
  } });
  assert.deepEqual(offsets, [0, 1, 0, 1, 2]);
  assert.deepEqual(items, [inserted, ...original]);
  await assert.rejects(fetchRequests({ get: async () => ({ data: { results: [], pageInfo: { results: 1 } } }) }), /Incomplete/);
  await assert.rejects(fetchRequests({ get: async () => ({
    data: { results: [{ ...inserted, id: null }], pageInfo: { results: 1 } },
  }) }), /Missing upstream row identity/);
});

const tick = () => new Promise(resolve => setImmediate(resolve));
test('snapshot is single flight, persists metadata and data, and retains last good data if a refresh fails', async () => {
  const row = play(1, 20, 1);
  const disk = new Map();
  const read = async (key, fallback) => disk.get(key) ?? fallback;
  const write = async (key, data) => disk.set(key, structuredClone(data));
  let clock = +now;
  let historyCalls = 0;
  let metaCalls = 0;
  let failed = false;
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const options = { read, write, now: () => new Date(clock), requests: async () => [], onError: () => {},
    call: async cmd => {
      if (cmd === 'get_history') {
        historyCalls++;
        await gate;
        return { data: failed ? [] : [row], recordsFiltered: 1 };
      }
      metaCalls++;
      return { rating_key: '20', title: 'Signal Beam', genres: ['Mystery'], section_id: 1 };
    } };
  const snapshot = snapshotService(options);
  const pending = await Promise.all([snapshot(settings), snapshot(settings), snapshot(settings)]);
  assert.equal(pending.every(result => result.refreshing && !result.data), true);
  assert.equal(historyCalls, 1);
  release();
  await tick();
  assert.equal((await snapshot(settings)).data.profiles[1].plays, 1);
  assert.equal(metaCalls, 1);
  assert.equal((await snapshotService(options)(settings)).data.profiles[1].plays, 1);
  assert.equal(historyCalls, 1);
  clock += 7 * 3600000;
  assert.equal((await snapshot(settings)).refreshing, true);
  await tick();
  assert.equal(metaCalls, 1);
  clock += 7 * 3600000;
  failed = true;
  const when = (await snapshot(settings)).data.refreshedAt;
  await tick();
  const stale = await snapshot(settings);
  assert.equal(stale.data.refreshedAt, when);
  assert.equal(stale.failed, true);
  assert.equal(historyCalls, 5);
});

test('initial history failure is unavailable and request source failure omits the requests card', async () => {
  const error = () => { throw Object.assign(Error('private upstream URL and key'), { response: { status: 503 } }); };
  const logs = [];
  const store = new Map();
  const fallback = {
    read: async (key, otherwise) => store.get(key) ?? otherwise,
    write: async (key, value) => store.set(key, value), now: () => now, requests: error, onError: message => logs.push(message),
  };
  const bad = snapshotService({ ...fallback, call: error });
  await bad(settings);
  await tick();
  assert.deepEqual(await bad(settings), { data: null, refreshing: false, failed: true });
  const good = snapshotService({ ...fallback, call: async () => ({ recordsFiltered: 0, data: [] }) });
  await good(settings);
  await tick();
  assert.equal((await good(settings)).data.requestsUnavailable, true);
  assert.deepEqual(logs, [
    'Year recap fetch history failed: Upstream HTTP error',
    'Year recap fetch requests failed: Upstream HTTP error',
  ]);
});

test('announcement escapes titles and signs the exact poster paths and fallback title', async () => {
  const result = announcement({
    userId: '1', name: '<img src=x onerror=alert(1)>\nInjected', open: settings.open, close: settings.close,
    asOf: '2026-12-19', greeting: '<svg onload=alert(1)>',
    posters: [{ key: '20', title: 'Signal & Beam', thumb: '/library/metadata/20/thumb/1', historyThumb: '/library/metadata/20/thumb/2' }],
    test: true,
  });
  assert.doesNotMatch(result.subject, /\n/);
  assert.match(result.subject, /^\[Test\]/);
  assert.match(result.html, /&lt;img/);
  assert.match(result.html, /alt="Signal &amp; Beam"/);
  assert.match(result.html, /Available December 15 through January 15\.<br>As of December 19, 2026 · Updates through January 15/);
  assert.doesNotMatch(result.html, /<img src=x|<svg onload/);
  assert.match(result.html, /\/api\/recap\/unsubscribe\?user=1&amp;token=/);
  const [url] = result.html.match(/\/art\/20\.jpg\?[^"]+/);
  const query = new URLSearchParams(url.split('?')[1].replaceAll('&amp;', '&'));
  const fields = { title: query.get('t'), thumb: query.get('p'), backup: query.get('b') };
  assert.equal(verifyArt('20', query.get('s'), fields), true);
  assert.equal(verifyArt('21', query.get('s'), fields), false);
  assert.equal(verifyArt('20', query.get('s'), { ...fields, title: 'Other' }), false);
  const jpeg = await posterPlaceholder('<svg onload="bad()"> & A made-up title');
  const { format, width, height } = await require('sharp')(jpeg).metadata();
  assert.deepEqual({ format, width, height }, { format: 'jpeg', width: 240, height: 360 });
});

test('announcement skips unsubscribe, dedupes per edition, and stops when the edition is disabled', async () => {
  const claims = new Set();
  const delivered = [];
  const completed = [];
  const options = {
    users: [{ user_id: 1 }, { user_id: 2 }, { user_id: 3 }], periodKey: 'year-recap:2026',
    log: {
      claim: async ({ userId, periodKey, noRetry }) => {
        assert.equal(noRetry, true);
        const key = periodKey + ':' + userId;
        if (claims.has(key)) return { claimed: false };
        claims.add(key);
        return { claimed: true, attemptId: key };
      },
      finish: async (id, result) => completed.push([id, result.ok]),
    },
    isUnsubscribed: async id => id === 2, deliver: async user => delivered.push(user.user_id), pause: async () => {},
    active: async () => true,
  };
  await sendAnnouncement(options);
  await sendAnnouncement(options);
  await sendAnnouncement({ ...options, periodKey: 'year-recap:2027', active: async () => false });
  assert.deepEqual(delivered, [1, 3]);
  assert.deepEqual(completed, [['year-recap:2026:1', true], ['year-recap:2026:3', true]]);
});

function invoke(router, method, path, { user, session = {}, body, params = {}, query = {} } = {}) {
  const stack = router.stack.find(layer => layer.route?.path === path && layer.route.methods[method]).route.stack;
  return new Promise((resolve, reject) => {
    const req = { session: Object.assign(session, { user }), method, route: { path }, params, query, body, headers: {} };
    const res = {
      statusCode: 200,
      status(code) { this.statusCode = code; return this; },
      sendStatus(code) { resolve({ code }); },
      json(data) { resolve({ code: this.statusCode, data }); },
      type(value) { this.contentType = value; return this; },
      send(data) { resolve({ code: this.statusCode, data, type: this.contentType }); },
    };
    let step = 0;
    const next = () => Promise.resolve(stack[step++].handle(req, res, next)).catch(reject);
    next();
  });
}

test('only the owner can list preview viewers, with sorted display names and no emails', async () => {
  const markupName = 'Avery <img src=x onerror=alert(1)> & Finch';
  const router = createRouter({
    now: () => now,
    getUsers: async () => [
      { user_id: 7, username: 'Zora Vale', friendly_name: ' ', email: 'zora@example.com' },
      { user_id: 1, friendly_name: 'Owner Reed', email: 'owner@example.com' },
      { user_id: 9, friendly_name: markupName, username: 'Unused Vale' },
      { user_id: 2, email: 'viewer@example.com' },
      { user_id: 9, friendly_name: 'Duplicate Vale' },
    ],
  });
  const directory = user => invoke(router, 'get', '/owner/viewers', { user });
  assert.equal((await directory()).code, 401);
  assert.equal((await directory({ id: 7 })).code, 403);
  const response = await directory({ id: 1, isOwner: true });
  assert.deepEqual(response, {
    code: 200,
    data: { viewers: [{ id: '2', name: '2' }, { id: '9', name: markupName }, { id: '7', name: 'Zora Vale' }] },
  });

  const options = [{ value: '1', textContent: 'My account' }];
  addViewerOptions({
    ownerDocument: { createElement(tag) { assert.equal(tag, 'option'); return {}; } },
    add(option) { options.push(option); },
  }, response.data.viewers);
  assert.deepEqual(options, [
    { value: '1', textContent: 'My account' },
    { value: '2', textContent: '2' },
    { value: '9', textContent: markupName },
    { value: '7', textContent: 'Zora Vale' },
  ]);
});

test('disabled and closed APIs make no snapshot calls, enforce session access, and permit audited owner preview', async () => {
  let config = DEFAULT_SETTINGS;
  let date = now;
  let snapshotCalls = 0;
  const audit = [];
  const stats = compute([play(1, 11, 1), play(2, 20, 2)], metadata, { range });
  const snapshot = async () => { snapshotCalls++; return { data: { ...stats, year: 2026, asOf: '2026-12-20' } }; };
  const router = createRouter({
    read: async () => config, now: () => date, snapshot, getName: async () => 'Example Cinema',
    getUsers: async () => [{ user_id: 1 }, { user_id: 2, username: 'Hidden Viewer' }, { user_id: 3 }],
    audit: async item => audit.push(item),
  });
  const viewer = { id: 1, username: 'My Viewer' };
  const owner = { id: 1, isOwner: true };
  assert.equal((await invoke(router, 'get', '/story')).code, 401);
  assert.equal((await invoke(router, 'get', '/story', { user: viewer })).code, 404);
  assert.equal((await invoke(router, 'get', '/availability', { user: viewer })).code, 404);
  assert.equal((await invoke(router, 'get', '/owner/preview/:id', { user: viewer, params: { id: '2' } })).code, 403);
  assert.equal(snapshotCalls, 0);
  const preview = await invoke(router, 'get', '/owner/preview/:id', { user: owner, params: { id: '2' } });
  assert.equal(preview.code, 200);
  assert.equal(preview.data.movies[0].title, 'Signal Beam');
  assert.equal(preview.data.movies[0].poster, '/api/plex/image?path=%2Flibrary%2Fmetadata%2F20%2Fthumb%2F1');
  assert.doesNotMatch(JSON.stringify(preview.data), /Hidden Viewer|ratingKey|tmdbId/);
  assert.equal(audit[0].detail.userId, '2');
  const zero = await invoke(router, 'get', '/owner/preview/:id', { user: owner, params: { id: '3' } });
  assert.equal(zero.data.plays, 0);
  assert.equal((await invoke(router, 'get', '/owner/preview/:id', { user: owner, params: { id: '4' } })).code, 404);
  config = settings;
  assert.equal((await invoke(router, 'get', '/story', { user: viewer, query: { userId: 2 } })).code, 400);
  const story = await invoke(router, 'get', '/story', { user: viewer });
  assert.equal(story.data.greeting, 'My');
  assert.equal(story.data.show.title, 'Copper Town');
  assert.deepEqual(story.data.movies, []);
  date = new Date(2027, 0, 16);
  assert.equal((await invoke(router, 'get', '/story', { user: viewer })).code, 404);
});

test('mail API requires test, confirmation and open dates, and safe mode blocks sends', async () => {
  let safe = true;
  const sent = [];
  const config = settings;
  const owner = { id: 1, isOwner: true };
  const session = {};
  const router = createRouter({
    read: async () => config, now: () => now,
    snapshot: async () => ({ data: { profiles: { 1: { plays: 1, movies: [] } } } }),
    getUsers: async () => [{ user_id: 1, email: 'owner@example.com' }], isSafe: () => safe,
    configured: () => true, send: async message => sent.push(message),
    isUnsubscribed: async () => false, log: { claim: async () => ({ claimed: false }) },
  });
  const request = (path, body) => invoke(router, 'post', '/owner/' + path, { user: owner, session, body });
  assert.equal((await request('test-email', {})).code, 409);
  safe = false;
  assert.equal((await request('announce', { confirm: true })).code, 409);
  assert.equal((await request('test-email', {})).code, 200);
  assert.equal(sent.length, 1);
  assert.equal((await request('announce', { confirm: 'true' })).code, 400);
  assert.equal((await request('announce', { confirm: true })).code, 202);
});

test('refresh verifies first playback using all retained history and freezes after closing', async () => {
  const requester = play(1, 11, 18);
  const prior = { ...play(2, 11, 17), date: +new Date(2025, 10, 1) / 1000 };
  const store = new Map();
  let clock = new Date(2027, 0, 16);
  let annual = 0;
  let lookups = 0;
  const snapshot = snapshotService({
    read: async (key, fallback) => store.get(key) ?? fallback,
    write: async (key, value) => store.set(key, value),
    now: () => clock, onError: () => {},
    requests: async () => [{ id: 1, createdAt: '2026-10-12T12:00:00Z', requestedBy: { plexId: 1 },
      media: { ratingKey: '11', mediaType: 'tv' } }],
    call: async (cmd, params) => {
      if (cmd === 'get_metadata') return { rating_key: '11', genres: ['Drama'], section_id: 2 };
      if (params.grandparent_rating_key) {
        assert.equal(params.grandparent_rating_key, '11');
        assert.equal(params.after, undefined);
        assert.equal(params.grouping, 1);
        lookups++;
        return { recordsFiltered: 3, data: [{ state: 'playing' }, prior, requester].slice(params.start, params.start + 2) };
      }
      annual++;
      return { recordsFiltered: 1, data: [requester] };
    },
  });
  assert.equal((await snapshot(settings)).refreshing, true);
  await tick();
  const finalized = (await snapshot(settings)).data;
  assert.equal(finalized.asOf, settings.close);
  assert.deepEqual(finalized.profiles[1].requests, { made: 1, watched: 1 });
  assert.equal(lookups, 2);
  clock = new Date(2027, 1, 1);
  assert.deepEqual(await snapshot(settings), { data: finalized });
  assert.equal(annual, 1);
});

test('taste cards use independent 70 percent thresholds and normalize split percentages', () => {
  const known = Array.from({ length: 7 }, () => play(1, 11, 1));
  const missing = Array.from({ length: 3 }, () => play(1, 13, 1));
  const animeRows = new Set([String(missing[0].row_id)]);
  const stats = rows => compute(rows, metadata, { range, animeSection: '3', animeRows }).profiles[1];
  const atThreshold = stats([...known, ...missing]);
  assert.deepEqual(atThreshold.genres, [['Drama', 7], ['Mystery', 7]]);
  assert.equal(atThreshold.genresPartial, true);
  assert.deepEqual(atThreshold.split, { Movies: 0, TV: 7, Anime: 1 });
  assert.equal(stats([...known.slice(1), ...missing]).genres, null);
  assert.deepEqual(stats([...known.slice(1), ...missing]).split, { Movies: 0, TV: 6, Anime: 1 });
  assert.equal(stats([...known.slice(2), ...missing, play(1, 14, 1)]).split, null);
  assert.deepEqual(splitPercentages(Object.entries(atThreshold.split)), [0, 88, 12]);
  assert.deepEqual(splitPercentages([['Movies', 1], ['TV', 1], ['Anime', 1]]), [34, 33, 33]);
});

test('removed anime is recovered by grouped row ID and missing metadata is retried after a day', async () => {
  const matched = play(1, 13, 1);
  const absent = play(1, 13, 2);
  const matchingHistory = [{ ...matched, reference_id: 700 }];
  const annual = [matched, absent, ...Array.from({ length: 5 }, () => play(1, 11, 3))];
  const disk = new Map();
  let clock = +now;
  let misses = 0;
  let animeCalls = 0;
  let failAnime = false;
  const logs = [];
  const snapshot = snapshotService({
    read: async (key, fallback) => disk.get(key) ?? fallback,
    write: async (key, value) => disk.set(key, structuredClone(value)),
    now: () => new Date(clock), animeSection: '3', requests: async () => [], onError: message => logs.push(message),
    call: async (cmd, params) => {
      if (cmd === 'get_metadata') {
        if (params.rating_key === '11') return { rating_key: '11', section_id: 2, genres: ['Drama'] };
        misses++;
        return null;
      }
      if (!params.section_id) return { data: annual, recordsFiltered: annual.length };
      assert.equal(params.section_id, '3');
      assert.equal(params.grouping, 1);
      assert.ok(params.after && params.before);
      animeCalls++;
      return { data: failAnime ? [] : matchingHistory, recordsFiltered: 1 };
    },
  });
  await snapshot(settings);
  await tick();
  assert.deepEqual((await snapshot(settings)).data.profiles[1].split, { Movies: 0, TV: 5, Anime: 1 });
  assert.equal(misses, 1);
  clock += 7 * 3600000;
  failAnime = true;
  await snapshot(settings);
  await tick();
  assert.deepEqual((await snapshot(settings)).data.profiles[1].split, { Movies: 0, TV: 5, Anime: 0 });
  assert.equal(misses, 1);
  assert.equal(animeCalls, 4);
  assert.match(logs[0], /fetch anime history failed/);
  clock += 17 * 3600000;
  await snapshot(settings);
  await tick();
  assert.equal(misses, 2);
});

test('request uncertainty depends on playback time, type and identity evidence', () => {
  const watched = { ...play(1, 23, 18), title: 'The Long Road!', year: 2019 };
  const old = { ...play(1, 24, 1), title: 'Old Play' };
  const unrelated = { ...play(1, 25, 18), title: 'Different Film' };
  const unknown = play(1, 26, 19);
  const episode = { ...play(1, 13, 20), title: 'Episode title', year: 2026,
    grandparent_title: 'Night Show', grandparent_year: 2017 };
  const requests = [
    { id: 1, media: { tmdbId: 400, mediaType: 'movie', title: 'The Long Road', year: '2019-01-01' } },
    { id: 2, media: { tmdbId: 450, mediaType: 'movie', title: 'Another Film', year: 2020 } },
    { id: 3, media: { tmdbId: 500, mediaType: 'tv', name: 'Night Show', firstAirDate: '2017-03-12' } },
  ].map(item => ({ ...item, createdAt: '2026-10-12', requestedBy: { plexId: 1 } }));
  const results = (rows, selected = requests) => compute(rows, {}, { range, requests: selected,
    firstPlays: new Map([['13', { userId: '1', at: episode.date * 1000 }]]) }).profiles[1].requests;
  assert.deepEqual(results([watched, old, unrelated, episode]), { made: 3, watched: 2, first: 'Night Show' });
  assert.deepEqual(results([watched, old, unrelated, episode, unknown]), { made: 3, watched: null, first: 'Night Show' });
  assert.deepEqual(results([old, unrelated, episode], [requests[1]]), { made: 1, watched: 0 });
  assert.deepEqual(results([watched, { ...watched, user_id: 2, rating_key: 30 }], [requests[0]]), { made: 1, watched: null });
  assert.deepEqual(results([unknown], [{ ...requests[1], media: { ...requests[1].media, ratingKey: '22' } }]), { made: 1, watched: 0 });
});

test('story falls back to history thumbs and the banner prefers titles still in the library', async () => {
  const rows = [
    { ...play(1, 13, 17), grandparent_title: 'Lost Series', grandparent_thumb: '/library/metadata/13/thumb/42' },
    { ...play(1, 20, 17), thumb: '/library/metadata/20/thumb/2' },
    { ...play(1, 23, 17), title: 'Lost Film', thumb: '/library/metadata/23/thumb/3' },
  ];
  const data = { ...compute(rows, metadata, { range }), year: 2026, asOf: '2026-12-20' };
  const story = storyFor(data, '1', settings.name, settings, 'Viewer');
  assert.match(story.show.poster, /metadata%2F13%2Fthumb%2F42$/);
  assert.match(story.movies[0].backupPoster, /metadata%2F20%2Fthumb%2F2$/);
  assert.match(story.movies[1].poster, /metadata%2F23%2Fthumb%2F3$/);
  const router = createRouter({ read: async () => settings, snapshot: async () => ({ data }), now: () => now });
  const banner = await invoke(router, 'get', '/availability', { user: { id: 1 } });
  assert.deepEqual(banner.data.posters.map(item => item.title), ['Signal Beam']);
});

test('request source fills in missing title details only for plausible later plays', async () => {
  const row = { ...play(1, 23, 18), title: 'The Long Road', year: 2019 };
  const requests = [
    { id: 1, media: { tmdbId: 400, mediaType: 'movie' } },
    { id: 2, media: { tmdbId: 401, mediaType: 'tv' } },
  ].map(item => ({ ...item, createdAt: '2026-10-12', requestedBy: { plexId: 1 } }));
  const endpoints = [];
  const disk = new Map();
  const snapshot = snapshotService({
    read: async (key, fallback) => disk.get(key) ?? fallback,
    write: async (key, value) => disk.set(key, value),
    now: () => now, requests: async () => requests,
    requestClient: {
      get: async endpoint => {
        endpoints.push(endpoint);
        return { data: { title: 'The Long Road', releaseDate: '2019-04-12' } };
      },
    },
    call: async cmd => cmd === 'get_history' ? { recordsFiltered: 1, data: [row] } : null,
  });
  await snapshot(settings);
  await tick();
  assert.deepEqual(endpoints, ['/movie/400']);
  assert.deepEqual((await snapshot(settings)).data.profiles[1].requests,
    { made: 2, watched: 1, first: 'The Long Road' });
});

test('signed email art returns a title JPEG when Plex thumbs fail', async t => {
  const axios = require('axios');
  const get = t.mock.method(axios, 'get', async () => { throw new Error('Missing poster'); });
  const item = { key: '20', title: 'Signal Beam', thumb: '/library/metadata/20/thumb/1',
    historyThumb: '/library/metadata/20/thumb/2' };
  const { html } = announcement({
    userId: 1, name: settings.name, open: settings.open, close: settings.close, posters: [item],
  });
  const [url] = html.match(/\/art\/20\.jpg\?[^"]+/);
  const query = Object.fromEntries(new URLSearchParams(url.split('?')[1].replaceAll('&amp;', '&')));
  const router = createRouter({ read: async () => settings });
  const sendArt = fields => invoke(router, 'get', '/art/:key.jpg', { params: { key: '20' }, query: fields });
  assert.equal((await sendArt({ ...query, b: '/library/metadata/99/thumb/2' })).code, 404);
  assert.equal(get.mock.callCount(), 0);
  const response = await sendArt(query);
  assert.equal(response.type, 'jpeg');
  assert.deepEqual(response.data, await posterPlaceholder(item.title));
  assert.deepEqual(get.mock.calls.map(call => call.arguments[0].match(/\/library\/.*$/)[0]),
    [item.thumb, item.historyThumb, '/library/metadata/20/thumb']);
});
