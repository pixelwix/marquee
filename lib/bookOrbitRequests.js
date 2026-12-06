const { apiUrl, request, queueDetail, isConfigured, validId, fetchLibraryAsins } = require('./bookOrbitClient');
const { plainText } = require('./absClient');

const MEDIA = 'audiobook';
const PROVIDER = 'audible';
const REQUESTS = '/book-requests';
const SEARCH_TIMEOUT_MS = 6000;
const SEARCH_MAX_BYTES = 1024 * 1024;
const LIBRARY_CHECK_ERROR = 'Could not verify BookOrbit library ownership. The request is pending and can be retried.';
const STATES = new Map([
  ['pending', 'pending'],
  ['approved', 'searching'],
  ['searching', 'searching'],
  ['grabbed', 'downloading'],
  ['downloading', 'downloading'],
  ['importing', 'downloading'],
  ['needs_review', 'downloading'],
  ['available', 'available'],
  ['failed', 'failed'],
  ['rejected', 'failed'],
  ['cancelled', 'failed']
]);
const NEEDS_RELEASE = new Set(['PROFILE_EXCLUDED_ALL', 'ALL_TRIED', 'BELOW_SCORE_FLOOR', 'ALL_BLOCKED', 'ATTEMPT_LIMIT']);
const validAsin = asin => typeof asin === 'string' && asin.length === 10 && /^[A-Z0-9]+$/.test(asin);
const availabilityUrl = () => isConfigured() ? apiUrl(REQUESTS + '/availability') : undefined;

function normalizeRequest(item) {
  if (!item || !validId(item.id) || item.mediaKind !== MEDIA || !STATES.has(item.status)) {
    throw new Error('Unexpected BookOrbit request response');
  }
  const needsRelease = ['approved', 'failed'].includes(item.status) && NEEDS_RELEASE.has(item.failureCode);
  const attempts = item.failureCode === 'ATTEMPT_LIMIT' ? item.failureMeta?.attempts : null;
  return {
    id: String(item.id),
    status: needsRelease ? 'stuck' : STATES.get(item.status),
    searchAttempts: Number.isSafeInteger(attempts) && attempts >= 0 ? attempts : null
  };
}

async function createRequest(book) {
  const libraryId = process.env.BOOKORBIT_LIBRARY_ID;
  if (!validId(libraryId)) throw new Error('BookOrbit requires a valid numeric library ID');
  if (!validAsin(book.asin)) throw new Error('Invalid audiobook ASIN');
  const { data } = await request('post', apiUrl(REQUESTS), {
    title: book.title,
    authors: book.author ? [book.author.slice(0, 255)] : [],
    mediaKind: MEDIA,
    providerKey: PROVIDER,
    providerId: book.asin,
    metadataSources: [{ providerKey: PROVIDER, providerId: book.asin, providerLabel: 'Audible' }],
    targetLibraryId: Number(libraryId)
  });
  if (typeof data?.subscribed !== 'boolean') throw new Error('Unexpected BookOrbit submission response');
  const result = normalizeRequest(data.request);
  return { ok: true, requestId: result.id, status: result.status, searchAttempts: result.searchAttempts, linked: data.subscribed };
}

async function getRequest(id) {
  if (!validId(id)) throw new Error('Invalid BookOrbit request ID');
  const url = apiUrl(`${REQUESTS}/${id}`);
  const { data } = await queueDetail(() => request('get', url));
  const result = normalizeRequest(data);
  if (Number(result.id) !== Number(id)) throw new Error('Unexpected BookOrbit request ID');
  const releaseTitle = data.download?.releaseTitle;
  return { ...result, releaseTitle: typeof releaseTitle === 'string' ? releaseTitle.trim() || null : null };
}

function mapCandidate(item) {
  if (!item || item.provider !== PROVIDER || !validAsin(item.providerId) ||
      typeof item.title !== 'string' || !item.title.trim() ||
      ![item.authors, item.narrators].every(list => Array.isArray(list) && list.every(name => typeof name === 'string')) ||
      ![item.description, item.coverUrl, item.language, item.seriesName, item.seriesIndex].every(value => value == null || typeof value === 'string') ||
      ![item.durationSeconds, item.publishedYear].every(value => value == null || Number.isFinite(value))) {
    throw new Error('Unexpected BookOrbit search result');
  }
  const seriesName = item.seriesName || '';
  const seriesPart = item.seriesIndex == null ? '' : String(item.seriesIndex);
  return {
    asin: item.providerId,
    title: item.title,
    author: item.authors.join(', '),
    narrator: item.narrators.join(', '),
    description: plainText(item.description),
    cover: /^https:\/\//.test(item.coverUrl || '') ? item.coverUrl : null,
    hours: item.durationSeconds ? Math.round(item.durationSeconds / 360) / 10 : null,
    year: item.publishedYear ? String(item.publishedYear) : '',
    series: seriesName && seriesPart ? `${seriesName} #${seriesPart}` : seriesName,
    seriesName,
    seriesPart,
    language: item.language || '',
    narratorCount: item.narrators.length
  };
}

function parseSearchStream(body) {
  const results = new Map();
  for (const frame of body.split(/\r?\n\r?\n/)) {
    const lines = frame.split(/\r?\n/);
    const payload = lines.filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
    const event = lines.find(line => line.startsWith('event:'))?.slice(6).trim();
    if (!payload) {
      if (lines.some(line => line && !line.startsWith(':'))) throw new Error('Unexpected BookOrbit search stream');
      continue;
    }
    if (event && event !== 'message') throw new Error('BookOrbit metadata provider failed');
    const result = mapCandidate(JSON.parse(payload));
    if (!results.has(result.asin)) results.set(result.asin, result);
  }
  return [...results.values()];
}

async function searchCatalog(query, signal) {
  let stream;
  try {
    const response = await request('get', apiUrl('/metadata-fetch/stream'), undefined, {
      params: { ...query, providers: PROVIDER, mediaKind: MEDIA },
      responseType: 'stream',
      signal,
      timeout: SEARCH_TIMEOUT_MS
    });
    stream = response.data;
    if (!/^text\/event-stream\b/i.test(response.headers?.['content-type'] || '')) {
      throw new Error('Unexpected BookOrbit search content type');
    }
    const chunks = [];
    let bytes = 0;
    for await (const chunk of stream) {
      const buffer = Buffer.from(chunk);
      bytes += buffer.length;
      if (bytes > SEARCH_MAX_BYTES) throw new Error('BookOrbit search response too large');
      chunks.push(buffer);
    }
    return parseSearchStream(Buffer.concat(chunks).toString('utf8'));
  } catch (err) {
    // Parsing and stream errors can include upstream data.
    if (err.status) throw new Error(`BookOrbit search failed (HTTP ${err.status})`);
    throw new Error('BookOrbit search failed');
  } finally {
    stream?.destroy?.();
  }
}

async function availability(items) {
  const { data } = await request('post', availabilityUrl(), { items }, { timeout: 5000 });
  if (!Array.isArray(data) || data.length !== items.length || !data.every(item => item &&
      (item.ownedBookId == null || validId(item.ownedBookId)) &&
      (item.existingRequestId === null || validId(item.existingRequestId)) &&
      (item.existingRequestStatus === null || STATES.has(item.existingRequestStatus)) &&
      typeof item.alreadySubscribed === 'boolean')) {
    throw new Error('Unexpected BookOrbit availability response');
  }
  return data;
}

function matchBooks(books) {
  return availability(books.map(book => ({
    title: book.title.slice(0, 500),
    author: (book.author || '').slice(0, 255),
    mediaKind: MEDIA,
    providerKey: PROVIDER,
    providerId: book.asin
  })));
}

async function findOwnedBook(book) {
  if (!validAsin(book.asin)) throw new Error('Invalid audiobook ASIN');
  const owned = await fetchLibraryAsins().catch(() => {
    throw new Error(LIBRARY_CHECK_ERROR);
  });
  if (owned.has(book.asin)) return true;
  const [match] = await matchBooks([book]);
  return match.ownedBookId != null;
}

async function search(query, { author, authorOnly } = {}) {
  const signal = AbortSignal.timeout(SEARCH_TIMEOUT_MS);
  const titleQuery = { title: query.slice(0, 500), ...(author ? { author: author.slice(0, 255) } : {}) };
  let results = authorOnly ? [] : await searchCatalog(titleQuery, signal);
  if (!results.length && !author) {
    // Audible accepts keywords, but BookOrbit ranks title and author matches separately.
    results = await searchCatalog({ author: query.slice(0, 255) }, signal);
  }
  if (!results.length) return [];
  results = results.slice(0, 50);
  const [matches, owned] = await Promise.all([matchBooks(results), fetchLibraryAsins().catch(() => null)]);
  return results.map((book, index) => {
    const match = matches[index];
    const available = owned?.has(book.asin) || match.ownedBookId != null;
    return { ...book, availability: available ? 'available' : match.existingRequestId != null ? 'requested' : 'none' };
  });
}

module.exports = { createRequest, getRequest, search, findOwnedBook, availabilityUrl, validAsin, LIBRARY_CHECK_ERROR, checkAccess: () => availability([]) };
