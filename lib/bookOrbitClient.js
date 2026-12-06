const axios = require('axios');

const READ_ONLY_ERROR = 'BookOrbit key is read-only';
const API_PREFIX = '/api/v1';
const PAGE_SIZE = 200;
const CACHE_MS = 5 * 60 * 1000;
const AUDIO_FORMATS = new Set(['m4b', 'm4a', 'mp3', 'opus', 'ogg', 'flac']);
const details = new Map();
const libraryAsins = new WeakMap();
const detailQueue = [];
let activeDetails = 0;
let libraryCache;

function isConfigured() {
  return !!(process.env.BOOKORBIT_URL && process.env.BOOKORBIT_API_KEY && process.env.BOOKORBIT_LIBRARY_ID);
}

function validId(id) {
  if (typeof id !== 'string' && typeof id !== 'number') return false;
  const digits = String(id);
  return digits.length > 0 && digits.length <= 10 && !/[^0-9]/.test(digits) &&
    Number(digits) > 0 && Number(digits) <= 2147483647;
}

function apiUrl(path) {
  return process.env.BOOKORBIT_URL.replace(/\/+$/, '') + API_PREFIX + path;
}

function libraryUrl() {
  const id = process.env.BOOKORBIT_LIBRARY_ID;
  if (isConfigured() && validId(id)) return apiUrl(`/libraries/${id}/books`);
}

function bookUrl(id, suffix = '') {
  if (!validId(id)) throw Object.assign(new Error('Invalid id'), { status: 400 });
  return apiUrl(`/books/${id}${suffix}`);
}

async function request(method, url, data, options = {}) {
  try {
    const config = {
      headers: { 'x-api-key': process.env.BOOKORBIT_API_KEY },
      timeout: 10000,
      maxRedirects: 0,
      ...options
    };
    return await (method === 'post' ? axios.post(url, data, config) : axios.get(url, config));
  } catch (err) {
    // Axios errors can carry the request headers and the upstream response.
    const status = err.response?.status;
    if (options.responseType === 'stream') err.response?.data?.destroy?.();
    const readOnly = status === 403 && err.response.data?.errorCode === 'API_KEY_READ_ONLY';
    const message = readOnly ? READ_ONLY_ERROR : status ? `HTTP ${status}` : 'BookOrbit request failed';
    throw Object.assign(new Error(message), { status });
  }
}

const nullable = (value, type) => value === null || typeof value === type;
const names = value => Array.isArray(value) && value.every(name => typeof name === 'string');

function validCard(card) {
  return card && typeof card.id === 'number' && validId(card.id) &&
    typeof card.title === 'string' && names(card.authors) && names(card.narrators) &&
    nullable(card.seriesName, 'string') && nullable(card.publishedYear, 'number') &&
    nullable(card.seriesIndex, 'string') &&
    typeof card.addedAt === 'string' && Number.isFinite(Date.parse(card.addedAt)) &&
    (card.updatedAt === null || (typeof card.updatedAt === 'string' && Number.isFinite(Date.parse(card.updatedAt)))) &&
    typeof card.hasCover === 'boolean' && Array.isArray(card.files) &&
    card.files.every(file => file && nullable(file.format, 'string') && typeof file.role === 'string');
}

async function fetchPage(page, size, timeout) {
  const url = libraryUrl();
  if (!url) throw new Error('BookOrbit requires a valid numeric library ID');
  const { data } = await request('post', url, {
    sort: [{ field: 'addedAt', dir: 'desc' }],
    pagination: { page, size }
  }, { timeout });
  if (!data || !Number.isSafeInteger(data.total) || data.total < 0 ||
      data.page !== page || data.size !== size || !Array.isArray(data.items) ||
      data.items.length !== Math.min(size, Math.max(0, data.total - page * size)) ||
      !data.items.every(validCard)) {
    throw new Error('Unexpected BookOrbit library response');
  }
  return data;
}

async function fetchCards(limit = Infinity) {
  const cards = [];
  const seen = new Set();
  let total;
  for (let page = 0; ; page++) {
    const result = await fetchPage(page, PAGE_SIZE, 10000);
    total ??= result.total;
    if (total !== result.total) throw new Error('BookOrbit library changed during pagination');
    for (const card of result.items) {
      if (seen.has(card.id)) throw new Error('Duplicate book in BookOrbit library response');
      seen.add(card.id);
      if (card.files.some(file => AUDIO_FORMATS.has(file.format?.toLowerCase()))) cards.push(card);
    }
    if (cards.length >= limit || seen.size === total) return cards.slice(0, limit);
  }
}

// Share four slots across book details and audiobook request status reads.
function drainDetails() {
  while (activeDetails < 4 && detailQueue.length) {
    const { run, resolve } = detailQueue.shift();
    activeDetails++;
    resolve(run().finally(() => {
      activeDetails--;
      drainDetails();
    }));
  }
}

function queueDetail(run) {
  return new Promise(resolve => {
    detailQueue.push({ run, resolve });
    drainDetails();
  });
}

function fetchDetail(card) {
  const key = bookUrl(card.id);
  const version = card.updatedAt ?? card.addedAt;
  const cached = details.get(key);
  if (cached?.version === version) return cached.result;
  const result = queueDetail(async () => {
    try {
      const { data } = await request('get', key);
      const { providerIds, audioMetadata } = data ?? {};
      const { audible = null } = providerIds ?? {};
      const duration = audioMetadata === null ? null : audioMetadata?.durationSeconds;
      if (data?.id !== card.id || !nullable(data.description, 'string') ||
          !providerIds || typeof providerIds !== 'object' || Array.isArray(providerIds) ||
          !nullable(audible, 'string') || (duration !== null && !Number.isFinite(duration))) {
        throw new Error('Unexpected BookOrbit book detail response');
      }
      return {
        asin: audible || '',
        description: data.description,
        duration
      };
    } catch {
      if (details.get(key)?.result === result) details.delete(key);
      return {};
    }
  });
  details.set(key, { version, result });
  return result;
}

async function fetchLibraryCards() {
  const url = libraryUrl();
  if (libraryCache && libraryCache.url === url && Date.now() < libraryCache.expiresAt) return libraryCache.result;
  const entry = { url, expiresAt: Infinity };
  entry.result = fetchCards().then(cards => {
    entry.expiresAt = Date.now() + CACHE_MS;
    return cards;
  }).catch(err => {
    if (libraryCache === entry) libraryCache = undefined;
    throw err;
  });
  libraryCache = entry;
  return entry.result;
}

async function fetchLibraryAsins() {
  const cards = await fetchLibraryCards();
  const cached = libraryAsins.get(cards);
  if (cached) return cached;
  const result = Promise.all(cards.map(fetchDetail)).then(books => {
    // A book without an Audible ID has an empty ASIN. A failed detail read omits it.
    if (books.some(book => book.asin === undefined)) throw new Error('Incomplete BookOrbit library details');
    return new Set(books.map(book => book.asin.toUpperCase()).filter(Boolean));
  }).catch(err => {
    libraryAsins.delete(cards);
    throw err;
  });
  libraryAsins.set(cards, result);
  return result;
}

async function fetchCover(id) {
  const { data, headers } = await request('get', bookUrl(id, '/thumbnail'), undefined, { responseType: 'arraybuffer' });
  const contentType = headers['content-type'];
  if (contentType !== 'image/jpeg' || !data?.byteLength) throw new Error('Unexpected BookOrbit thumbnail response');
  return { buffer: Buffer.from(data), contentType };
}

function resetCache() {
  details.clear();
  libraryCache = undefined;
}

module.exports = { apiUrl, request, queueDetail, READ_ONLY_ERROR, isConfigured, validId, libraryUrl, fetchCards, fetchLibraryCards, fetchLibraryAsins, fetchDetail, fetchCover, resetCache,
  checkHealth: () => fetchPage(0, 1, 5000) };
