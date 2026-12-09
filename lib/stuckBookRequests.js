// Flags audiobook requests that have sat in a non-terminal state with no change
// for a while, so the admin notices (a legacy ReadMeABook request once sat
// 'pending' forever). Pure, same split as lib/stuckRequests.js (movies/TV).
//
// book_requests.updated_at is bumped on every real change (create, approve,
// decline, reject) and by the sync only when the remote status changes, so it
// doubles as "last status change". Falls back to created_at if it is missing.
const THRESHOLD_DAYS = 3;
const DAY_MS = 86400000;

// rmab_status values that end a request's life (BookOrbit mapped states reuse
// available/failed; see rmabClient.describeStatus).
const TERMINAL_REMOTE = new Set(['available', 'downloaded', 'failed', 'denied', 'cancelled']);

const REASON_LEGACY = 'legacy ReadMeABook request, that service is retired';
const REASON_APPROVAL = 'waiting for owner approval';
const REASON_NO_PROGRESS = 'no progress reported';

function isOpen(row) {
  if (row.status === 'pending') return true;
  if (row.status !== 'sent') return false; // declined, rejected
  if (row.notified) return false;
  return !TERMINAL_REMOTE.has(row.rmab_status);
}

function reasonFor(row) {
  if (row.status === 'pending') return REASON_APPROVAL;
  if (row.rmab_request_id && !row.bo_request_id) return REASON_LEGACY;
  return REASON_NO_PROGRESS;
}

// Returns open rows with no status change for >= thresholdDays, annotated with
// daysStuck and reason, most stuck first.
function findStuck(rows, now = Date.now(), thresholdDays = THRESHOLD_DAYS) {
  return (rows || [])
    .filter(isOpen)
    .map(row => {
      const since = Number(row.updated_at) || Number(row.created_at) || NaN;
      if (!Number.isFinite(since)) return null;
      return { ...row, daysStuck: Math.floor((now - since) / DAY_MS), reason: reasonFor(row) };
    })
    .filter(r => r && r.daysStuck >= thresholdDays)
    .sort((a, b) => b.daysStuck - a.daysStuck);
}

// One low-severity alert for the whole set: counts and titles only, never
// requester names or emails. Null when nothing is stuck, so the caller reports
// no alert and reconcile() auto-resolves the open one.
function toAlert(stuck, maxTitles = 5) {
  if (!stuck.length) return null;
  const counts = {};
  for (const r of stuck) counts[r.reason] = (counts[r.reason] || 0) + 1;
  const parts = Object.entries(counts).map(([reason, n]) => `${n} ${reason}`);
  const titles = stuck.slice(0, maxTitles).map(r => `${r.title} (${r.daysStuck}d)`);
  const more = stuck.length > maxTitles ? ` and ${stuck.length - maxTitles} more` : '';
  return {
    key: 'books:stuck:summary',
    app: 'books',
    source: 'stuck',
    severity: 'warning',
    title: `${stuck.length} audiobook request${stuck.length === 1 ? '' : 's'} stuck`,
    detail: `${parts.join('; ')}. ${titles.join(', ')}${more}`,
    wikiUrl: null,
  };
}

module.exports = { findStuck, toAlert, isOpen, reasonFor, THRESHOLD_DAYS };
