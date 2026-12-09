// Admin requests page behaviour (v1.94.0). Loaded after admin.js, so its globals (api, escapeHtml, timeAgo, stripData, ...) are available.
//
// Requests & Issues page: the page header's one-line summary, and the Overview row
// look for the Pending, Open issues and Wanted rows (type chip, amber "stuck" chip,
// severity stripe). admin.js still builds, polls and acts on every row; this file
// only adds to rows after admin.js's reconcileList has drawn them, so every id,
// class, data-* attribute and click handler admin.js relies on stays as it was.
// Pure helpers come first and are exported for test/adminRequests.test.js; the DOM
// wiring below them only runs in the browser.
(function (root) {
  function plural(n, one, many) { return `${n} ${n === 1 ? one : many}`; }

  // "3 requests, 1 issue waiting · 18 wanted, 4 overdue". The wanted part is left
  // out when nothing is wanted or the list has not loaded.
  function requestsSummary({ requests = 0, issues = 0, wanted = 0, overdue = 0 } = {}) {
    const waiting = [];
    if (requests > 0) waiting.push(plural(requests, 'request', 'requests'));
    if (issues > 0) waiting.push(plural(issues, 'issue', 'issues'));
    let text = waiting.length ? `${waiting.join(', ')} waiting` : 'Nothing waiting on you';
    if (wanted > 0) text += ` · ${wanted} wanted${overdue > 0 ? `, ${overdue} overdue` : ''}`;
    return text;
  }

  // Stripe colour for an open issue (labels from lib/overseerrClient.js
  // ISSUE_TYPE_LABELS): a title that will not play at all is an error, the rest
  // (wrong audio, subtitles, other) are warnings.
  function issueSeverity(issueType) {
    return issueType === "Doesn't play" ? 'error' : 'warning';
  }

  // The type chip for a row: its label and tone ('' teal, 'warn' amber, 'bad' red).
  // list is which body the row sits in: pending, books, issues or wanted.
  function rowType(list, item) {
    const it = item || {};
    if (list === 'books') return { label: 'Audiobook', tone: '' };
    if (list === 'issues') return { label: it.issueType || 'Other', tone: issueSeverity(it.issueType) === 'error' ? 'bad' : 'warn' };
    // Wanted keys anything that is not a movie as an episode (see wantedKey in admin.js);
    // Overseerr requests are 'movie' or 'tv'.
    if (list === 'wanted') return { label: it.mediaType === 'movie' ? 'Movie' : 'TV', tone: '' };
    return { label: it.mediaType === 'tv' ? 'TV' : 'Movie', tone: '' };
  }

  // A stuck book request's sub line ends with " · Stuck 6d, waiting for approval"
  // (loadPendingBookRequests in admin.js); the stuck chip carries that instead.
  // Only that exact ending is removed, so a reworded line is left whole.
  function withoutStuckNote(text, daysStuck) {
    const s = String(text == null ? '' : text);
    const note = ` · Stuck ${daysStuck}d, waiting for approval`;
    return s.endsWith(note) ? s.slice(0, -note.length) : s;
  }

  // An issue's sub line reads "Becky · Wrong audio · 4h ago" (updateAdminIssueRow in
  // admin.js); the type chip already says "Wrong audio", so the line keeps only who
  // and when. Only that exact shape is changed.
  function withoutIssueType(text, reportedBy, issueType) {
    const s = String(text == null ? '' : text);
    if (!issueType) return s;
    const lead = `${reportedBy} · ${issueType} · `;
    return s.startsWith(lead) ? `${reportedBy} · ${s.slice(lead.length)}` : s;
  }

  // Chip text for a stuck row: book requests say how long, wanted rows already
  // say "Nd overdue" next to it.
  function stuckLabel(list, item) {
    const d = item && Number(item.daysStuck);
    return list === 'books' && d > 0 ? `stuck ${d}d` : 'stuck';
  }

  const api = { requestsSummary, issueSeverity, rowType, withoutStuckNote, withoutIssueType, stuckLabel };
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; return; }
  root.AdminRequests = api;

  // ---- Browser wiring ----
  const LISTS = {
    'admin-requests-body': 'pending',
    'admin-book-requests-body': 'books',
    'admin-issues-body': 'issues',
    'wanted-list': 'wanted'
  };
  const byId = id => document.getElementById(id);
  const setText = (el, text) => { if (el.textContent !== text) el.textContent = text; };
  const setData = (el, key, value) => {
    if (value == null) { if (key in el.dataset) delete el.dataset[key]; }
    else if (el.dataset[key] !== value) el.dataset[key] = value;
  };

  function decorate(row, item, list) {
    // An issue row mid Auto Fix shows live grab progress in place of its contents
    // (trackAutoFix in admin.js); leave it alone until that finishes.
    if (row.dataset.autofixing === 'true') return;

    const type = rowType(list, item);
    let chip = row.querySelector(':scope > .rq-type');
    if (!chip) {
      chip = document.createElement('span');
      chip.className = 'ov-tag rq-type';
      const poster = row.querySelector(':scope > .result-poster');
      if (poster) poster.after(chip); else row.prepend(chip);
    }
    setText(chip, type.label);
    chip.classList.toggle('warn', type.tone === 'warn');
    chip.classList.toggle('bad', type.tone === 'bad');

    // Issues get the same severity stripe as Overview alerts (.pending-row[data-severity]).
    if (list === 'issues') {
      setData(row, 'severity', issueSeverity(item.issueType));
      const text = row.querySelector('.requester-text');
      if (text) setText(text, withoutIssueType(text.textContent, item.reportedBy, item.issueType));
    }

    const stuck = (list === 'books' || list === 'wanted') && !!item.stuck;
    setData(row, 'rqStuck', stuck ? 'true' : null);
    const sub = row.querySelector('.pending-requester');
    if (!sub) return;
    let stuckChip = sub.querySelector('.rq-stuck');
    if (!stuck) { if (stuckChip) stuckChip.remove(); return; }
    if (!stuckChip) {
      stuckChip = document.createElement('span');
      stuckChip.className = 'ov-chip warn rq-stuck';
    }
    if (stuckChip.parentNode !== sub || sub.lastElementChild !== stuckChip) sub.appendChild(stuckChip);
    setText(stuckChip, stuckLabel(list, item));
    if (list === 'books') {
      const text = sub.querySelector('.requester-text');
      if (text) setText(text, withoutStuckNote(text.textContent, item.daysStuck));
      const days = Number(item.daysStuck);
      stuckChip.title = days > 0 ? `Waiting for approval for ${plural(days, 'day', 'days')}` : 'Waiting for approval';
    } else {
      const days = Number(item.daysSinceRelease);
      stuckChip.title = days > 0 ? `Released ${plural(days, 'day', 'days')} ago, still no file` : 'Released, still no file';
    }
  }

  // Runs after admin.js's reconcileList on every poll of the four lists above, with
  // the same items it drew, so the chips always match the data. Anything that goes
  // wrong here is swallowed: the list admin.js drew stays as it is.
  if (typeof reconcileList === 'function') {
    const baseReconcile = reconcileList;
    reconcileList = function (container, items, keyOf, createRow, updateRow) {
      const out = baseReconcile.apply(this, arguments);
      const list = container && LISTS[container.id];
      if (list && Array.isArray(items)) {
        items.forEach(item => {
          try {
            const key = String(keyOf(item));
            const row = [...container.children].find(r => r.dataset && r.dataset.reconKey === key);
            if (row) decorate(row, item, list);
          } catch (e) { /* leave the row as admin.js drew it */ }
        });
      }
      return out;
    };
  }

  // Page header summary. Counts come from the rows on screen, the same way the tab
  // badges count them (requestTabCounts in admin.js), so an approve, decline or
  // resolve shows straight away rather than on the next poll.
  function updateHead() {
    const el = byId('requests-head-sub');
    if (!el) return;
    const rows = id => { const b = byId(id); return b ? b.querySelectorAll(':scope > [data-recon-key]').length : 0; };
    const shown = id => { const e = byId(id); return !!e && !e.classList.contains('hidden'); };
    const data = typeof stripData !== 'undefined' ? stripData : {};
    const wantedShown = shown('view-wanted-btn');
    if (!(data.pending || data.issues || data.books || wantedShown)) return; // nothing loaded yet
    const wanted = wantedShown && typeof wantedResults !== 'undefined' && Array.isArray(wantedResults) ? wantedResults : [];
    setText(el, requestsSummary({
      requests: rows('admin-requests-body') + (shown('admin-book-requests-wrap') ? rows('admin-book-requests-body') : 0),
      issues: rows('admin-issues-body'),
      wanted: wanted.length,
      overdue: wanted.filter(r => r && r.stuck).length
    }));
  }

  if (typeof renderStrip === 'function') {
    const baseRenderStrip = renderStrip;
    renderStrip = function () {
      const out = baseRenderStrip.apply(this, arguments);
      try { updateHead(); } catch (e) { /* header only */ }
      return out;
    };
  }
  const observer = new MutationObserver(() => { try { updateHead(); } catch (e) { /* header only */ } });
  ['admin-requests-body', 'admin-book-requests-body', 'admin-issues-body', 'wanted-body']
    .forEach(id => { const el = byId(id); if (el) observer.observe(el, { childList: true }); });
  ['admin-book-requests-wrap', 'view-wanted-btn']
    .forEach(id => { const el = byId(id); if (el) observer.observe(el, { attributes: true, attributeFilter: ['class'] }); });
  updateHead();
})(typeof window !== 'undefined' ? window : globalThis);
