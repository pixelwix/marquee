// Admin system pages (v1.94.0): Services & Health, System Status, Scheduled Scripts, Audit Log.
// Loaded after admin.js, so its globals (api, escapeHtml, timeAgo, stripData, ...) are available.
//
// The pure helpers at the top have no DOM access and are also required by
// test/adminSystem.test.js. The browser part below them swaps in richer
// renderers for admin.js's own functions (renderServiceGrid, loadOwnerStatus,
// renderScripts, loadAuditLog). admin.js calls those by name, so every existing
// caller, button, poller and lazy page loader keeps working unchanged.
(function (root) {
  'use strict';

  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const SEP = ' · ';

  // ---- Services & Health ----
  // LED / edge state for a service health status: online, error, or anything else (unconfigured).
  function serviceState(status) {
    return status === 'online' ? 'ok' : status === 'error' ? 'bad' : 'off';
  }

  // A health detail that is a version string ("1.43.5.10389-abc", "v4.0.11") becomes a chip:
  // short form on the chip, full string in its tooltip. Anything else ("3 volumes",
  // "Operational", a UPS model) is not a version and stays as status text.
  function serviceVersion(detail) {
    const m = /^v?(\d+(?:\.\d+)+)(\S*)$/i.exec(String(detail == null ? '' : detail).trim());
    if (!m) return null;
    return { short: 'v' + m[1].split('.').slice(0, 3).join('.'), full: 'v' + m[1] + m[2] };
  }

  function formatLatency(ms) {
    if (ms == null || ms === '') return '';
    const n = Number(ms);
    if (!Number.isFinite(n) || n < 0) return '';
    return n >= 1000 ? `${(n / 1000).toFixed(1)} s` : `${Math.round(n)} ms`;
  }

  // Page header line, e.g. "14 online · 1 update available · 2 not configured".
  function servicesSummary(services, updates) {
    if (!Array.isArray(services) || !services.length) return 'No services';
    const status = s => (s && s.health && s.health.status) || 'unconfigured';
    const online = services.filter(s => status(s) === 'online').length;
    const down = services.filter(s => status(s) === 'error').length;
    const off = services.length - online - down;
    const upd = services.filter(s => s && updates && updates[s.key] && updates[s.key].updateAvailable).length;
    const parts = [`${online} online`];
    if (down) parts.push(`${down} down`);
    if (upd) parts.push(`${plural(upd, 'update', 'updates')} available`);
    if (off) parts.push(`${off} not configured`);
    return parts.join(SEP);
  }

  // ---- System Status ----
  // NUT status flags ("OL CHRG", "OB DISCHRG", "OB LB"): a fault flag is bad, on battery is a warning.
  function upsState(status) {
    const flags = String(status || '').trim().split(/\s+/);
    if (flags.some(f => ['LB', 'RB', 'OVER', 'FSD', 'OFF'].includes(f))) return 'bad';
    if (flags.includes('OB')) return 'warn';
    return flags.includes('OL') ? 'ok' : 'off';
  }
  function upsPhrase(status) {
    const flags = String(status || '').trim().split(/\s+/);
    if (flags.includes('FSD')) return 'shutting down';
    if (flags.includes('LB')) return 'low battery';
    if (flags.includes('OVER')) return 'overloaded';
    if (flags.includes('RB')) return 'needs a new battery';
    if (flags.includes('OFF')) return 'off';
    if (flags.includes('OB')) return 'on battery';
    if (flags.includes('OL')) return 'online';
    return 'status unknown';
  }

  function formatRuntime(seconds) {
    const s = Math.round(Number(seconds));
    if (!Number.isFinite(s) || s <= 0) return '';
    if (s < 60) return `${s}s`;
    const m = Math.round(s / 60);
    if (m < 60) return `${m}m`;
    return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
  }

  // Uptime Kuma monitor status: up, down, pending, maintenance, unknown.
  function monitorState(status) {
    return status === 'up' ? 'ok' : status === 'down' ? 'bad' : status === 'pending' ? 'warn' : 'off';
  }
  // Problems first (down, then pending); otherwise the order Uptime Kuma gave.
  function sortMonitors(monitors) {
    const rank = m => ({ bad: 0, warn: 1 })[monitorState(m && m.status)] ?? 2;
    return (Array.isArray(monitors) ? monitors : [])
      .map((m, i) => ({ m, i, r: rank(m) }))
      .sort((a, b) => a.r - b.r || a.i - b.i)
      .map(x => x.m);
  }
  function monitorsSummary(monitors) {
    const list = Array.isArray(monitors) ? monitors : [];
    const up = list.filter(m => m && m.status === 'up').length;
    let text = '';
    if (list.length === 1) text = up ? '1 monitor up' : '1 monitor, not up';
    else if (list.length) text = up === list.length ? `all ${list.length} monitors up` : `${up} of ${list.length} monitors up`;
    return { total: list.length, up, text };
  }
  // Page header line, e.g. "UPS online · 100% charged · all 12 monitors up".
  function statusSummary(data) {
    const { ups, monitors } = data || {};
    const parts = [];
    if (ups) {
      parts.push(`UPS ${upsPhrase(ups.status)}`);
      if (ups.batteryChargePercent != null) parts.push(`${ups.batteryChargePercent}% charged`);
    }
    const mon = monitorsSummary(monitors);
    if (mon.text) parts.push(mon.text);
    return parts.length ? parts.join(SEP) : 'Nothing configured';
  }

  // ---- Scheduled Scripts ----
  // Same order as admin.js scriptBadge(): Running, Late / Check log, No runs yet, OK.
  function scriptState(job) {
    if (!job) return 'off';
    if (job.running) return 'run';
    if (job.status === 'late' || job.logHasErrors) return 'bad';
    if (job.status === 'never' || job.status === 'unknown') return 'off';
    return 'ok';
  }
  const defaultNeedsLook = j => !!(j && (j.logHasErrors || j.status === 'late')); // mirrors admin.js scriptNeedsLook
  // Page header line, e.g. "19 scripts · 17 running fine · 2 need a look".
  function scriptsSummary(jobs, needsLook) {
    if (!Array.isArray(jobs)) return '';
    if (!jobs.length) return 'No scheduled scripts found';
    const look = jobs.filter(needsLook || defaultNeedsLook).length;
    const parts = [plural(jobs.length, 'script', 'scripts')];
    if (!look) parts.push('all running fine');
    else parts.push(`${jobs.length - look} running fine`, `${look} need${look === 1 ? 's' : ''} a look`);
    return parts.join(SEP);
  }

  // ---- Audit Log ----
  // Rows come from lib/auditLog.recent(): { kind: 'security' | 'admin', action, success, statusCode,
  // actorName, ipPrefix, detail, at }. Admin actions are "METHOD /path"; security ones are words
  // like login_success, access_denied, recap_unsubscribe.
  const HTTP_ACTION = /^(GET|POST|PUT|PATCH|DELETE)\s+(\S+)/;
  function auditKind(row) {
    const r = row || {};
    const action = String(r.action || '');
    if (!r.success) {
      if (r.kind !== 'security') return { type: 'denied', label: 'Failed', tone: 'bad' };
      return { type: 'denied', label: action === 'login_verification_error' ? 'Error' : 'Denied', tone: 'bad' };
    }
    if (r.kind === 'security') {
      if (action === 'login_success') return { type: 'signin', label: 'Sign-in', tone: 'ok' };
      if (action === 'logout') return { type: 'signin', label: 'Sign-out', tone: '' };
      if (action === 'recap_unsubscribe') return { type: 'optout', label: 'Opt-out', tone: 'warn' };
      if (action === 'recap_resubscribe') return { type: 'optout', label: 'Opt-in', tone: 'ok' };
      return { type: 'other', label: 'Security', tone: '' };
    }
    if (r.kind === 'admin') {
      const m = HTTP_ACTION.exec(action);
      if (!m) return { type: 'owner', label: 'Owner', tone: '' };
      if (m[1] === 'DELETE') return { type: 'owner', label: 'Delete', tone: 'warn' };
      if (/\/(run|test)(\/|$)|search-all/.test(m[2])) return { type: 'owner', label: 'Run', tone: '' };
      return { type: 'owner', label: 'Change', tone: '' };
    }
    return { type: 'other', label: 'Event', tone: '' };
  }

  // One line of detail: the action (words for security events, plus the denied request when
  // recorded), then the status code and the masked network.
  function auditDetail(row) {
    const r = row || {};
    const d = r.detail && typeof r.detail === 'object' ? r.detail : null;
    let text = String(r.action || '');
    if (r.kind === 'security') {
      text = text.replace(/_/g, ' ');
      if (d && d.method && d.path) text += `${SEP}${d.method} ${d.path}`;
    }
    return [text, r.statusCode, r.ipPrefix].filter(v => v != null && v !== '').join(SEP);
  }

  const AUDIT_TYPES = [['signin', 'Sign-ins'], ['owner', 'Owner actions'], ['denied', 'Denied & failed'], ['optout', 'Opt-outs'], ['other', 'Other']];
  // Filter chips for the types present: All first, then each type with at least one row.
  function auditFilterChips(rows) {
    const list = Array.isArray(rows) ? rows : [];
    const counts = {};
    list.forEach(r => { const t = auditKind(r).type; counts[t] = (counts[t] || 0) + 1; });
    return [{ key: 'all', label: 'All', count: list.length, warn: false },
      ...AUDIT_TYPES.filter(([k]) => counts[k]).map(([key, label]) => ({ key, label, count: counts[key], warn: key === 'denied' }))];
  }
  function filterAudit(rows, key) {
    const list = Array.isArray(rows) ? rows : [];
    return !key || key === 'all' ? list : list.filter(r => auditKind(r).type === key);
  }
  // Page header line, e.g. "100 recent events · 3 denied or failed".
  function auditSummary(rows) {
    if (!Array.isArray(rows)) return '';
    if (!rows.length) return 'No events recorded yet';
    const bad = rows.filter(r => !(r && r.success)).length;
    return [plural(rows.length, 'recent event', 'recent events'), bad ? `${bad} denied or failed` : 'nothing denied or failed'].join(SEP);
  }

  const helpers = {
    serviceState, serviceVersion, formatLatency, servicesSummary,
    upsState, upsPhrase, formatRuntime, monitorState, sortMonitors, monitorsSummary, statusSummary,
    scriptState, scriptsSummary,
    auditKind, auditDetail, auditFilterChips, filterAudit, auditSummary
  };
  if (typeof module !== 'undefined' && module.exports) { module.exports = helpers; return; }
  root.AdminSystem = helpers;
  if (typeof document === 'undefined') return;

  // ---------------- Browser wiring ----------------
  const $ = id => document.getElementById(id);
  const esc = v => escapeHtml(String(v == null ? '' : v));
  function setHead(page, text) {
    const el = $(page + '-head-sub');
    if (el && text) el.textContent = text;
  }

  // Services & Health: LED + coloured left edge per card, latency / version / update chips.
  // Keeps .service-card, .service-badge and the Edit button's data-service / data-label hooks.
  if (typeof renderServiceGrid === 'function') {
    renderServiceGrid = function () {
      const grid = $('service-grid');
      if (!grid || !Array.isArray(lastServices)) return;
      grid.innerHTML = lastServices.map(s => {
        const h = s.health || { status: 'unconfigured' };
        const status = h.status === 'online' || h.status === 'error' ? h.status : 'unconfigured';
        const badge = status === 'online' ? 'Online' : status === 'error' ? 'Error' : 'Unconfigured';
        const version = status === 'online' ? serviceVersion(h.detail) : null;
        const text = status === 'online' ? (version ? '' : String(h.detail == null ? '' : h.detail))
          : status === 'error' ? (h.message || 'Unreachable') : 'Not configured';
        const update = serviceUpdates[s.key];
        const chips = [];
        const latency = status === 'online' ? formatLatency(h.latencyMs) : '';
        if (latency) chips.push(`<span class="ov-chip" title="Response time">${esc(latency)}</span>`);
        if (version) chips.push(`<span class="ov-chip" title="${esc(version.full)}">${esc(version.short)}</span>`);
        if (update && update.updateAvailable) chips.push(`<span class="ov-chip warn service-update-badge" title="${esc(updateBadgeTitle(update))}">Update available</span>`);
        return `
      <div class="service-card" data-status="${status}">
        <div class="service-card-head">
          <span class="ov-led ${serviceState(status)}" aria-hidden="true"></span>
          <span class="service-card-name">${esc(s.label)}</span>
          <span class="service-badge ${status}">${badge}</span>
        </div>
        <div class="service-card-meta">${chips.join('')}</div>
        <div class="service-card-foot">
          <span class="service-card-status-text" title="${esc(text)}">${esc(text)}</span>
          <button class="pill-btn" data-service="${esc(s.key)}" data-label="${esc(s.label)}">Edit &#9998;</button>
        </div>
      </div>`;
      }).join('');
      setHead('services', servicesSummary(lastServices, serviceUpdates));
    };
    // The health check may have finished before this file loaded (landing on #services).
    if (Array.isArray(lastServices)) renderServiceGrid();
  }

  // System Status: UPS as an Overview-style row with LED, charge chip and edge; monitors as LED pills.
  function upsHtml(ups) {
    if (!ups) return '';
    const state = upsState(ups.status);
    const charge = ups.batteryChargePercent;
    const chips = [];
    if (ups.loadPercent != null) chips.push(`<span class="ov-chip" title="Load">Load ${esc(ups.loadPercent)}%</span>`);
    const runtime = formatRuntime(ups.batteryRuntimeSeconds);
    if (runtime) chips.push(`<span class="ov-chip" title="Battery runtime">Runtime ${esc(runtime)}</span>`);
    const width = Math.max(0, Math.min(100, Number(charge) || 0));
    return `<div class="sys-block">
        <div class="sys-k">UPS</div>
        <div class="ups-status sys-ups" data-state="${state}">
          <div class="ov-row">
            <span class="ov-led ${state}" aria-hidden="true"></span>
            <div class="ov-main"><div class="ov-title">${esc(ups.model || 'UPS')}</div><div class="ov-sub">${esc(formatUpsStatus(String(ups.status || '')))}</div></div>
            ${charge != null ? `<span class="ov-chip ${state}" title="Battery charge">${esc(charge)}%</span>` : ''}
          </div>
          ${chips.length ? `<div class="sys-chips">${chips.join('')}</div>` : ''}
          ${charge != null ? `<div class="bar"><div class="bar-fill" style="width:${width}%"></div></div>` : ''}
        </div>
      </div>`;
  }
  function monitorsHtml(monitors) {
    if (!monitors.length) return '';
    const sum = monitorsSummary(monitors);
    return `<div class="sys-block">
        <div class="sys-k">Monitors${SEP}${sum.up} of ${sum.total} up</div>
        <div class="monitor-pills sys-monitors">${sortMonitors(monitors).map(m => {
          const st = monitorState(m.status);
          return `<span class="monitor-pill ${esc(m.status)}" data-state="${st}"><span class="ov-led ${st}" aria-hidden="true"></span>${esc(m.name)}${st === 'ok' ? '' : `<span class="sys-pill-note">${esc(m.status)}</span>`}</span>`;
        }).join('')}</div>
      </div>`;
  }
  if (typeof loadOwnerStatus === 'function') {
    loadOwnerStatus = async function () {
      const body = $('owner-body');
      if (!body) return;
      try {
        const { monitors, ups } = await api('/api/owner/status');
        const html = upsHtml(ups) + monitorsHtml(Array.isArray(monitors) ? monitors : []);
        body.innerHTML = html ? `<div class="sys-status" data-sys-render>${html}</div>` : '<p class="empty-state" data-sys-render>Nothing configured.</p>';
        setHead('status', statusSummary({ ups, monitors }));
      } catch (e) {
        body.innerHTML = '<p class="empty-state" data-sys-render>Could not reach status sources.</p>';
        setHead('status', 'Could not reach status sources');
      }
    };
  }

  // Scheduled Scripts: the status badge becomes a coloured left edge on each row (data-state on
  // .script-item); renderScripts itself is unchanged and runs first, so every hook stays.
  let lastStripScripts = null;
  const needsLook = typeof scriptNeedsLook === 'function' ? scriptNeedsLook : undefined;
  function decorateScriptRows() {
    const grid = $('scripts-grid');
    if (!grid) return;
    grid.querySelectorAll('.script-item').forEach(item => {
      const row = item.querySelector('[data-script-toggle]');
      const job = row && scriptJobs.find(j => String(j.id) === row.dataset.scriptToggle);
      item.dataset.state = scriptState(job);
    });
  }
  if (typeof renderScripts === 'function') {
    const baseRenderScripts = renderScripts;
    renderScripts = function () {
      baseRenderScripts.apply(this, arguments);
      decorateScriptRows();
      setHead('scripts', scriptsSummary(scriptJobs, needsLook));
    };
    if (scriptJobs.length) renderScripts();
  }
  // The Overview strip loads the scripts list on every admin page load, so the header has a
  // summary before the Scheduled Scripts page is opened; only new lists update it.
  if (typeof renderStrip === 'function') {
    const baseRenderStrip = renderStrip;
    renderStrip = function () {
      baseRenderStrip.apply(this, arguments);
      if (stripData.scripts && stripData.scripts !== lastStripScripts) {
        lastStripScripts = stripData.scripts;
        setHead('scripts', scriptsSummary(stripData.scripts, needsLook));
      }
    };
    if (stripData.scripts) renderStrip();
  }

  // Audit Log: compact rows (time, actor, action chip, detail) with client-side type filters.
  let auditRows = null;
  let auditFilter = 'all';
  function auditRowHtml(row) {
    const k = auditKind(row);
    const detail = auditDetail(row);
    const actor = row.actorName || 'Unknown actor';
    const at = new Date(row.at);
    const valid = !Number.isNaN(at.getTime());
    return `<div class="audit-row sys-audit-row" data-type="${k.type}" data-tone="${k.tone}">
        <time class="sys-audit-time" ${valid ? `datetime="${at.toISOString()}" title="${esc(at.toLocaleString())}"` : ''}>${valid ? esc(timeAgo(row.at)) : '&mdash;'}</time>
        <span class="sys-audit-actor" title="${esc(actor)}">${esc(actor)}</span>
        <span class="ov-chip ${k.tone} sys-audit-chip">${esc(k.label)}</span>
        <span class="sys-audit-detail" title="${esc(detail)}">${esc(detail)}</span>
      </div>`;
  }
  function renderAudit() {
    const body = $('audit-log-body');
    const bar = $('audit-filters');
    if (!body || !Array.isArray(auditRows)) return;
    setHead('audit', auditSummary(auditRows));
    const chips = auditFilterChips(auditRows);
    if (!chips.some(c => c.key === auditFilter)) auditFilter = 'all';
    if (bar) {
      bar.innerHTML = auditRows.length ? chips.map(c => `<button type="button" class="script-chip${c.warn ? ' warn' : ''}" data-audit-filter="${esc(c.key)}" aria-pressed="${auditFilter === c.key}">${esc(c.label)} ${c.count}</button>`).join('') : '';
    }
    if (!auditRows.length) { body.innerHTML = '<p class="empty-state" data-sys-render>No audit events recorded yet.</p>'; return; }
    const shown = filterAudit(auditRows, auditFilter);
    body.innerHTML = shown.length
      ? `<div class="sys-audit-list" data-sys-render>${shown.map(auditRowHtml).join('')}</div>`
      : '<p class="empty-state" data-sys-render>Nothing in this filter.</p>';
  }
  if (typeof loadAuditLog === 'function') {
    const baseLoadAuditLog = loadAuditLog;
    loadAuditLog = async function () {
      const body = $('audit-log-body');
      try {
        auditRows = await api('/api/owner/audit?limit=100');
        if (!Array.isArray(auditRows)) auditRows = [];
        renderAudit();
      } catch (e) {
        if (body) body.innerHTML = '<p class="empty-state" data-sys-render>Could not load audit history.</p>';
        setHead('audit', 'Could not load audit history');
      }
    };
    // admin.js bound its Refresh button to the original function; point it at this one.
    const refresh = $('refresh-audit-btn');
    if (refresh) {
      refresh.removeEventListener('click', baseLoadAuditLog);
      refresh.addEventListener('click', () => loadAuditLog());
    }
  }
  const auditBar = $('audit-filters');
  if (auditBar) auditBar.addEventListener('click', e => {
    const b = e.target.closest('[data-audit-filter]');
    if (!b) return;
    auditFilter = b.dataset.auditFilter;
    renderAudit();
  });

  // adminSections (end of admin.js) runs the shown page's loader while admin.js loads, before
  // this file replaced it. If that first load writes the old markup (landing straight on
  // #status or #audit), load it again with the new renderer. Our own output carries
  // data-sys-render, so this never loops; the static "Loading…" placeholder is left alone.
  function adoptEarlyLoad(bodyId, reload) {
    const body = $(bodyId);
    if (!body) return;
    const ours = () => !!body.querySelector('[data-sys-render]');
    new MutationObserver(() => { if (!ours()) reload(); }).observe(body, { childList: true });
    const placeholder = body.children.length === 1 && body.firstElementChild.matches('.empty-state') && /^Loading/.test(body.textContent.trim());
    if (!ours() && !placeholder) reload();
  }
  adoptEarlyLoad('owner-body', () => loadOwnerStatus());
  adoptEarlyLoad('audit-log-body', () => loadAuditLog());
})(typeof window !== 'undefined' ? window : globalThis);
