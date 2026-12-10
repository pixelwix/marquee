// Pure helper for the Overview trend lines: turns a list of numbers into [x, y] points in a 100 x 30 box
// (y grows downward). Fewer than two values, or all equal values, give a flat line near the bottom.
(function (root) {
  function trendPoints(values) {
    const v = (values || []).filter(n => typeof n === 'number' && isFinite(n));
    if (v.length < 2) return [[0, 22], [100, 22]];
    const min = Math.min(...v), max = Math.max(...v);
    const span = max - min;
    return v.map((n, i) => [
      Math.round((i / (v.length - 1)) * 1000) / 10,
      span === 0 ? 22 : Math.round((26 - ((n - min) / span) * 20) * 10) / 10,
    ]);
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = { trendPoints };
  root.trendPoints = trendPoints;
})(typeof window !== 'undefined' ? window : globalThis);
