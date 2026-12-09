// Admin library page behaviour (v1.94.0). Loaded after admin.js, so its globals (api, escapeHtml, timeAgo, stripData, ...) are available.
//
// Library & Downloads page: the page header summary, the Indexers status list,
// the count badges on the Stack tabs and the counts in the Scene Releases and
// Collection Gaps headers. admin.js still fetches and renders everything else;
// this file reads what it rendered (a MutationObserver on each list body, the
// same pattern as the Requests tab counts) and never makes a request of its own.
// The pure helpers at the top are exported for test/adminLibrary.test.js.
(function (root, factory) {
  const lib = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = lib;
  else {
    root.AdminLibrary = lib;
    if (typeof document !== 'undefined') lib.init();
  }
})(typeof window !== 'undefined' ? window : globalThis, function () {
  // ---- Pure helpers ----
  const LOGIN_RE = /login|cookie|credential|unauthori[sz]ed/i;
  const NOT_SYNCED_RE = /not synced/i;
  const APP_NAMES = { prowlarr: 'Prowlarr', sonarr: 'Sonarr', radarr: 'Radarr' };

  function countOf(n, one, many) { return `${n} ${n === 1 ? one : many}`; }
  function isCount(v) { return typeof v === 'number' && Number.isFinite(v) && v >= 0; }

  function appName(app) {
    const key = String(app || '').toLowerCase();
    return APP_NAMES[key] || (key ? key[0].toUpperCase() + key.slice(1) : 'App');
  }

  // Prowlarr's indexerstatus says when an indexer last failed, not why, so a failing
  // indexer's `reason` is usually an ISO timestamp. It is 'Disabled' for one turned off.
  function failureTime(reason) {
    if (typeof reason !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(reason)) return null;
    const t = Date.parse(reason);
    return Number.isFinite(t) ? t : null;
  }

  function testResults(test) {
    return test && Array.isArray(test.results) ? test.results.filter(r => r && typeof r === 'object') : [];
  }

  // Status chip for one indexer: Healthy, Disabled, Login expired or Failing.
  // A Test run on this page is the freshest word on Prowlarr's own copy, so a
  // failed Prowlarr result wins over the health flag until the next test.
  function indexerStatus(indexer, test) {
    const i = indexer || {};
    if (!i.healthy && i.reason === 'Disabled') return { state: 'off', label: 'Disabled' };
    const prowlarr = testResults(test).find(r => String(r.app).toLowerCase() === 'prowlarr');
    if (prowlarr && !prowlarr.ok) {
      return LOGIN_RE.test(String(prowlarr.message || '')) ? { state: 'bad', label: 'Login expired' } : { state: 'bad', label: 'Failing' };
    }
    if (i.healthy) return { state: 'ok', label: 'Healthy' };
    const reasonText = failureTime(i.reason) == null ? String(i.reason || '') : '';
    if (LOGIN_RE.test(reasonText)) return { state: 'bad', label: 'Login expired' };
    return { state: 'bad', label: 'Failing' };
  }

  // The "last result" column: the last Test run here, otherwise what Prowlarr
  // reports. Apps with the same outcome share one part ("Prowlarr, Sonarr: Login
  // or cookie expired ..."). `ago` formats a timestamp ("5m ago"). Returns text
  // parts, each with a state ('ok', 'bad' or '') for its colour.
  function indexerDetail(indexer, test, ago) {
    const i = indexer || {};
    const results = testResults(test);
    if (results.length) {
      const groups = [];
      results.forEach(r => {
        const msg = String(r.message || '').trim() || 'failed';
        const state = r.ok ? 'ok' : NOT_SYNCED_RE.test(msg) ? '' : 'bad';
        const text = r.ok ? 'OK' : state ? msg : 'not synced';
        let g = groups.find(x => x.state === state && x.text === text);
        if (!g) groups.push(g = { state, text, apps: [] });
        g.apps.push(appName(r.app));
      });
      return [{ text: `Tested ${ago(test.at)}`, state: '' },
        ...groups.map(g => ({ text: `${g.apps.join(', ')}${g.state === 'bad' ? ': ' : ' '}${g.text}`, state: g.state }))];
    }
    if (i.healthy) return [{ text: 'No recent failures', state: '' }];
    if (i.reason === 'Disabled') return [{ text: 'Turned off in Prowlarr', state: '' }];
    const at = failureTime(i.reason);
    if (at != null) return [{ text: `Last failure ${ago(at)}`, state: 'bad' }];
    const text = String(i.reason || '').trim();
    return [{ text: text && text !== 'Failing' ? text : 'Prowlarr reports failures', state: 'bad' }];
  }

  // testFor(id) returns the last test for that indexer, or undefined.
  function indexerCounts(indexers, testFor) {
    const list = Array.isArray(indexers) ? indexers : [];
    const out = { total: list.length, failing: 0, disabled: 0 };
    list.forEach(i => {
      const state = indexerStatus(i, testFor ? testFor(i && i.id) : null).state;
      if (state === 'bad') out.failing++;
      else if (state === 'off') out.disabled++;
    });
    return out;
  }

  // Rows in a list body, or the list's empty-state text when it has none:
  // a known zero, or null while loading or after a failed load.
  function listCount(rows, emptyText) {
    if (rows > 0) return rows;
    const text = String(emptyText || '').trim();
    if (!text || /loading|could not|not configured/i.test(text)) return null;
    return 0;
  }

  function parseCount(text) {
    const s = String(text == null ? '' : text).trim();
    return /^\d+$/.test(s) ? Number(s) : null;
  }

  // One-line page summary, e.g. "270 seeding · 0 import issues · 16 indexers, all healthy".
  // Unknown parts (null) are left out; stuck downloads only show when there are some.
  function librarySummary(s) {
    const d = s || {};
    const parts = [];
    if (isCount(d.seeding)) parts.push(`${d.seeding} seeding`);
    if (isCount(d.stuck) && d.stuck > 0) parts.push(countOf(d.stuck, 'stuck download', 'stuck downloads'));
    if (isCount(d.imports)) parts.push(countOf(d.imports, 'import issue', 'import issues'));
    const ix = d.indexers;
    if (ix && isCount(ix.total) && ix.total > 0) {
      const notes = [];
      if (ix.failing > 0) notes.push(`${ix.failing} failing`);
      if (ix.disabled > 0) notes.push(`${ix.disabled} disabled`);
      const tail = notes.length ? notes.join(', ') : (ix.total === 1 ? 'healthy' : 'all healthy');
      parts.push(`${countOf(ix.total, 'indexer', 'indexers')}, ${tail}`);
    }
    return parts.join(' · ');
  }

  function sceneCountLabel(n) {
    return isCount(n) && n > 0 ? { text: `${n} new`, title: countOf(n, 'new release', 'new releases') } : null;
  }

  function gapCountLabel(missing, collections) {
    if (!isCount(missing) || missing < 1) return null;
    const cols = isCount(collections) ? collections : 0;
    return { text: `${missing} missing`, title: `${countOf(missing, 'movie', 'movies')} missing across ${countOf(cols, 'collection', 'collections')}` };
  }

  // ---- Browser side ----
  const indexerTests = new Map();   // indexer id (string) -> { at, results }
  let indexerData = null;           // last list renderIndexers drew
  const CHIP = { ok: 'ok', bad: 'bad', warn: 'warn', off: '' };

  function ago(t) { return Date.now() - t < 60000 ? 'just now' : timeAgo(t); }

  function noteIndexerTest(id, result) {
    indexerTests.set(String(id), { at: Date.now(), results: testResults(result) });
  }

  // Called by loadIndexers in admin.js. Keeps .indexer-test-btn[data-id] and
  // #indexer-test-result, which admin.js's Test handler relies on.
  function renderIndexers(body, results) {
    indexerData = results;
    const active = document.activeElement;
    const refocus = active && body.contains(active) && active.classList.contains('indexer-test-btn') ? active.dataset.id : null;
    const rows = results.map(i => {
      const id = Number(i.id);
      const test = indexerTests.get(String(i.id));
      const st = indexerStatus(i, test);
      const name = String(i.name || 'Unnamed indexer');
      const proto = i.protocol === 'usenet' ? 'Usenet' : i.protocol === 'torrent' ? 'Torrent' : '';
      const detail = indexerDetail(i, test, ago)
        .map(p => `<span class="lib-part${p.state ? ' ' + p.state : ''}">${escapeHtml(p.text)}</span>`)
        .join('<span class="lib-sep" aria-hidden="true"> · </span>');
      return `<li class="lib-idx-row" data-indexer-id="${id}" data-state="${st.state}">
          <div class="lib-idx-name">${proto ? `<span class="ov-tag">${proto}</span>` : ''}<span class="lib-idx-title">${escapeHtml(name)}</span></div>
          <div class="lib-idx-status"><span class="ov-chip ${CHIP[st.state]}">${escapeHtml(st.label)}</span></div>
          <div class="lib-idx-last">${detail}</div>
          <button type="button" class="indexer-test-btn pill-btn" data-id="${id}" aria-label="Test ${escapeHtml(name)}">Test</button>
        </li>`;
    }).join('');
    body.innerHTML = `<div class="lib-idx-head" aria-hidden="true"><span>Indexer</span><span>Status</span><span>Last result</span><span></span></div>
      <ul class="lib-idx-list">${rows}</ul><div id="indexer-test-result"></div>`;
    if (refocus) body.querySelector(`.indexer-test-btn[data-id="${Number(refocus)}"]`)?.focus({ preventScroll: true });
  }

  function init() {
    const byId = id => document.getElementById(id);
    const rowCount = el => (el ? el.querySelectorAll(':scope > [data-recon-key]').length : 0);
    const emptyText = el => { const p = el && el.querySelector(':scope > .empty-state'); return p ? p.textContent : ''; };

    function setLabel(el, label) {
      if (!el) return;
      const text = label ? label.text : '';
      if (el.textContent !== text) el.textContent = text;
      if (label) el.title = label.title; else el.removeAttribute('title');
      el.hidden = !label;
    }

    function update() {
      const seedingBody = byId('seeding-body');
      const seedingValue = seedingBody && seedingBody.querySelector('.stat-tile .stat-value');
      const dl = byId('download-issues-body');
      const im = byId('import-issues-body');
      const ix = byId('indexers-body');
      const stuck = listCount(rowCount(dl), emptyText(dl));
      const imports = listCount(rowCount(im), emptyText(im));
      const indexers = ix && indexerData && ix.querySelector('.lib-idx-row')
        ? indexerCounts(indexerData, id => indexerTests.get(String(id))) : null;
      const summary = librarySummary({ seeding: seedingValue ? parseCount(seedingValue.textContent) : null, stuck, imports, indexers });
      const sub = byId('library-head-sub');
      if (sub) {
        const loading = [seedingBody, dl, im, ix].some(el => el && /loading/i.test(emptyText(el)));
        const text = summary || (loading ? 'Checking downloads and indexers…' : 'Download and indexer status is unavailable right now.');
        if (sub.textContent !== text) sub.textContent = text;
      }
      if (typeof adminPanelTabs !== 'undefined') {
        adminPanelTabs.setCount('library', 'downloads', stuck || 0);
        adminPanelTabs.setCount('library', 'imports', imports || 0);
        adminPanelTabs.setCount('library', 'indexers', indexers ? indexers.failing : 0);
      }
      const scene = byId('scene-releases-body');
      setLabel(byId('scene-releases-count'), sceneCountLabel(scene ? scene.querySelectorAll('.release-card').length : 0));
      const gaps = byId('collection-gaps-body');
      setLabel(byId('collection-gaps-count'), gapCountLabel(
        gaps ? gaps.querySelectorAll('.gap-movie-card').length : 0,
        gaps ? gaps.querySelectorAll('.gap-collection-toggle').length : 0));
    }

    const observer = new MutationObserver(update);
    ['seeding-body', 'download-issues-body', 'import-issues-body', 'indexers-body', 'scene-releases-body', 'collection-gaps-body']
      .forEach(id => { const el = byId(id); if (el) observer.observe(el, { childList: true }); });
    update();
    // If the first indexer load beat this script, it drew the old pill list: redraw now.
    if (document.querySelector('#indexers-body .monitor-pills') && typeof loadIndexers === 'function') loadIndexers();
  }

  return {
    indexerStatus, indexerDetail, indexerCounts, listCount, parseCount, librarySummary,
    sceneCountLabel, gapCountLabel, failureTime, appName,
    renderIndexers, noteIndexerTest, init
  };
});
