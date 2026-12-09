const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const lib = require('../public/admin-library');

const ago = t => `@${t}`;

test('indexerStatus: healthy, disabled, failing and login expired', () => {
  assert.deepEqual(lib.indexerStatus({ healthy: true, reason: null }), { state: 'ok', label: 'Healthy' });
  assert.deepEqual(lib.indexerStatus({ healthy: false, reason: 'Disabled' }), { state: 'off', label: 'Disabled' });
  assert.deepEqual(lib.indexerStatus({ healthy: false, reason: '2026-12-09T10:00:00Z' }), { state: 'bad', label: 'Failing' });
  assert.deepEqual(lib.indexerStatus({ healthy: false, reason: 'Failing' }), { state: 'bad', label: 'Failing' });
  assert.deepEqual(lib.indexerStatus({ healthy: false, reason: 'Invalid credentials' }), { state: 'bad', label: 'Login expired' });
  assert.deepEqual(lib.indexerStatus(null), { state: 'bad', label: 'Failing' });
});

test('indexerStatus: a failed Prowlarr test wins over the health flag', () => {
  const login = { at: 1, results: [{ app: 'prowlarr', ok: false, message: 'Login or cookie expired — update it in Prowlarr' }] };
  const other = { at: 1, results: [{ app: 'prowlarr', ok: false, message: 'HTTP 500' }] };
  assert.equal(lib.indexerStatus({ healthy: true }, login).label, 'Login expired');
  assert.equal(lib.indexerStatus({ healthy: false, reason: '2026-12-09T10:00:00Z' }, login).label, 'Login expired');
  assert.equal(lib.indexerStatus({ healthy: true }, other).label, 'Failing');
  // Only Prowlarr's own result changes the chip; a Sonarr/Radarr miss does not.
  const synced = { at: 1, results: [{ app: 'prowlarr', ok: true }, { app: 'radarr', ok: false, message: 'Not synced to this app' }] };
  assert.equal(lib.indexerStatus({ healthy: true }, synced).label, 'Healthy');
  // Disabled stays Disabled whatever a test said.
  assert.equal(lib.indexerStatus({ healthy: false, reason: 'Disabled' }, login).label, 'Disabled');
});

test('indexerDetail: last test result, apps with the same outcome grouped', () => {
  const t = { at: 5, results: [
    { app: 'prowlarr', ok: false, message: 'Login or cookie expired — update it in Prowlarr' },
    { app: 'sonarr', ok: false, message: 'Login or cookie expired — update it in Prowlarr' },
    { app: 'radarr', ok: true, message: 'OK' },
  ] };
  assert.deepEqual(lib.indexerDetail({ healthy: false }, t, ago), [
    { text: 'Tested @5', state: '' },
    { text: 'Prowlarr, Sonarr: Login or cookie expired — update it in Prowlarr', state: 'bad' },
    { text: 'Radarr OK', state: 'ok' },
  ]);
  const t2 = { at: 7, results: [{ app: 'prowlarr', ok: true }, { app: 'sonarr', ok: true }, { app: 'radarr', ok: false, message: 'Not synced to this app' }] };
  assert.deepEqual(lib.indexerDetail({ healthy: true }, t2, ago).map(p => p.text), ['Tested @7', 'Prowlarr, Sonarr OK', 'Radarr not synced']);
});

test('indexerDetail: without a test, what Prowlarr reports', () => {
  assert.deepEqual(lib.indexerDetail({ healthy: true }, undefined, ago), [{ text: 'No recent failures', state: '' }]);
  assert.deepEqual(lib.indexerDetail({ healthy: false, reason: 'Disabled' }, null, ago), [{ text: 'Turned off in Prowlarr', state: '' }]);
  const iso = '2026-12-09T10:00:00Z';
  assert.deepEqual(lib.indexerDetail({ healthy: false, reason: iso }, null, ago), [{ text: `Last failure @${Date.parse(iso)}`, state: 'bad' }]);
  assert.deepEqual(lib.indexerDetail({ healthy: false, reason: 'Failing' }, null, ago), [{ text: 'Prowlarr reports failures', state: 'bad' }]);
  assert.deepEqual(lib.indexerDetail({ healthy: false, reason: 'Some error text' }, null, ago), [{ text: 'Some error text', state: 'bad' }]);
  // An empty results list is no test at all.
  assert.deepEqual(lib.indexerDetail({ healthy: true }, { at: 1, results: [] }, ago), [{ text: 'No recent failures', state: '' }]);
});

test('failureTime only accepts ISO timestamps', () => {
  assert.equal(lib.failureTime('2026-12-09T10:00:00Z'), Date.parse('2026-12-09T10:00:00Z'));
  assert.equal(lib.failureTime('Disabled'), null);
  assert.equal(lib.failureTime('2026-13-99Tnonsense'), null);
  assert.equal(lib.failureTime(null), null);
});

test('appName title-cases known and unknown apps', () => {
  assert.equal(lib.appName('sonarr'), 'Sonarr');
  assert.equal(lib.appName('lidarr'), 'Lidarr');
  assert.equal(lib.appName(''), 'App');
});

test('indexerCounts splits failing from disabled and uses tests', () => {
  const list = [
    { id: 1, healthy: false, reason: '2026-12-09T10:00:00Z' },
    { id: 2, healthy: false, reason: 'Disabled' },
    { id: 3, healthy: true },
    { id: 4, healthy: true },
  ];
  assert.deepEqual(lib.indexerCounts(list), { total: 4, failing: 1, disabled: 1 });
  const tests = { 3: { at: 1, results: [{ app: 'prowlarr', ok: false, message: 'cookie expired' }] } };
  assert.deepEqual(lib.indexerCounts(list, id => tests[id]), { total: 4, failing: 2, disabled: 1 });
  assert.deepEqual(lib.indexerCounts(null), { total: 0, failing: 0, disabled: 0 });
});

test('listCount: rows, a known zero, or unknown while loading or failed', () => {
  assert.equal(lib.listCount(3, ''), 3);
  assert.equal(lib.listCount(0, 'Nothing stuck.'), 0);
  assert.equal(lib.listCount(0, 'No import issues.'), 0);
  assert.equal(lib.listCount(0, 'Loading…'), null);
  assert.equal(lib.listCount(0, 'Could not load import issues.'), null);
  assert.equal(lib.listCount(0, 'qBittorrent not configured.'), null);
  assert.equal(lib.listCount(0, ''), null);
});

test('parseCount reads a plain integer only', () => {
  assert.equal(lib.parseCount(' 270 '), 270);
  assert.equal(lib.parseCount('2.41'), null);
  assert.equal(lib.parseCount('—'), null);
  assert.equal(lib.parseCount(undefined), null);
});

test('librarySummary builds the page header line', () => {
  assert.equal(lib.librarySummary({ seeding: 270, stuck: 0, imports: 0, indexers: { total: 16, failing: 0, disabled: 0 } }),
    '270 seeding · 0 import issues · 16 indexers, all healthy');
  assert.equal(lib.librarySummary({ seeding: 1, stuck: 2, imports: 1, indexers: { total: 6, failing: 1, disabled: 1 } }),
    '1 seeding · 2 stuck downloads · 1 import issue · 6 indexers, 1 failing, 1 disabled');
  assert.equal(lib.librarySummary({ stuck: 1, indexers: { total: 1, failing: 0, disabled: 0 } }), '1 stuck download · 1 indexer, healthy');
  // Unknown parts are left out; nothing known gives an empty string.
  assert.equal(lib.librarySummary({ seeding: null, stuck: null, imports: null, indexers: null }), '');
  assert.equal(lib.librarySummary({ indexers: { total: 0, failing: 0, disabled: 0 } }), '');
  assert.equal(lib.librarySummary(undefined), '');
});

test('header count labels', () => {
  assert.deepEqual(lib.sceneCountLabel(3), { text: '3 new', title: '3 new releases' });
  assert.deepEqual(lib.sceneCountLabel(1), { text: '1 new', title: '1 new release' });
  assert.equal(lib.sceneCountLabel(0), null);
  assert.deepEqual(lib.gapCountLabel(5, 2), { text: '5 missing', title: '5 movies missing across 2 collections' });
  assert.deepEqual(lib.gapCountLabel(1, 1), { text: '1 missing', title: '1 movie missing across 1 collection' });
  assert.equal(lib.gapCountLabel(0, 3), null);
});

// Same guard as cssBalanced.test.js, for this page's own stylesheet.
test('public/admin-library.css braces are balanced', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'admin-library.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  let depth = 0;
  for (const ch of css) {
    if (ch === '{') depth++;
    else if (ch === '}') depth--;
    assert.ok(depth >= 0, 'unexpected closing brace');
  }
  assert.strictEqual(depth, 0, 'unclosed block in admin-library.css');
});
