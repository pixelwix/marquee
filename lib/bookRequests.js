const sqlite3 = require('sqlite3');
const fs = require('fs');
const path = require('path');
const rmab = require('./rmabClient');
const { findStuck } = require('./stuckBookRequests');
const bookOrbit = require('./bookOrbitClient');
const orbitRequests = require('./bookOrbitRequests');
const pushNotify = require('./pushNotify');
const abbBridge = require('./abbBridge');
const abs = require('./absClient');

// Marquee remembers who asked, holds family requests for approval, and tracks
// each upstream request for the ready notification. Sent rows keep their original
// provider ID. rmab_status stores the raw RMAB status or Marquee's mapped BookOrbit state.
// Opened lazily like lib/pushSubscriptions.js (SESSION_DB_DIR only exists in
// the container); `ready` orders CREATE TABLE before the first query.
const SYNC_MS = 10 * 60 * 1000;

let db = null;
let ready = null;
function getDb() {
  if (db) return db;
  const dbDir = process.env.SESSION_DB_DIR || '/app/data';
  fs.mkdirSync(dbDir, { recursive: true });
  db = new sqlite3.Database(path.join(dbDir, 'book-requests.sqlite'));
  ready = new Promise((resolve, reject) => {
    db.run(
      `CREATE TABLE IF NOT EXISTS book_requests (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL,
        username TEXT,
        asin TEXT NOT NULL,
        title TEXT NOT NULL,
        author TEXT,
        narrator TEXT,
        description TEXT,
        cover TEXT,
        status TEXT NOT NULL,
        rmab_request_id TEXT,
        rmab_status TEXT,
        rmab_error TEXT,
        search_attempts INTEGER,
        notified INTEGER DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )`,
      err => {
        if (err) return reject(err);
        // v1.75.0: which edition the requester asked for (produced | narrated | any).
        // v1.77.0: which edition was actually grabbed (produced | narrated).
        db.all(`PRAGMA table_info(book_requests)`, (e, cols) => {
          if (e) return reject(e);
          const colNames = new Set(cols.map(c => c.name));
          const addCols = [];
          if (!colNames.has('edition')) addCols.push(`ALTER TABLE book_requests ADD COLUMN edition TEXT`);
          if (!colNames.has('grabbed_edition')) addCols.push(`ALTER TABLE book_requests ADD COLUMN grabbed_edition TEXT`);
          if (!colNames.has('bo_request_id')) addCols.push(`ALTER TABLE book_requests ADD COLUMN bo_request_id TEXT`);
          const finish = () => {
            // Earlier BookOrbit rows could store the requested edition as the grab.
            db.get('PRAGMA user_version', (versionError, version) => {
              if (versionError) return reject(versionError);
              if (version.user_version >= 1) return resolve();
              db.exec(`
                BEGIN;
                UPDATE book_requests SET grabbed_edition=NULL WHERE bo_request_id IS NOT NULL;
                PRAGMA user_version=1;
                COMMIT;
              `, migrationError => migrationError ? reject(migrationError) : resolve());
            });
          };
          if (!addCols.length) return finish();
          let left = addCols.length;
          for (const sql of addCols) {
            db.run(sql, err2 => {
              if (err2) return reject(err2);
              if (--left === 0) finish();
            });
          }
        });
      }
    );
  });
  return db;
}

const norm = s => String(s || '').toLowerCase()
  .replace(/[\(\[][^\)\]]*[\)\]]/g, ' ').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();

async function detectGrabbedEdition(row, releaseTitle) {
  if (row.bo_request_id) {
    if (releaseTitle === undefined) {
      const detail = await orbitRequests.getRequest(row.bo_request_id).catch(() => null);
      releaseTitle = detail?.releaseTitle;
    }
    return releaseTitle ? (abs.PRODUCED.test(releaseTitle) ? 'produced' : 'narrated') : null;
  }
  if (abs.PRODUCED.test(row.title || '')) return 'produced';
  if (abs.isConfigured()) {
    try {
      const items = await abs.fetchLibrary();
      const match = items.find(i => (i.asin && i.asin === row.asin) || (norm(i.title) === norm(row.title)));
      if (match) return match.produced ? 'produced' : 'narrated';
    } catch (_) {}
  }
  if (row.edition === 'produced') return 'produced';
  if (row.edition === 'narrated') return 'narrated';
  return null;
}

async function withDb() {
  const d = getDb();
  await ready;
  return d;
}
const run = async (sql, params = []) => {
  const d = await withDb();
  return new Promise((resolve, reject) => d.run(sql, params, function (err) { err ? reject(err) : resolve(this); }));
};
const all = async (sql, params = []) => {
  const d = await withDb();
  return new Promise((resolve, reject) => d.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows))));
};
const get = async (sql, params = []) => (await all(sql, params))[0] || null;

function editionMismatchText(requested, grabbed) {
  if (requested === 'produced' && grabbed === 'narrated') return 'Standard grabbed, no full cast found';
  if (requested === 'narrated' && grabbed === 'produced') return 'Full cast grabbed, no standard reading found';
  return '';
}

// Shape the requester and the owner see. The owner-only fields (who asked)
// are added by the routes, not here.
function toView(row, now = Date.now()) {
  let state;
  if (row.status === 'pending') state = 'pending';
  else if (row.status === 'declined') state = 'declined';
  else if (row.status === 'rejected') state = row.rmab_error === 'AlreadyAvailable' ? 'available' : 'failed';
  else if (row.bo_request_id) state = row.rmab_status;
  else state = rmab.describeStatus(row.rmab_status, row.created_at, now, row.search_attempts || 0);

  let grabbedEdition = row.grabbed_edition || null;
  if (!row.bo_request_id && !grabbedEdition && (state === 'available' || state === 'downloading')) {
    if (abs.PRODUCED.test(row.title || '')) grabbedEdition = 'produced';
    else if (row.edition === 'produced') grabbedEdition = 'produced';
    else if (row.edition === 'narrated') grabbedEdition = 'narrated';
  }

  const mismatch = editionMismatchText(row.edition, grabbedEdition);
  return {
    id: row.id,
    asin: row.asin,
    title: row.title,
    author: row.author,
    cover: row.cover,
    state,
    backend: row.bo_request_id ? 'BookOrbit' : abs.backendName(),
    searchAttempts: row.search_attempts,
    // RMAB found releases but its fixed 50/100 quality cutoff rejected all of
    // them — a manual pick in RMAB's interactive search fixes these.
    needsPick: state === 'stuck' && (!!row.bo_request_id || /no quality matches/i.test(row.rmab_error || '')),
    ...(row.bo_request_id ? { requestBackend: 'BookOrbit' } : {}),
    edition: row.edition || 'produced',
    grabbedEdition,
    ...(mismatch ? { editionMismatch: true, editionMismatchText: mismatch } : {}),
    requestedAt: row.created_at
  };
}

function isConfigured() {
  return bookOrbit.isConfigured() || rmab.isConfigured();
}

function backendName() {
  return bookOrbit.isConfigured() ? 'BookOrbit' : 'ReadMeABook';
}

function search(query, options) {
  if (bookOrbit.isConfigured()) return orbitRequests.search(query, options);
  return rmab.search(options?.author ? `${query} ${options.author}` : query);
}

async function send(row) {
  const useBookOrbit = bookOrbit.isConfigured();
  if (useBookOrbit && await orbitRequests.findOwnedBook(row)) {
    return rejectRequest(row, { ok: false, reason: 'AlreadyAvailable' });
  }
  // Register the edition before the request backend can start searching.
  // A bridge hiccup never blocks the request.
  await abbBridge.setEdition(row.title, row.edition || 'produced')
    .catch(err => console.error('abb bridge edition error:', err.response?.status || err.message));
  if (useBookOrbit) {
    const result = await orbitRequests.createRequest(row);
    await run(`UPDATE book_requests SET status='sent', bo_request_id=?, rmab_status=?, search_attempts=?, rmab_error=NULL, updated_at=? WHERE id=?`,
      [result.requestId, result.status, result.searchAttempts, Date.now(), row.id]);
    return result;
  }
  return sendToRmab(row);
}

async function sendToRmab(row) {
  const result = await rmab.createRequest(row);
  const now = Date.now();
  if (result.ok) {
    await run(`UPDATE book_requests SET status='sent', rmab_request_id=?, rmab_status=?, rmab_error=NULL, updated_at=? WHERE id=?`,
      [result.requestId, result.status, now, row.id]);
    return result;
  }
  if (result.reason === 'DuplicateRequest' || result.reason === 'BeingProcessed') {
    const existing = await rmab.findRequestByAsin(row.asin).catch(() => null);
    if (existing) {
      await run(`UPDATE book_requests SET status='sent', rmab_request_id=?, rmab_status=?, search_attempts=?, rmab_error=NULL, updated_at=? WHERE id=?`,
        [existing.id, existing.status, existing.searchAttempts, now, row.id]);
      return { ok: true, requestId: existing.id, status: existing.status, linked: true };
    }
  }
  return rejectRequest(row, result);
}

async function rejectRequest(row, result) {
  await run(`UPDATE book_requests SET status='rejected', rmab_error=?, updated_at=? WHERE id=?`, [result.reason, Date.now(), row.id]);
  return result;
}

// Owner requests go straight to the configured provider; family requests wait for the owner,
// who gets a push. A repeat request for a book this person already has open
// returns the existing row instead of a duplicate.
async function create(user, book) {
  const existing = await get(`SELECT * FROM book_requests WHERE user_id=? AND asin=? AND status IN ('pending','sent')`, [String(user.id), book.asin]);
  if (existing) {
    // Tapping Request again retries an owner request that failed to send.
    if (user.isOwner && existing.status === 'pending') {
      await send(existing);
      return toView(await get(`SELECT * FROM book_requests WHERE id=?`, [existing.id]));
    }
    return toView(existing);
  }
  const now = Date.now();
  const { lastID } = await run(
    `INSERT INTO book_requests (user_id, username, asin, title, author, narrator, description, cover, status, edition, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    [String(user.id), user.username || '', book.asin, book.title, book.author || '', book.narrator || '', book.description || '',
      book.cover || '', 'pending', abbBridge.EDITIONS.includes(book.edition) ? book.edition : 'produced', now, now]
  );
  let row = await get(`SELECT * FROM book_requests WHERE id=?`, [lastID]);
  if (user.isOwner) {
    await send(row);
    row = await get(`SELECT * FROM book_requests WHERE id=?`, [lastID]);
  } else {
    pushNotify.notifyOwners({ title: 'Book request', body: `${user.username || 'Someone'} requested ${book.title}`, url: '/admin' }).catch(() => {});
  }
  return toView(row);
}

async function listForUser(userId) {
  const rows = await all(`SELECT * FROM book_requests WHERE user_id=? ORDER BY created_at DESC LIMIT 30`, [String(userId)]);
  for (const r of rows) {
    const { state } = toView(r);
    if (!r.grabbed_edition && (state === 'downloading' || (r.status === 'sent' && state === 'available'))) {
      const ed = await detectGrabbedEdition(r);
      if (ed) {
        r.grabbed_edition = ed;
        run(`UPDATE book_requests SET grabbed_edition=? WHERE id=? AND grabbed_edition IS NULL`, [ed, r.id]).catch(() => {});
      }
    }
  }
  return rows.map(r => toView(r));
}

async function listPending() {
  const rows = await all(`SELECT * FROM book_requests WHERE status='pending' ORDER BY created_at ASC`);
  const stuck = new Map(findStuck(rows).map(r => [r.id, r]));
  return rows.map(r => ({ ...toView(r), requestedBy: r.username || 'Unknown', stuck: stuck.has(r.id), daysStuck: stuck.get(r.id)?.daysStuck ?? null }));
}

// Every request that could still be waiting on something (stuck-request check).
async function listActiveRows() {
  return all(`SELECT * FROM book_requests WHERE status IN ('pending','sent') AND notified=0`);
}

// Asins this person has open, so search results can say "Requested" even
// before a family request leaves Marquee.
async function openAsinsForUser(userId) {
  const rows = await all(`SELECT asin FROM book_requests WHERE user_id=? AND status IN ('pending','sent')`, [String(userId)]);
  return new Set(rows.map(r => r.asin));
}

async function approve(id) {
  const row = await get(`SELECT * FROM book_requests WHERE id=? AND status='pending'`, [id]);
  if (!row) return null;
  const result = await send(row);
  const bookOrbitMessage = {
    pending: 'is waiting for approval in BookOrbit',
    downloading: 'is downloading',
    available: 'is already in BookOrbit',
    stuck: 'needs a release picked in BookOrbit',
    failed: 'could not be fulfilled in BookOrbit'
  };
  const progress = result.linked !== undefined ? bookOrbitMessage[result.status] : null;
  pushNotify.notifyUser(row.user_id, {
    title: result.ok ? 'Book request approved' : 'Book request',
    body: result.ok ? `${row.title} ${progress || 'is being searched for now'}` : `${row.title}: ${result.reason === 'AlreadyAvailable' ? 'already in the library' : 'could not be requested'}`,
    url: '/'
  }).catch(() => {});
  return toView(await get(`SELECT * FROM book_requests WHERE id=?`, [id]));
}

async function decline(id) {
  const row = await get(`SELECT * FROM book_requests WHERE id=? AND status='pending'`, [id]);
  if (!row) return null;
  await run(`UPDATE book_requests SET status='declined', updated_at=? WHERE id=?`, [Date.now(), id]);
  pushNotify.notifyUser(row.user_id, { title: 'Book request', body: `${row.title} was declined`, url: '/' }).catch(() => {});
  return true;
}

// Sync each provider independently, including RMAB requests filed before BookOrbit.
async function sync() {
  const useBookOrbit = bookOrbit.isConfigured();
  const useRmab = rmab.isConfigured();
  if (!useBookOrbit && !useRmab) return;
  const rows = await all(`SELECT * FROM book_requests WHERE status='sent' AND notified=0`);
  const orbitRows = rows.filter(row => row.bo_request_id);
  const rmabRows = rows.filter(row => !row.bo_request_id && row.rmab_request_id);

  await Promise.all([
    useBookOrbit && syncRows(orbitRows, async row => {
      try {
        const detail = await orbitRequests.getRequest(row.bo_request_id);
        return row.rmab_status === 'available' ? { ...detail, status: 'available' } : detail;
      } catch (err) {
        // The submit endpoint may have already confirmed availability.
        if (row.rmab_status === 'available') return { status: 'available', searchAttempts: row.search_attempts };
        // A request may have been removed after the book was imported.
        if (err.status !== 404 || !await orbitRequests.findOwnedBook(row)) throw err;
        return { status: 'available', searchAttempts: row.search_attempts };
      }
    }),
    useRmab && syncRmab(rmabRows)
  ]);
}

async function syncRmab(rows) {
  if (!rows.length) return;
  try {
    const byId = new Map((await rmab.listRequests()).map(r => [r.id, r]));
    await syncRows(rows, row => byId.get(row.rmab_request_id));
  } catch (err) {
    console.error('ReadMeABook request sync failed:', err.response?.status || err.message);
  }
}

async function syncRows(rows, lookup) {
  for (const row of rows) {
    try {
      const r = await lookup(row);
      if (!r) continue;
      const state = row.bo_request_id ? r.status : rmab.describeStatus(r.status);
      let grabbedEdition = row.grabbed_edition || null;
      if ((row.bo_request_id || !grabbedEdition) && (state === 'available' || state === 'downloading')) {
        grabbedEdition = await detectGrabbedEdition(row, r.releaseTitle ?? null) || grabbedEdition;
      }
      const available = state === 'available';
      const updated = await run(`UPDATE book_requests SET rmab_status=?, search_attempts=?, rmab_error=?, grabbed_edition=COALESCE(?, grabbed_edition),
        updated_at=CASE WHEN rmab_status IS ? THEN updated_at ELSE ? END, notified=?
        WHERE id=? AND notified=0`,
        [r.status, r.searchAttempts, r.error ?? null, grabbedEdition, r.status, Date.now(), Number(available), row.id]);
      if (available && updated.changes) {
        const mismatch = editionMismatchText(row.edition, grabbedEdition);
        const note = (!mismatch && !abs.PRODUCED.test(row.title) && grabbedEdition)
          ? ` (${grabbedEdition === 'produced' ? 'Full cast' : 'Standard reading'})`
          : '';
        const library = row.bo_request_id ? 'BookOrbit' : abs.backendName();
        const body = `${row.title}${note} is in ${library}${mismatch ? ` · ${mismatch}` : ''}`;
        pushNotify.notifyUser(row.user_id, { title: 'Your book is ready', body, url: '/' }).catch(() => {});
      }
    } catch (err) {
      console.error('book request sync error:', row.id, err.response?.status || err.message);
    }
  }
}

function start() {
  const tick = () => sync().catch(err => console.error('book request sync failed:', err.message));
  tick();
  setInterval(tick, SYNC_MS);
}

function _resetForTests() { db = null; ready = null; }

module.exports = { isConfigured, backendName, search, create, listForUser, listPending, listActiveRows, openAsinsForUser, approve, decline, sync, start, toView, _resetForTests };
