const test = require('node:test');
const assert = require('node:assert/strict');
const { pickTab, nextTabIndex, countLabel } = require('../public/adminTabs');

test('pickTab keeps a remembered tab that still exists', () => {
  assert.equal(pickTab('issues', ['pending', 'issues', 'wanted']), 'issues');
});

test('pickTab falls back to the first tab for a missing or stale value', () => {
  const keys = ['search', 'downloads', 'imports', 'indexers'];
  assert.equal(pickTab(null, keys), 'search');
  assert.equal(pickTab('', keys), 'search');
  assert.equal(pickTab('gone', keys), 'search');
  assert.equal(pickTab('pending', keys), 'search');
});

test('pickTab returns null when there are no tabs', () => {
  assert.equal(pickTab('x', []), null);
  assert.equal(pickTab('x', undefined), null);
});

test('nextTabIndex moves with arrows and wraps around', () => {
  assert.equal(nextTabIndex(0, 'ArrowRight', 3), 1);
  assert.equal(nextTabIndex(2, 'ArrowRight', 3), 0);
  assert.equal(nextTabIndex(0, 'ArrowLeft', 3), 2);
  assert.equal(nextTabIndex(1, 'ArrowLeft', 3), 0);
});

test('nextTabIndex jumps with Home and End', () => {
  assert.equal(nextTabIndex(2, 'Home', 4), 0);
  assert.equal(nextTabIndex(0, 'End', 4), 3);
});

test('nextTabIndex ignores other keys and bad positions', () => {
  assert.equal(nextTabIndex(0, 'Enter', 3), null);
  assert.equal(nextTabIndex(0, 'Tab', 3), null);
  assert.equal(nextTabIndex(-1, 'ArrowRight', 3), null);
  assert.equal(nextTabIndex(3, 'ArrowRight', 3), null);
  assert.equal(nextTabIndex(0, 'ArrowRight', 0), null);
});

test('countLabel hides zero and unknown counts', () => {
  assert.equal(countLabel(0), '');
  assert.equal(countLabel(-2), '');
  assert.equal(countLabel(undefined), '');
  assert.equal(countLabel(NaN), '');
  assert.equal(countLabel('abc'), '');
});

test('countLabel shows whole positive counts', () => {
  assert.equal(countLabel(1), '1');
  assert.equal(countLabel(12), '12');
  assert.equal(countLabel(312), '312');
  assert.equal(countLabel('4'), '4');
});
