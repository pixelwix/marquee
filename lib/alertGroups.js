// Groups open alerts that describe the same root cause, so the admin Overview can
// show one lead row with a "+N related" chip instead of N near-identical rows
// (e.g. one indexer's login expiring is reported by Prowlarr, Sonarr and Radarr).
//
// Pure and display-only: it never merges, drops or dismisses anything. Every
// alert stays in the list with its own key; it only gains three fields and the
// list is reordered so each group's members sit right after their lead.
//   groupKey  — shared key for alerts in a group of 2+, else null
//   groupLead — the lead alert's key (on the lead and its members), else null
//   groupSize — alerts in the group, lead included (1 when ungrouped)
//
// Grouping rule (a "clear key" only; anything unsure stays on its own row):
//   1. health / log-triage alerts whose title names a subject after a colon and
//      whose text before the colon is about indexers, download clients, lists,
//      applications or notifications ("Indexers unavailable due to failures: X")
//      group by that subject set: "subject:x". A trailing "(Prowlarr)" on a name
//      is ignored, so Sonarr's "X (Prowlarr)" matches Prowlarr's "X".
//   2. other health / log-triage alerts group by their title with app names and
//      numbers stripped, so the same message from Sonarr and Radarr (or the
//      watchdog and log triage) lands together: "title:...".
//   3. import alerts group by their blocked-import reason (importHint.label),
//      e.g. several "Sample file" rejections: "import:<label>".
//   Every other source (wanted, attention, issue, error-torrents) is per item and
//   never grouped.
// The lead is the first member in the incoming order; lib/alerts.js listOpen()
// sorts by severity then recency, so it is the most severe, most recent one.

const GROUPED_SOURCES = new Set(['health', 'log-triage']);
const SUBJECT_PREFIX = /\b(indexers?|download clients?|clients?|lists?|import lists?|applications?|notifications?)\b/i;
const APP_WORDS = /\b(sonarr|radarr|prowlarr|lidarr|readarr|whisparr|overseerr|bazarr)\b/gi;

function norm(s) {
  return String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
}

function subjectKey(title) {
  const idx = title.lastIndexOf(': ');
  if (idx <= 0) return null;
  const prefix = title.slice(0, idx);
  if (!SUBJECT_PREFIX.test(prefix)) return null;
  const names = title.slice(idx + 2)
    .split(',')
    .map(n => norm(n.replace(/\([^)]*\)\s*\.?\s*$/, '').replace(/\.$/, '')))
    .filter(Boolean);
  if (!names.length || names.some(n => n.length > 60)) return null;
  return 'subject:' + [...new Set(names)].sort().join('|');
}

function alertGroupKey(a) {
  if (!a || !a.title) return null;
  if (GROUPED_SOURCES.has(a.source)) {
    const subj = subjectKey(String(a.title));
    if (subj) return subj;
    const t = norm(String(a.title).replace(APP_WORDS, ' ').replace(/\d+/g, ' ').replace(/[^\p{L}\s]/gu, ' '));
    return t ? 'title:' + t : null;
  }
  if (a.source === 'import' && a.importHint?.label) return 'import:' + norm(a.importHint.label);
  return null;
}

function annotateAlertGroups(alerts) {
  const list = Array.isArray(alerts) ? alerts : [];
  const groups = new Map(); // groupKey -> alerts, in incoming order
  const order = [];         // entries: { key } for a group, or { alert } for an ungroupable one
  for (const a of list) {
    const k = alertGroupKey(a);
    if (k === null) { order.push({ alert: a }); continue; }
    if (!groups.has(k)) { groups.set(k, []); order.push({ key: k }); }
    groups.get(k).push(a);
  }
  const out = [];
  for (const entry of order) {
    if (entry.alert) { out.push({ ...entry.alert, groupKey: null, groupLead: null, groupSize: 1 }); continue; }
    const members = groups.get(entry.key);
    if (members.length < 2) { out.push({ ...members[0], groupKey: null, groupLead: null, groupSize: 1 }); continue; }
    const lead = members[0].key;
    for (const m of members) out.push({ ...m, groupKey: entry.key, groupLead: lead, groupSize: members.length });
  }
  return out;
}

module.exports = { alertGroupKey, annotateAlertGroups };
