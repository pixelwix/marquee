const axios = require('axios');
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { extractTmdbId } = require('./guid');
const { adminClient } = require('./overseerrClient');
const { edition, closeExclusive, compute, friendlyName, localDay, titleKey, historyRowId, historyTitle, requestMatch } = require('./yearRecap');

const SIX_HOURS = 6 * 3600000;
const RETRY_DELAY = 5 * 60000;
const dataDir = () => process.env.SESSION_DB_DIR || '/app/data';

class SourceError extends Error {}

async function readJson(file, fallback) {
  try {
    return JSON.parse(await fs.readFile(path.join(dataDir(), file), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return fallback;
    throw error;
  }
}

async function writeJson(file, value) {
  const target = path.join(dataDir(), file);
  await fs.mkdir(dataDir(), { recursive: true });
  const temporary = target + '.' + randomUUID() + '.tmp';
  try {
    await fs.writeFile(temporary, JSON.stringify(value), { mode: 0o600 });
    await fs.rename(temporary, target);
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

async function tautulli(cmd, params = {}) {
  const result = await axios.get(`${process.env.TAUTULLI_URL}/api/v2`, {
    params: { apikey: process.env.TAUTULLI_API_KEY, cmd, ...params }, timeout: 15000,
  });
  const response = result.data?.response;
  if (response?.result !== 'success') throw new SourceError('Tautulli rejected the API call');
  return response.data;
}

async function fetchServerName() {
  const response = await tautulli('get_server_friendly_name');
  const raw = typeof response === 'string' ? response : response?.server_friendly_name ?? response?.friendly_name;
  const name = friendlyName(raw).replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 80).trim();
  if (!name) throw new Error('Server name unavailable');
  return name;
}

async function fetchUsers() {
  const users = await tautulli('get_users');
  if (!Array.isArray(users)) throw new Error('Viewer directory unavailable');
  return users.filter(user => /^\d+$/.test(String(user.user_id)) && Number(user.user_id) > 0 && !Number(user.deleted_user));
}

function total(value) {
  if (value == null || !/^\d+$/.test(String(value)) || !Number.isSafeInteger(Number(value))) {
    throw new SourceError('Missing or invalid upstream row count');
  }
  return Number(value);
}

function isHistoryId(value) {
  return /^[1-9]\d*$/.test(String(value));
}

function historyIdentity(row) {
  const id = [row?.row_id, row?.id].find(isHistoryId);
  // A group's reference survives changes to its representative history row.
  if (id !== undefined) return isHistoryId(row.reference_id) ? row.reference_id : id;
  if (typeof row?.state === 'string' && row.state.trim()) return null;
}

function historyDate(row) {
  const date = row?.date;
  if (!/^\d+$/.test(String(date)) || !Number.isSafeInteger(Number(date) * 1000)) {
    throw new SourceError('Invalid history timestamp');
  }
  return Number(date) * 1000;
}

async function pageAll(getPage, identity, { enough = () => false } = {}) {
  let highestCount = 0;
  let reason;
  const observed = new Set();
  for (let attempt = 0; attempt < 3; attempt++) {
    const rows = [];
    const seen = new Set();
    let expected;
    let consumed = 0;
    let previousBoundary;
    do {
      // Overlap one raw row so a shift that preserves the total can still
      // be detected when it crosses a page boundary.
      const start = Math.max(0, consumed - 1);
      const { items, count } = await getPage(start);
      const reported = total(count);
      const overlaps = consumed > 0;
      expected ??= reported;
      highestCount = Math.max(highestCount, reported);
      if (reported !== expected || reported < highestCount) {
        reason = 'Incomplete or shifting upstream row count';
        break;
      }
      if (!Array.isArray(items) || start + items.length > expected ||
          (items.length <= Number(overlaps) && consumed < expected)) {
        reason = 'Incomplete upstream pages';
        break;
      }
      const keys = items.map(item => {
        const key = identity(item);
        if (key === undefined || key === '') throw new SourceError('Missing upstream row identity');
        return key === null ? null : String(key);
      });
      // Tautulli can supply a session key even before it assigns a history ID.
      const boundary = index => keys[index] == null
        ? 'live:' + (items[index]?.session_key ?? '')
        : 'recorded:' + keys[index];
      if (overlaps && boundary(0) !== previousBoundary) {
        reason = 'Shifting upstream page boundary';
        break;
      }
      let duplicate = false;
      for (let index = Number(overlaps); index < items.length; index++) {
        const key = keys[index];
        if (key === null) continue;
        if (seen.has(key)) {
          duplicate = true;
          break;
        }
        seen.add(key);
        rows.push(items[index]);
      }
      if (duplicate) {
        reason = 'Duplicate upstream row identity';
        break;
      }
      consumed = start + items.length;
      previousBoundary = boundary(items.length - 1);
      if (consumed === expected || enough(rows)) {
        if ([...observed].every(key => seen.has(key))) return rows;
        reason = 'Previously observed upstream rows are missing';
        break;
      }
    } while (true);
    for (const key of seen) observed.add(key);
  }
  throw new SourceError(reason);
}

function pageHistory(call, filters, length, options) {
  return pageAll(async start => {
    const page = await call('get_history', {
      ...filters, grouping: 1, order_column: 'date', order_dir: 'asc', start, length,
    });
    return { items: page?.data, count: page?.recordsFiltered };
  }, historyIdentity, options);
}

async function fetchHistory(range, call = tautulli, filters = {}) {
  if (range.start >= range.end) return [];
  // Date filters are interpreted in Tautulli's timezone. Pad both bounds,
  // then use exact local-edition epoch boundaries on each recorded row.
  const after = localDay(new Date(range.start - 2 * 86400000));
  const before = localDay(new Date(range.end + 2 * 86400000));
  const rows = await pageHistory(call, { after, before, ...filters }, 1000);
  return rows.filter(row => {
    const at = historyDate(row);
    return at >= range.start && at < range.end;
  });
}

async function fetchRequests(client = adminClient) {
  if (!client) throw new SourceError('Overseerr unavailable');
  const rows = await pageAll(async skip => {
    const { data } = await client.get('/request', { params: { skip, take: 100, sort: 'added' }, timeout: 15000 });
    return { items: data?.results, count: data?.pageInfo?.results };
  }, request => request?.id ?? undefined);
  if (rows.some(request => !Number.isFinite(Date.parse(request.createdAt)))) {
    throw new SourceError('Invalid request timestamp');
  }
  return rows;
}

async function bounded(items, callback, concurrency = 4) {
  let index = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (index < items.length) await callback(items[index++]);
  }));
}

async function loadMetadata(rows, now, call, read, write) {
  const cached = await read('year-recap-metadata.json', {});
  const keys = [...new Set(rows.filter(row => ['movie', 'episode'].includes(row.media_type)).map(titleKey))]
    .filter(key => /^\d+$/.test(key));
  const result = {};
  await bounded(keys, async key => {
    const entry = cached[key];
    if (entry && entry.at > now - (entry.missing ? 1 : 30) * 86400000) {
      if (!entry.missing) result[key] = entry;
      return;
    }
    try {
      const meta = await call('get_metadata', { rating_key: key });
      if (String(meta?.rating_key) !== key) throw new Error('Metadata unavailable');
      const guids = Array.isArray(meta.guids) ? meta.guids.filter(value => typeof value === 'string') : [];
      result[key] = cached[key] = {
        at: now, title: meta.title, year: meta.year, thumb: meta.thumb, section: String(meta.section_id || meta.library_section_id || ''),
        genres: Array.isArray(meta.genres) ? meta.genres.filter(value => typeof value === 'string' && value) : null,
        tmdbId: extractTmdbId([...guids, typeof meta.guid === 'string' ? meta.guid : '']),
      };
    } catch {
      cached[key] = { at: now, missing: true };
    }
  });
  await write('year-recap-metadata.json', cached);
  return result;
}

async function completeRequestTitles(rows, requests, metadata, client) {
  if (!client || !requests.length) return requests;
  const byViewer = new Map();
  for (const row of rows) {
    if (!['movie', 'episode'].includes(row.media_type)) continue;
    const id = String(row.user_id);
    if (!byViewer.has(id)) byViewer.set(id, []);
    byViewer.get(id).push({ ...historyTitle(row, metadata[titleKey(row)]), at: Number(row.date) * 1000 });
  }
  const details = new Map();
  const enriched = requests.slice();
  await bounded(requests.map((request, index) => [request, index]), async ([request, index]) => {
    const item = request.media;
    if (!['movie', 'tv'].includes(item?.mediaType) || !/^[1-9]\d*$/.test(String(item.tmdbId))) return;
    const candidates = (byViewer.get(String(request.requestedBy?.plexId)) || [])
      .filter(title => title.at >= Date.parse(request.createdAt));
    const scores = candidates.map(title => requestMatch(request, title));
    if (scores.some(score => score >= 3) || !scores.includes(1)) return;
    const endpoint = '/' + item.mediaType + '/' + item.tmdbId;
    if (!details.has(endpoint)) {
      details.set(endpoint, client.get(endpoint, { timeout: 15000 }).then(({ data }) => data).catch(() => null));
    }
    const data = await details.get(endpoint);
    if (data) enriched[index] = { ...request, media: {
      ...item, title: item.title || data.title || data.name,
      year: item.year || data.releaseDate || data.firstAirDate,
    } };
  });
  return enriched;
}

async function findFirstPlays(rows, requests, metadata, call) {
  const titles = new Map();
  for (const row of rows) {
    if (!['movie', 'episode'].includes(row.media_type)) continue;
    const key = titleKey(row);
    if (/^\d+$/.test(key)) {
      const title = historyTitle(row, metadata[key]);
      const previous = titles.get(key);
      title.title ||= previous?.title;
      title.year ||= previous?.year;
      title.tmdbId ||= previous?.tmdbId;
      titles.set(key, title);
    }
  }
  const types = [...titles.values()]
    .filter(title => requests.some(request => requestMatch(request, title) >= 2))
    .map(title => [title.key, title.type]);
  const first = new Map();
  let lookupError;
  await bounded(types, async ([key, type]) => {
    try {
      const filter = type === 'movie' ? { rating_key: key } : { grandparent_rating_key: key };
      const records = await pageHistory(call, filter, 50, {
        enough: rows => rows.length > 1 && historyDate(rows.at(-1)) > historyDate(rows[0]),
      });
      if (!records.length) return;
      const at = historyDate(records[0]);
      const userId = String(records[0].user_id);
      for (const row of records) {
        if (titleKey(row) !== key || historyDate(row) < at) {
          throw new SourceError('Unexpected first-play history rows');
        }
        if (historyDate(row) === at && String(row.user_id) !== userId) return;
      }
      first.set(key, { at, userId });
    } catch (error) {
      lookupError ??= error;
    }
  });
  return { first, lookupError };
}

function safeReason(error) {
  if (error instanceof SourceError) return error.message;
  if (error?.code === 'ECONNABORTED' || error?.code === 'ETIMEDOUT') return 'Upstream operation timed out';
  if (Number.isInteger(error?.response?.status)) return 'Upstream HTTP error';
  if (error instanceof SyntaxError) return 'Invalid JSON';
  return 'Operation failed';
}

function snapshotService({
  read = readJson, write = writeJson, call = tautulli, requests = fetchRequests, now = () => new Date(),
  animeSection = process.env.TAUTULLI_SECTION_ANIME, requestClient = adminClient, onError = console.error,
} = {}) {
  let running;
  let lastAttempt;
  let lastError;
  let loaded;
  function report(step, error) {
    onError(`Year recap ${step} failed: ${safeReason(error)}`);
  }

  async function build(settings, started, key) {
    let step = 'fetch history';
    try {
      const range = edition(settings, started);
      const rows = await fetchHistory(range, call);
      step = 'load metadata';
      const metadata = await loadMetadata(rows, +started, call, read, write);
      const animeRows = new Set();
      if (animeSection && rows.some(row => ['movie', 'episode'].includes(row.media_type) &&
          !row.section_id && !metadata[titleKey(row)]?.section)) {
        try {
          const animeHistory = await fetchHistory(range, call, { section_id: animeSection });
          if (animeHistory.some(row => {
            const section = row.section_id || metadata[titleKey(row)]?.section;
            return section && String(section) !== String(animeSection);
          })) throw new SourceError('Unexpected anime history section');
          for (const row of animeHistory) animeRows.add(historyRowId(row));
        } catch (error) {
          report('fetch anime history', error);
        }
      }
      let requestRows;
      let firstPlays;
      try {
        requestRows = (await requests()).filter(request => {
          const at = Date.parse(request.createdAt);
          return at >= range.start && at < range.end;
        });
      } catch (error) {
        report('fetch requests', error);
      }
      if (requestRows) {
        step = 'look up first plays';
        requestRows = await completeRequestTitles(rows, requestRows, metadata, requestClient);
        const { first, lookupError } = await findFirstPlays(rows, requestRows, metadata, call);
        firstPlays = first;
        if (lookupError) report(step, lookupError);
      }
      step = 'compute snapshot';
      const snapshot = {
        key, year: range.year, asOf: localDay(new Date(Math.min(+started, +closeExclusive(settings.close) - 1))),
        refreshedAt: +started, requestsUnavailable: !requestRows,
        ...compute(rows, metadata, { range, animeSection, animeRows, requests: requestRows, firstPlays }),
      };
      step = 'write snapshot';
      await write('year-recap-snapshot.json', snapshot);
      return snapshot;
    } catch (error) {
      report(step, error);
      throw error;
    }
  }

  return async function snapshot(settings) {
    const started = now();
    const key = `3:${settings.open}:${settings.close}:${animeSection || ''}`;
    loaded ??= read('year-recap-snapshot.json', null).catch(error => {
      report('read snapshot', error);
      return null;
    });
    const cached = await loaded;
    const previousKey = '2:' + key.slice(2);
    const good = [key, previousKey].includes(cached?.key) ? cached : null;
    if (good?.key === key && (+started - good.refreshedAt < SIX_HOURS || good.refreshedAt >= +closeExclusive(settings.close))) {
      return { data: good };
    }
    if (!running && (lastAttempt?.key !== key || +started - lastAttempt.at >= RETRY_DELAY)) {
      lastAttempt = { key, at: +started };
      lastError = null;
      running = build(settings, started, key).then(result => {
        loaded = Promise.resolve(result);
      }).catch(() => {
        lastError = key;
      }).finally(() => { running = null; });
    }
    return { data: good, refreshing: Boolean(running), failed: lastError === key };
  };
}

module.exports = {
  readJson, writeJson, fetchUsers, fetchServerName, pageAll, fetchHistory, fetchRequests, snapshotService,
};
