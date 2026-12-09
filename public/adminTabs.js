// Pure helpers for the in-panel tabs on the admin page (Requests & Issues,
// Library & Downloads). No DOM access here: admin.js does the wiring. Loaded
// in the browser as window.AdminTabs and required by test/adminTabs.test.js.
(function (root) {
  // The tab to open on load: the remembered one if that tab still exists,
  // otherwise the first. A stale or tampered localStorage value never leaves
  // a panel with no visible pane.
  function pickTab(stored, keys) {
    if (!Array.isArray(keys) || !keys.length) return null;
    return keys.includes(stored) ? stored : keys[0];
  }

  // Keyboard movement inside a role=tablist: Left/Right wrap around, Home and
  // End jump to the ends. Returns null for keys the tab list doesn't handle,
  // so the caller leaves those to the browser.
  function nextTabIndex(current, key, count) {
    if (!(count > 0) || !Number.isInteger(current) || current < 0 || current >= count) return null;
    switch (key) {
      case 'ArrowRight': return (current + 1) % count;
      case 'ArrowLeft': return (current - 1 + count) % count;
      case 'Home': return 0;
      case 'End': return count - 1;
      default: return null;
    }
  }

  // Badge text for a tab: empty (badge hidden) for zero or an unknown count.
  function countLabel(n) {
    const v = Number(n);
    if (!Number.isFinite(v) || v < 1) return '';
    return String(Math.floor(v));
  }

  const api = { pickTab, nextTabIndex, countLabel };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.AdminTabs = api;
})(typeof window !== 'undefined' ? window : globalThis);
