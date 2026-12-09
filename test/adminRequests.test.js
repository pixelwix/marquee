const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { requestsSummary, issueSeverity, rowType, withoutStuckNote, withoutIssueType, stuckLabel } = require('../public/admin-requests');

test('requestsSummary counts what is waiting and what is wanted', () => {
  assert.strictEqual(requestsSummary({ requests: 3, issues: 1, wanted: 18, overdue: 4 }), '3 requests, 1 issue waiting · 18 wanted, 4 overdue');
  assert.strictEqual(requestsSummary({ requests: 1, issues: 2, wanted: 5 }), '1 request, 2 issues waiting · 5 wanted');
  assert.strictEqual(requestsSummary({ requests: 0, issues: 2 }), '2 issues waiting');
  assert.strictEqual(requestsSummary({ requests: 1 }), '1 request waiting');
});

test('requestsSummary with nothing waiting', () => {
  assert.strictEqual(requestsSummary({}), 'Nothing waiting on you');
  assert.strictEqual(requestsSummary(), 'Nothing waiting on you');
  assert.strictEqual(requestsSummary({ wanted: 1, overdue: 1 }), 'Nothing waiting on you · 1 wanted, 1 overdue');
  // overdue without anything wanted is ignored (stale list)
  assert.strictEqual(requestsSummary({ wanted: 0, overdue: 3 }), 'Nothing waiting on you');
});

test('issueSeverity: only a title that will not play is an error', () => {
  assert.strictEqual(issueSeverity("Doesn't play"), 'error');
  assert.strictEqual(issueSeverity('Wrong audio'), 'warning');
  assert.strictEqual(issueSeverity('Subtitles'), 'warning');
  assert.strictEqual(issueSeverity('Other'), 'warning');
  assert.strictEqual(issueSeverity(undefined), 'warning');
});

test('rowType labels each list', () => {
  assert.deepStrictEqual(rowType('pending', { mediaType: 'tv' }), { label: 'TV', tone: '' });
  assert.deepStrictEqual(rowType('pending', { mediaType: 'movie' }), { label: 'Movie', tone: '' });
  assert.deepStrictEqual(rowType('books', { mediaType: 'movie' }), { label: 'Audiobook', tone: '' });
  assert.deepStrictEqual(rowType('issues', { issueType: "Doesn't play" }), { label: "Doesn't play", tone: 'bad' });
  assert.deepStrictEqual(rowType('issues', { issueType: 'Subtitles' }), { label: 'Subtitles', tone: 'warn' });
  assert.deepStrictEqual(rowType('issues', {}), { label: 'Other', tone: 'warn' });
  assert.deepStrictEqual(rowType('wanted', { mediaType: 'movie' }), { label: 'Movie', tone: '' });
  assert.deepStrictEqual(rowType('wanted', { mediaType: 'tv', season: 2, episode: 3 }), { label: 'TV', tone: '' });
  assert.deepStrictEqual(rowType('pending', null), { label: 'Movie', tone: '' });
});

test('withoutStuckNote removes only the exact stuck ending', () => {
  const line = 'Becky · 2 days ago · Standard · Stuck 6d, waiting for approval';
  assert.strictEqual(withoutStuckNote(line, 6), 'Becky · 2 days ago · Standard');
  assert.strictEqual(withoutStuckNote(line, 5), line, 'a different day count is not ours to remove');
  assert.strictEqual(withoutStuckNote('Becky · 2 days ago', 6), 'Becky · 2 days ago');
  assert.strictEqual(withoutStuckNote(null, 6), '');
});

test('withoutIssueType drops the type the chip already shows', () => {
  assert.strictEqual(withoutIssueType('Becky · Wrong audio · 4h ago', 'Becky', 'Wrong audio'), 'Becky · 4h ago');
  assert.strictEqual(withoutIssueType("Me · Doesn't play · 3d ago", 'Me', "Doesn't play"), 'Me · 3d ago');
  // Already trimmed (a second pass on the same row) or another shape: unchanged.
  assert.strictEqual(withoutIssueType('Becky · 4h ago', 'Becky', 'Wrong audio'), 'Becky · 4h ago');
  assert.strictEqual(withoutIssueType('Kwame · Subtitles · 1d ago', 'Becky', 'Subtitles'), 'Kwame · Subtitles · 1d ago');
  assert.strictEqual(withoutIssueType('Becky · Other · 1d ago', 'Becky', ''), 'Becky · Other · 1d ago');
  assert.strictEqual(withoutIssueType(undefined, 'Becky', 'Other'), '');
});

test('stuckLabel shows days for book requests only', () => {
  assert.strictEqual(stuckLabel('books', { daysStuck: 6 }), 'stuck 6d');
  assert.strictEqual(stuckLabel('books', { daysStuck: null }), 'stuck');
  assert.strictEqual(stuckLabel('wanted', { daysStuck: 6, daysSinceRelease: 9 }), 'stuck');
});

test('public/admin-requests.css braces are balanced', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'admin-requests.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  let depth = 0;
  for (const ch of css) {
    if (ch === '{') depth++;
    else if (ch === '}') depth--;
    assert.ok(depth >= 0, 'unexpected closing brace');
  }
  assert.strictEqual(depth, 0, 'unclosed block in admin-requests.css');
});

test('admin.html keeps the Requests & Issues ids admin.js binds to, once each', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'admin.html'), 'utf8');
  for (const id of ['requests-head', 'requests-head-sub', 'search-all-wanted-btn', 'search-all-wanted-status', 'view-wanted-btn',
    'admin-requests-body', 'admin-book-requests-wrap', 'admin-book-requests-body', 'admin-issues-body', 'wanted-body', 'wanted-list']) {
    const n = html.split(`id="${id}"`).length - 1;
    assert.strictEqual(n, 1, `id="${id}" appears ${n} times`);
  }
  assert.match(html, /<section class="page-head" id="requests-head" data-section="requests">/);
});
