const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const S = require('../public/admin-system');

const svc = (key, status, extra = {}) => ({ key, label: key, health: { status, ...extra } });

test('serviceState maps health status to LED/edge state', () => {
  assert.equal(S.serviceState('online'), 'ok');
  assert.equal(S.serviceState('error'), 'bad');
  assert.equal(S.serviceState('unconfigured'), 'off');
  assert.equal(S.serviceState(undefined), 'off');
});

test('serviceVersion turns version strings into a short chip and leaves other details alone', () => {
  assert.deepEqual(S.serviceVersion('1.43.5.10389-abc123'), { short: 'v1.43.5', full: 'v1.43.5.10389-abc123' });
  assert.deepEqual(S.serviceVersion('4.0.11.2680'), { short: 'v4.0.11', full: 'v4.0.11.2680' });
  assert.deepEqual(S.serviceVersion('v2.1'), { short: 'v2.1', full: 'v2.1' });
  for (const d of ['Operational', '3 volumes', '12 monitors', 'Notifier verified', 'CP1500PFCLCD', '1.2.3 (build)', '', null, undefined, 42]) {
    assert.equal(S.serviceVersion(d), null, String(d));
  }
});

test('formatLatency', () => {
  assert.equal(S.formatLatency(42.4), '42 ms');
  assert.equal(S.formatLatency(0), '0 ms');
  assert.equal(S.formatLatency(1530), '1.5 s');
  assert.equal(S.formatLatency(undefined), '');
  assert.equal(S.formatLatency(null), '');
  assert.equal(S.formatLatency(-1), '');
  assert.equal(S.formatLatency('x'), '');
});

test('servicesSummary counts online, down, updates and unconfigured', () => {
  const services = [svc('plex', 'online'), svc('sonarr', 'online'), svc('radarr', 'error'), svc('sab', 'unconfigured'), { key: 'x', label: 'x' }];
  assert.equal(S.servicesSummary(services, { plex: { updateAvailable: true }, sonarr: { updateAvailable: false } }),
    '2 online · 1 down · 1 update available · 2 not configured');
  assert.equal(S.servicesSummary([svc('a', 'online'), svc('b', 'online')], {}), '2 online');
  assert.equal(S.servicesSummary([svc('a', 'online'), svc('b', 'online')], { a: { updateAvailable: true }, b: { updateAvailable: true } }),
    '2 online · 2 updates available');
  assert.equal(S.servicesSummary([], {}), 'No services');
  assert.equal(S.servicesSummary(null), 'No services');
});

test('upsState and upsPhrase read NUT status flags', () => {
  assert.equal(S.upsState('OL CHRG'), 'ok');
  assert.equal(S.upsState('OB DISCHRG'), 'warn');
  assert.equal(S.upsState('OB LB'), 'bad');
  assert.equal(S.upsState('OL RB'), 'bad');
  assert.equal(S.upsState(''), 'off');
  assert.equal(S.upsState(undefined), 'off');
  assert.equal(S.upsPhrase('OL CHRG'), 'online');
  assert.equal(S.upsPhrase('OB DISCHRG'), 'on battery');
  assert.equal(S.upsPhrase('OB LB'), 'low battery');
  assert.equal(S.upsPhrase(null), 'status unknown');
});

test('formatRuntime', () => {
  assert.equal(S.formatRuntime(45), '45s');
  assert.equal(S.formatRuntime(2700), '45m');
  assert.equal(S.formatRuntime(5400), '1h 30m');
  assert.equal(S.formatRuntime(3600), '1h 00m');
  assert.equal(S.formatRuntime(0), '');
  assert.equal(S.formatRuntime(null), '');
});

test('monitors: state, problems first, summary', () => {
  assert.equal(S.monitorState('up'), 'ok');
  assert.equal(S.monitorState('down'), 'bad');
  assert.equal(S.monitorState('pending'), 'warn');
  assert.equal(S.monitorState('maintenance'), 'off');
  const list = [{ name: 'a', status: 'up' }, { name: 'b', status: 'pending' }, { name: 'c', status: 'up' }, { name: 'd', status: 'down' }];
  assert.deepEqual(S.sortMonitors(list).map(m => m.name), ['d', 'b', 'a', 'c']);
  assert.deepEqual(S.sortMonitors(null), []);
  assert.deepEqual(S.monitorsSummary(list), { total: 4, up: 2, text: '2 of 4 monitors up' });
  assert.equal(S.monitorsSummary([{ status: 'up' }, { status: 'up' }]).text, 'all 2 monitors up');
  assert.equal(S.monitorsSummary([{ status: 'up' }]).text, '1 monitor up');
  assert.equal(S.monitorsSummary([]).text, '');
});

test('statusSummary', () => {
  assert.equal(S.statusSummary({ ups: { status: 'OL', batteryChargePercent: 100 }, monitors: [{ status: 'up' }, { status: 'down' }] }),
    'UPS online · 100% charged · 1 of 2 monitors up');
  assert.equal(S.statusSummary({ ups: null, monitors: [] }), 'Nothing configured');
  assert.equal(S.statusSummary({ ups: { status: 'OB' }, monitors: [] }), 'UPS on battery');
  assert.equal(S.statusSummary(undefined), 'Nothing configured');
});

test('scriptState follows the old badge order', () => {
  assert.equal(S.scriptState({ running: true, status: 'late' }), 'run');
  assert.equal(S.scriptState({ status: 'late' }), 'bad');
  assert.equal(S.scriptState({ status: 'ok', logHasErrors: true }), 'bad');
  assert.equal(S.scriptState({ status: 'never' }), 'off');
  assert.equal(S.scriptState({ status: 'unknown' }), 'off');
  assert.equal(S.scriptState({ status: 'ok' }), 'ok');
  assert.equal(S.scriptState(undefined), 'off');
});

test('scriptsSummary', () => {
  const jobs = [...Array(17)].map(() => ({ status: 'ok' })).concat([{ status: 'late' }, { status: 'ok', logHasErrors: true }]);
  assert.equal(S.scriptsSummary(jobs), '19 scripts · 17 running fine · 2 need a look');
  assert.equal(S.scriptsSummary(jobs.slice(0, 18)), '18 scripts · 17 running fine · 1 needs a look');
  assert.equal(S.scriptsSummary([{ status: 'ok' }]), '1 script · all running fine');
  assert.equal(S.scriptsSummary([]), 'No scheduled scripts found');
  assert.equal(S.scriptsSummary(null), '');
  assert.equal(S.scriptsSummary([{ status: 'ok' }, { status: 'x' }], j => j.status === 'x'), '2 scripts · 1 running fine · 1 needs a look');
});

const ev = (kind, action, success = true, extra = {}) => ({ kind, action, success, statusCode: success ? 200 : 403, actorName: 'owner', at: 0, ...extra });

test('auditKind classifies sign-ins, owner actions, denials and opt-outs', () => {
  assert.deepEqual(S.auditKind(ev('security', 'login_success')), { type: 'signin', label: 'Sign-in', tone: 'ok' });
  assert.deepEqual(S.auditKind(ev('security', 'logout')), { type: 'signin', label: 'Sign-out', tone: '' });
  assert.deepEqual(S.auditKind(ev('security', 'login_denied', false)), { type: 'denied', label: 'Denied', tone: 'bad' });
  assert.deepEqual(S.auditKind(ev('security', 'access_denied', false)), { type: 'denied', label: 'Denied', tone: 'bad' });
  assert.deepEqual(S.auditKind(ev('security', 'login_verification_error', false)), { type: 'denied', label: 'Error', tone: 'bad' });
  assert.deepEqual(S.auditKind(ev('security', 'recap_unsubscribe')), { type: 'optout', label: 'Opt-out', tone: 'warn' });
  assert.deepEqual(S.auditKind(ev('security', 'recap_resubscribe')), { type: 'optout', label: 'Opt-in', tone: 'ok' });
  assert.deepEqual(S.auditKind(ev('admin', 'POST /api/scripts/abc/run')), { type: 'owner', label: 'Run', tone: '' });
  assert.deepEqual(S.auditKind(ev('admin', 'POST /api/prowlarr/indexers/:id/test')), { type: 'owner', label: 'Run', tone: '' });
  assert.deepEqual(S.auditKind(ev('admin', 'POST /api/owner/wanted/search-all')), { type: 'owner', label: 'Run', tone: '' });
  assert.deepEqual(S.auditKind(ev('admin', 'PUT /api/scripts/:id schedule')), { type: 'owner', label: 'Change', tone: '' });
  assert.deepEqual(S.auditKind(ev('admin', 'DELETE /api/invite/:shareId')), { type: 'owner', label: 'Delete', tone: 'warn' });
  assert.deepEqual(S.auditKind(ev('admin', 'year_recap_preview')), { type: 'owner', label: 'Owner', tone: '' });
  assert.deepEqual(S.auditKind(ev('admin', 'POST /api/runner/x', false)), { type: 'denied', label: 'Failed', tone: 'bad' });
  assert.deepEqual(S.auditKind(ev('mystery', 'x')), { type: 'other', label: 'Event', tone: '' });
  assert.deepEqual(S.auditKind(null), { type: 'denied', label: 'Failed', tone: 'bad' });
});

test('auditDetail joins action, status code and masked network', () => {
  assert.equal(S.auditDetail(ev('admin', 'POST /api/owner/media-cache/flush', true, { ipPrefix: '203.0.113.0/24' })),
    'POST /api/owner/media-cache/flush · 200 · 203.0.113.0/24');
  assert.equal(S.auditDetail(ev('security', 'access_denied', false, { detail: { method: 'POST', path: '/api/x' } })),
    'access denied · POST /api/x · 403');
  assert.equal(S.auditDetail({ kind: 'security', action: 'logout' }), 'logout');
  assert.equal(S.auditDetail({}), '');
});

test('audit filter chips list only types present, and filtering matches them', () => {
  const rows = [ev('security', 'login_success'), ev('admin', 'POST /api/x'), ev('admin', 'PUT /api/y'), ev('security', 'access_denied', false)];
  assert.deepEqual(S.auditFilterChips(rows), [
    { key: 'all', label: 'All', count: 4, warn: false },
    { key: 'signin', label: 'Sign-ins', count: 1, warn: false },
    { key: 'owner', label: 'Owner actions', count: 2, warn: false },
    { key: 'denied', label: 'Denied & failed', count: 1, warn: true }
  ]);
  assert.equal(S.filterAudit(rows, 'all').length, 4);
  assert.equal(S.filterAudit(rows, 'owner').length, 2);
  assert.equal(S.filterAudit(rows, 'optout').length, 0);
  assert.deepEqual(S.auditFilterChips(null), [{ key: 'all', label: 'All', count: 0, warn: false }]);
});

test('auditSummary', () => {
  assert.equal(S.auditSummary([ev('security', 'login_success'), ev('security', 'access_denied', false)]), '2 recent events · 1 denied or failed');
  assert.equal(S.auditSummary([ev('security', 'login_success')]), '1 recent event · nothing denied or failed');
  assert.equal(S.auditSummary([]), 'No events recorded yet');
  assert.equal(S.auditSummary(null), '');
});

test('public/admin-system.css braces are balanced', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'admin-system.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  let depth = 0;
  for (const ch of css) {
    if (ch === '{') depth++;
    else if (ch === '}') depth--;
    assert.ok(depth >= 0, 'unexpected closing brace');
  }
  assert.equal(depth, 0, 'unclosed block in admin-system.css');
});

test('admin.html: one page header per System page, ahead of its card, with unique ids', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'admin.html'), 'utf8');
  for (const page of ['services', 'status', 'scripts', 'audit']) {
    const head = html.indexOf(`<section class="page-head" id="${page}-head" data-section="${page}">`);
    const card = html.indexOf(`<section class="card span4 admin-page" id="panel-${page}" data-section="${page}">`);
    assert.ok(head > 0, `${page} header`);
    assert.ok(card > head, `${page} card`);
    assert.equal(html.slice(head + 1, card).split('<section').length, 1, `${page} header sits right before its card`);
    assert.equal(html.split(`id="${page}-head-sub"`).length, 2, `${page}-head-sub is unique`);
  }
  const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map(m => m[1]);
  assert.equal(ids.length, new Set(ids).size, 'duplicate id in admin.html');
});
