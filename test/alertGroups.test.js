const { test } = require('node:test');
const assert = require('node:assert/strict');
const { alertGroupKey, annotateAlertGroups } = require('../lib/alertGroups');

const A = (key, o = {}) => ({ key, app: 'sonarr', source: 'health', severity: 'warning', title: 'x', ...o });

test('one indexer failing across Prowlarr, Sonarr and Radarr groups under the first (lead) alert', () => {
  const list = [
    A('prowlarr:health:1', { app: 'prowlarr', severity: 'error', title: 'Indexers unavailable due to failures: IPTorrents' }),
    A('sonarr:import:9', { source: 'import', title: 'Some Show' }),
    A('sonarr:health:2', { title: 'Indexers unavailable due to failures for more than 6 hours: IPTorrents (Prowlarr)' }),
    A('radarr:health:3', { app: 'radarr', title: 'Indexers unavailable due to failures for more than 6 hours: IPTorrents (Prowlarr)' }),
  ];
  const out = annotateAlertGroups(list);
  assert.equal(out.length, 4);
  assert.deepEqual(out.map(a => a.key), ['prowlarr:health:1', 'sonarr:health:2', 'radarr:health:3', 'sonarr:import:9']);
  for (const a of out.slice(0, 3)) {
    assert.equal(a.groupKey, 'subject:iptorrents');
    assert.equal(a.groupLead, 'prowlarr:health:1');
    assert.equal(a.groupSize, 3);
  }
  assert.deepEqual([out[3].groupKey, out[3].groupLead, out[3].groupSize], [null, null, 1]);
});

test('the same message from different apps or sources groups by its title without app names', () => {
  const k1 = alertGroupKey(A('a', { title: 'Unable to communicate with qBittorrent (Sonarr)' }));
  const k2 = alertGroupKey(A('b', { app: 'radarr', source: 'log-triage', title: 'Unable to communicate with qBittorrent (Radarr)' }));
  assert.equal(k1, k2);
  assert.notEqual(k1, alertGroupKey(A('c', { title: 'Unable to communicate with SABnzbd' })));
});

test('a colon phrase that is not about an indexer/client/list does not group by subject', () => {
  assert.equal(alertGroupKey(A('a', { title: 'Disk check failed: Connection refused' })).startsWith('title:'), true);
  assert.notEqual(
    alertGroupKey(A('a', { title: 'Disk check failed: Connection refused' })),
    alertGroupKey(A('b', { title: 'Plex scan failed: Connection refused' })),
  );
});

test('a different indexer set is a different group; order and case of names do not matter', () => {
  const k = t => alertGroupKey(A('a', { title: t }));
  assert.equal(k('Indexers unavailable: B, a'), k('Indexers are unavailable due to failures: A, b'));
  assert.notEqual(k('Indexers unavailable: A'), k('Indexers unavailable: A, B'));
});

test('import alerts group by blocked-import reason; per-item sources never group', () => {
  const hint = label => ({ label, guidance: 'g' });
  const out = annotateAlertGroups([
    A('sonarr:import:1', { source: 'import', title: 'Show A', importHint: hint('Sample file') }),
    A('radarr:import:2', { source: 'import', app: 'radarr', title: 'Film B', importHint: hint('Sample file') }),
    A('sonarr:import:3', { source: 'import', title: 'Show C', importHint: null }),
    A('sonarr:wanted:1', { source: 'wanted', title: 'Same' }),
    A('sonarr:wanted:2', { source: 'wanted', title: 'Same' }),
    A('downloads:attention:t1', { source: 'attention', title: 'Same' }),
  ]);
  assert.equal(out[0].groupSize, 2);
  assert.equal(out[1].groupLead, 'sonarr:import:1');
  assert.ok(out.slice(2).every(a => a.groupKey === null && a.groupSize === 1));
});

test('a lone alert with a group key is not marked as grouped, and nothing is ever dropped', () => {
  const out = annotateAlertGroups([A('a', { title: 'Indexers unavailable: X' }), A('b', { title: 'Something else' })]);
  assert.deepEqual(out.map(a => [a.key, a.groupKey, a.groupSize]), [['a', null, 1], ['b', null, 1]]);
  assert.deepEqual(annotateAlertGroups(null), []);
  assert.deepEqual(annotateAlertGroups([]), []);
});

test('input alerts are not mutated', () => {
  const a = A('a', { title: 'Indexers unavailable: X' });
  const b = A('b', { title: 'Indexers unavailable: X' });
  annotateAlertGroups([a, b]);
  assert.equal('groupKey' in a, false);
});
