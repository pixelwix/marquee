const test = require('node:test');
const assert = require('node:assert/strict');
const { trendPoints } = require('../public/adminTrend');

test('trendPoints draws a flat line for no data, one sample or equal samples', () => {
  assert.deepEqual(trendPoints([]), [[0, 22], [100, 22]]);
  assert.deepEqual(trendPoints([4]), [[0, 22], [100, 22]]);
  assert.deepEqual(trendPoints([3, 3, 3]).map(p => p[1]), [22, 22, 22]);
});

test('trendPoints spreads samples across the width and keeps higher values higher up', () => {
  const pts = trendPoints([0, 5, 10]);
  assert.deepEqual(pts.map(p => p[0]), [0, 50, 100]);
  assert.ok(pts[2][1] < pts[1][1] && pts[1][1] < pts[0][1]);
  assert.ok(pts.every(p => p[1] >= 6 && p[1] <= 26));
});

test('trendPoints ignores non-numbers', () => {
  assert.deepEqual(trendPoints([null, 'x', 2]), [[0, 22], [100, 22]]);
});
