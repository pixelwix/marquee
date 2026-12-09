// Admin people page behaviour (v1.94.0). Loaded after admin.js, so its globals (api, escapeHtml, timeAgo, stripData, ...) are available.
// Covers Sign-ins & Invites, Notice Board, Newsletter and Privacy & Visibility.
// The loaders in admin.js still fetch and render every list and own every action.
// This file only reads what they rendered (plus small data-* hooks on the rows:
// data-at on sign-ins, data-pending on shares, data-loaded-at on the privacy
// pane) to fill each page head's summary, colour rows by status and show
// Privacy's saved/unsaved state. It never changes a row's text, so handlers that
// read it (Revoke reads .now-title) see exactly what admin.js wrote.
// Pure helpers are exported for test/adminPeople.test.js, like adminTabs.js.
(function (root) {
  'use strict';

  const DAY = 24 * 60 * 60 * 1000;

  function plural(n, one, many) { return `${n} ${n === 1 ? one : (many || one + 's')}`; }

  // ---- Sign-ins & Invites ----

  // Recency bucket for someone's last sign-in: 'day' (last 24 hours), 'week'
  // (last 7 days), 'older', or '' when the time is missing or unreadable.
  function recencyOf(at, now = Date.now()) {
    const t = Number(at);
    if (!Number.isFinite(t) || t <= 0) return '';
    const age = now - t;
    if (age < DAY) return 'day';
    if (age < 7 * DAY) return 'week';
    return 'older';
  }

  // The sign-in list holds one row per person (their latest sign-in), so these
  // are people, not sign-in events. week includes day.
  function signinCounts(times, now = Date.now()) {
    const counts = { total: 0, day: 0, week: 0 };
    for (const at of times || []) {
      counts.total++;
      const r = recencyOf(at, now);
      if (r === 'day') counts.day++;
      if (r === 'day' || r === 'week') counts.week++;
    }
    return counts;
  }

  // One line for the page head, from whatever has loaded so far (either part
  // may still be null). Returns null when nothing is known yet.
  function peopleSummary({ signins = null, shares = null } = {}) {
    const parts = [];
    if (signins && signins.total) {
      parts.push(signins.week
        ? `${plural(signins.week, 'person', 'people')} signed in this week`
        : 'Nobody signed in this week');
    }
    if (shares && shares.total) {
      const pending = shares.pending || 0;
      const active = shares.total - pending;
      if (active) parts.push(`${active} with access`);
      if (pending) parts.push(`${plural(pending, 'invite')} pending`);
    }
    return parts.length ? parts.join(' · ') : null;
  }

  // ---- Notice Board ----

  // Same rules as lib/notice.js computeStatus: no start means "show now", no end
  // means "show until cleared".
  function noticeStatus({ hasNotice, startsAt = null, endsAt = null } = {}, now = Date.now()) {
    if (!hasNotice) return 'none';
    if (startsAt && now < startsAt) return 'scheduled';
    if (endsAt && now > endsAt) return 'expired';
    return 'active';
  }

  // A datetime-local value ("2026-12-09T18:30") read as the browser's local time,
  // the same way admin.js turns it into startsAt/endsAt when posting.
  function parseLocalDateTime(value) {
    if (!value) return null;
    const t = new Date(value).getTime();
    return Number.isFinite(t) ? t : null;
  }

  const NOTICE_CHIPS = { active: ['Live', 'ok'], scheduled: ['Scheduled', 'warn'], expired: ['Expired', ''] };

  function noticeHeadline(status, { startsAt = null, endsAt = null } = {}, fmt = t => new Date(t).toLocaleString()) {
    if (status === 'active') return endsAt ? `Live on the family dashboard until ${fmt(endsAt)}` : 'Live on the family dashboard until you clear it';
    if (status === 'scheduled') return `Scheduled to go live ${fmt(startsAt)}${endsAt ? `, until ${fmt(endsAt)}` : ''}`;
    if (status === 'expired') return endsAt ? `Expired ${fmt(endsAt)}, no longer showing` : 'Expired, no longer showing';
    return null;
  }

  // ---- Newsletter ----

  // "Monthly Recap — November 2026" -> "November 2026"; null before candidates load.
  function periodFromLabel(text) {
    const m = /—\s*(.+?)\s*$/.exec(String(text || ''));
    return m ? m[1] : null;
  }

  function newsletterSummary({ period = null, total = null, sent = 0, blocked = 0 } = {}) {
    const parts = [];
    if (period) parts.push(`${period} recap`);
    if (Number.isInteger(total)) {
      if (!total) parts.push('nobody qualifies yet');
      else {
        parts.push(plural(total, 'person qualifies', 'people qualify'));
        parts.push(sent ? `${sent} already sent` : 'none sent yet');
        if (blocked) parts.push(`${blocked} can't receive it`);
      }
    }
    return parts.length ? parts.join(' · ') : null;
  }

  // History rows carry their status in the dot admin.js draws: plain = sent,
  // paused = sending, danger = failed (lib/recapSendLog.js has no other states).
  function historyStateOf(dotClass) {
    const cls = ` ${String(dotClass || '')} `;
    if (cls.includes(' danger ')) return 'failed';
    if (cls.includes(' paused ')) return 'sending';
    return 'sent';
  }

  const HISTORY_CHIPS = { sent: ['Sent', 'ok'], sending: ['Sending', 'warn'], failed: ['Failed', 'bad'] };

  // ---- Privacy & Visibility ----

  // Mirrors the three preset buttons in admin.js (test/adminPeople.test.js
  // checks the two stay identical).
  const PRIVACY_PRESETS = {
    strict: { streamUserIdentity: 'hide_identity', streamMediaContent: 'category_only', streamTechnical: 'hide_all_technical', statsLeaderboard: 'disable_leaderboard' },
    family: { streamUserIdentity: 'generic_labels', streamMediaContent: 'show_name_only', streamTechnical: 'hide_device_info', statsLeaderboard: 'anonymous_leaderboard' },
    open: { streamUserIdentity: 'full', streamMediaContent: 'full_details', streamTechnical: 'full_technical', statsLeaderboard: 'full_leaderboard' }
  };
  const PRESET_LABELS = { strict: 'Strict', family: 'Family', open: 'Full Open' };

  // The preset the current values match exactly, or null for a custom mix.
  // Only the four preset fields count; the Stream Origins toggle is separate.
  function matchPreset(values) {
    if (!values) return null;
    for (const [name, preset] of Object.entries(PRIVACY_PRESETS)) {
      if (Object.entries(preset).every(([k, v]) => values[k] === v)) return name;
    }
    return null;
  }

  // Fields whose current value differs from the last saved one. No baseline
  // (settings never loaded) means nothing can be called unsaved.
  function dirtyKeys(baseline, current) {
    if (!baseline || !current) return [];
    const keys = new Set([...Object.keys(baseline), ...Object.keys(current)]);
    return [...keys].filter(k => String(baseline[k]) !== String(current[k]));
  }

  function privacySummary({ preset = null, dirty = null } = {}) {
    const base = preset ? `${PRESET_LABELS[preset]} preset` : 'Custom settings';
    if (dirty == null) return base;
    return `${base} · ${dirty ? plural(dirty, 'unsaved change') : 'all changes saved'}`;
  }

  const helpers = {
    recencyOf, signinCounts, peopleSummary,
    noticeStatus, parseLocalDateTime, noticeHeadline, NOTICE_CHIPS,
    periodFromLabel, newsletterSummary, historyStateOf, HISTORY_CHIPS,
    PRIVACY_PRESETS, matchPreset, dirtyKeys, privacySummary
  };
  if (typeof module !== 'undefined' && module.exports) { module.exports = helpers; return; }
  root.AdminPeople = helpers;
  if (typeof document === 'undefined') return;

  // ---------------- DOM wiring (browser only) ----------------
  const $ = id => document.getElementById(id);
  function setText(el, text) { if (el && text != null && el.textContent !== text) el.textContent = text; }
  // Runs fn now and again whenever admin.js re-renders the element.
  function watch(el, fn, options) {
    if (!el) return;
    new MutationObserver(fn).observe(el, options || { childList: true });
    fn();
  }

  // ---- Sign-ins & Invites ----
  const people = { signins: null, shares: null };
  function renderPeopleHead() { setText($('people-head-sub'), peopleSummary(people)); }

  watch($('admin-logins-body'), () => {
    const rows = [...$('admin-logins-body').querySelectorAll('.login-row')];
    const now = Date.now();
    rows.forEach(row => {
      const r = recencyOf(row.dataset.at, now);
      if (r) row.dataset.recency = r; else delete row.dataset.recency;
    });
    people.signins = rows.length ? signinCounts(rows.map(row => row.dataset.at), now) : null;
    renderPeopleHead();
  });

  watch($('invite-shares-body'), () => {
    const rows = [...$('invite-shares-body').querySelectorAll('.invite-share-row')];
    const pending = rows.filter(row => row.dataset.pending === 'true').length;
    people.shares = rows.length ? { total: rows.length, pending } : null;
    const chip = $('invite-shares-count');
    if (chip) {
      chip.hidden = !rows.length;
      setText(chip, rows.length ? plural(rows.length, 'person', 'people') : '');
    }
    renderPeopleHead();
  });

  $('people-invite-jump')?.addEventListener('click', () => {
    const smooth = !window.matchMedia || !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    $('panel-invite')?.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', block: 'start' });
    $('invite-email-input')?.focus({ preventScroll: true });
  });

  // ---- Notice Board ----
  function updateNoticeCount() {
    const input = $('notice-message-input'), out = $('notice-message-count');
    if (!input || !out) return;
    const max = Number(input.getAttribute('maxlength')) || 500;
    setText(out, `${input.value.length} / ${max}`);
    out.classList.toggle('near', input.value.length >= max * 0.9);
  }

  // loadNoticeSettings sets the status line, the fields and the Clear button in
  // one go, so by the time this runs they all describe the saved notice.
  function renderNoticeCurrent() {
    const statusEl = $('notice-status-text'), wrap = $('notice-current');
    if (!statusEl || !wrap) return;
    const statusText = statusEl.textContent.trim();
    if (!statusText) return;
    const hasNotice = !$('notice-clear-btn').classList.contains('hidden');
    const when = { startsAt: parseLocalDateTime($('notice-starts-input').value), endsAt: parseLocalDateTime($('notice-ends-input').value) };
    const status = noticeStatus({ hasNotice, ...when });
    wrap.dataset.status = status;
    setText($('notice-current-msg'), hasNotice ? $('notice-message-input').value : '');
    const chip = $('notice-current-chip'), def = NOTICE_CHIPS[status];
    if (chip) {
      chip.hidden = !def;
      if (def) { chip.textContent = def[0]; chip.className = 'ov-chip' + (def[1] ? ' ' + def[1] : ''); }
    }
    const fmt = typeof formatNoticeDateTime === 'function' ? formatNoticeDateTime : undefined;
    setText($('notice-head-sub'), noticeHeadline(status, when, fmt) || statusText.replace(/\.$/, ''));
    updateNoticeCount();
  }
  watch($('notice-status-text'), renderNoticeCurrent, { childList: true, characterData: true, subtree: true });
  $('notice-message-input')?.addEventListener('input', updateNoticeCount);
  // Preset buttons fill the message from admin.js's own click handler; this
  // pane-level listener runs after it, so the count sees the new text.
  $('settings-notice-tab')?.addEventListener('click', e => { if (e.target.closest('[data-preset]')) updateNoticeCount(); });

  // ---- Newsletter ----
  function renderNewsletterHead() {
    const body = $('newsletter-candidates-body');
    const period = periodFromLabel($('newsletter-period-label')?.textContent);
    if (!body || !period) return; // the label only gets its month once candidates load
    const rows = [...body.querySelectorAll('.newsletter-candidate-row')];
    setText($('newsletter-head-sub'), newsletterSummary({
      period,
      total: rows.length,
      sent: rows.filter(row => row.dataset.sent === 'true').length,
      blocked: rows.filter(row => row.dataset.baseDisabled === 'true').length
    }));
  }
  watch($('newsletter-candidates-body'), renderNewsletterHead);

  watch($('newsletter-history-body'), () => {
    $('newsletter-history-body').querySelectorAll('.audit-row').forEach(row => {
      if (row.querySelector('.pp-history-chip')) return;
      const state = historyStateOf(row.querySelector('.state-dot')?.className);
      row.dataset.state = state;
      const [label, cls] = HISTORY_CHIPS[state];
      const chip = document.createElement('span');
      chip.className = `ov-chip ${cls} pp-history-chip`;
      chip.textContent = label;
      row.appendChild(chip);
    });
  });

  // ---- Privacy & Visibility ----
  const PRIVACY_IDS = {
    streamUserIdentity: 'privacy-identity-input',
    streamMediaContent: 'privacy-media-input',
    streamTechnical: 'privacy-technical-input',
    statsLeaderboard: 'privacy-stats-input',
    originsEnabled: 'privacy-origins-input'
  };
  let privacyBaseline = null;

  function readPrivacy() {
    const values = {};
    for (const [key, id] of Object.entries(PRIVACY_IDS)) {
      const el = $(id);
      if (el) values[key] = el.type === 'checkbox' ? String(el.checked) : el.value;
    }
    return values;
  }

  function renderPrivacy() {
    const current = readPrivacy();
    const dirty = dirtyKeys(privacyBaseline, current);
    for (const [key, id] of Object.entries(PRIVACY_IDS)) {
      $(id)?.closest('.pp-setting')?.classList.toggle('is-dirty', dirty.includes(key));
    }
    const preset = matchPreset(current);
    for (const name of Object.keys(PRIVACY_PRESETS)) {
      $('privacy-preset-' + name)?.setAttribute('aria-pressed', String(preset === name));
    }
    const loaded = !!privacyBaseline;
    const note = $('privacy-dirty-note'), chip = $('privacy-save-state');
    if (loaded && note) {
      setText(note, dirty.length ? `${plural(dirty.length, 'unsaved change')}` : 'All changes saved');
      note.dataset.state = dirty.length ? 'warn' : 'ok';
    }
    if (loaded && chip) {
      chip.hidden = false;
      setText(chip, dirty.length ? 'Unsaved' : 'Saved');
      chip.className = 'ov-chip ' + (dirty.length ? 'warn' : 'ok');
    }
    setText($('privacy-head-sub'), privacySummary({ preset, dirty: loaded ? dirty.length : null }));
  }

  const privacyPane = $('settings-privacy-tab');
  if (privacyPane) {
    // admin.js stamps data-loaded-at once loadPrivacySettings has filled the
    // controls from the server: that is the saved state to compare against.
    watch(privacyPane, () => {
      if (privacyPane.dataset.loadedAt && privacyPane.dataset.loadedAt !== privacyPane.dataset.baselineAt) {
        privacyPane.dataset.baselineAt = privacyPane.dataset.loadedAt;
        privacyBaseline = readPrivacy();
      }
      renderPrivacy();
    }, { attributes: true, attributeFilter: ['data-loaded-at'] });
    // Selects fire change; the preset buttons set values from admin.js's own
    // click handlers, which run before this pane-level listener.
    privacyPane.addEventListener('change', renderPrivacy);
    privacyPane.addEventListener('click', e => { if (e.target.closest('[id^="privacy-preset-"]')) renderPrivacy(); });
  }
})(typeof window !== 'undefined' ? window : globalThis);
