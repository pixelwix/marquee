const { test } = require('node:test');
const assert = require('node:assert/strict');
const { findStuck, toAlert, isOpen } = require('../lib/stuckBookRequests');
const { planReconciliation } = require('../lib/alerts');

const DAY = 86400000;
const now = Date.parse('2026-12-09T12:00:00Z');
const row = (o) => ({ id: 1, title: 'T', username: 'x@example.com', status: 'sent', notified: 0, created_at: now - 10 * DAY, updated_at: now - 10 * DAY, ...o });

test('isOpen: pending and unfinished sent rows are open; terminal ones are not', () => {
  assert.equal(isOpen(row({ status: 'pending' })), true);
  assert.equal(isOpen(row({ rmab_status: 'searching' })), true);
  assert.equal(isOpen(row({ rmab_status: null })), true);
  assert.equal(isOpen(row({ rmab_status: 'available' })), false);
  assert.equal(isOpen(row({ rmab_status: 'failed' })), false);
  assert.equal(isOpen(row({ notified: 1 })), false);
  assert.equal(isOpen(row({ status: 'declined' })), false);
  assert.equal(isOpen(row({ status: 'rejected' })), false);
});

test('findStuck applies the 3-day threshold on updated_at', () => {
  const rows = [
    row({ id: 1, status: 'pending', updated_at: now - 3 * DAY }),
    row({ id: 2, status: 'pending', updated_at: now - 3 * DAY + 1000 }),
  ];
  assert.deepEqual(findStuck(rows, now).map(r => r.id), [1]);
  assert.equal(findStuck(rows, now, 1).length, 2);
});

test('findStuck falls back to created_at when updated_at is missing', () => {
  const [r] = findStuck([row({ status: 'pending', updated_at: null, created_at: now - 5 * DAY })], now);
  assert.equal(r.daysStuck, 5);
  assert.deepEqual(findStuck([row({ updated_at: null, created_at: null })], now), []);
});

test('reasons: legacy, approval, no progress', () => {
  const out = findStuck([
    row({ id: 1, rmab_request_id: 'old-1', bo_request_id: null, rmab_status: 'pending' }),
    row({ id: 2, status: 'pending' }),
    row({ id: 3, bo_request_id: 'bo-3', rmab_request_id: null, rmab_status: 'searching' }),
    row({ id: 4, bo_request_id: 'bo-4', rmab_request_id: 'old-4', rmab_status: 'searching' }),
  ], now);
  const by = Object.fromEntries(out.map(r => [r.id, r.reason]));
  assert.equal(by[1], 'legacy ReadMeABook request, that service is retired');
  assert.equal(by[2], 'waiting for owner approval');
  assert.equal(by[3], 'no progress reported');
  assert.equal(by[4], 'no progress reported');
});

test('findStuck sorts most stuck first, skips terminal rows, does not mutate input', () => {
  const rows = [
    row({ id: 1, updated_at: now - 4 * DAY }),
    row({ id: 2, updated_at: now - 20 * DAY }),
    row({ id: 3, updated_at: now - 30 * DAY, rmab_status: 'available' }),
    row({ id: 4, updated_at: now - 9 * DAY, status: 'declined' }),
  ];
  const out = findStuck(rows, now);
  assert.deepEqual(out.map(r => r.id), [2, 1]);
  assert.deepEqual(out.map(r => r.daysStuck), [20, 4]);
  assert.equal(rows[0].daysStuck, undefined);
  assert.deepEqual(findStuck(null, now), []);
});

test('toAlert: null when nothing stuck so the alert auto-resolves', () => {
  assert.equal(toAlert([]), null);
});

test('toAlert: one low-severity alert with counts and titles only, no requester', () => {
  const stuck = findStuck([
    row({ id: 1, title: 'Old Book', status: 'pending', username: 'mom@example.com' }),
    row({ id: 2, title: 'Legacy Book', rmab_request_id: 'o', username: 'dad@example.com' }),
  ], now);
  const a = toAlert(stuck);
  assert.equal(a.key, 'books:stuck:summary');
  assert.equal(a.severity, 'warning');
  assert.equal(a.source, 'stuck');
  assert.equal(a.title, '2 audiobook requests stuck');
  assert.match(a.detail, /1 waiting for owner approval/);
  assert.match(a.detail, /1 legacy ReadMeABook request/);
  assert.match(a.detail, /Old Book \(10d\)/);
  assert.doesNotMatch(JSON.stringify(a), /example\.com/);
  assert.equal(toAlert(stuck.slice(0, 1)).title, '1 audiobook request stuck');
});

test('toAlert truncates the title list', () => {
  const rows = Array.from({ length: 8 }, (_, i) => row({ id: i, title: `B${i}`, updated_at: now - (10 + i) * DAY }));
  const a = toAlert(findStuck(rows, now));
  assert.match(a.detail, /and 3 more/);
  assert.doesNotMatch(a.detail, /B0 /);
});

test('alert lifecycle: reconcile resolves the open alert once the scope reports none', () => {
  const alert = toAlert(findStuck([row({ status: 'pending' })], now));
  const openRow = { ...alert, status: 'open', app: 'books', source: 'stuck', first_seen_at: now };
  const cleared = planReconciliation([openRow], ['books:stuck'], [], now);
  assert.deepEqual(cleared.resolves, ['books:stuck:summary']);
  const still = planReconciliation([openRow], ['books:stuck'], [alert], now);
  assert.deepEqual(still.resolves, []);
});
