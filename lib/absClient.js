const axios = require('axios');

const bookOrbit = require('./bookOrbitClient');

const CACHE_MS = 5 * 60 * 1000;
const ITEM_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PRODUCED = /dramati[sz]ed|full[- ]?cast|graphic ?audio|audio drama/i;

function isProduced(title, narrator) {
  if (PRODUCED.test(title || '')) return true;
  const count = (narrator || '').split(',').filter(s => s.trim()).length;
  return count >= 4;
}

let cache = { at: 0, items: null };
let libCache = { at: 0, items: null };

let orbitRecentCache;

function backendName() {
  return bookOrbit.isConfigured() ? 'BookOrbit' : 'Audiobookshelf';
}

function validCoverId(id) {
  return bookOrbit.isConfigured() ? bookOrbit.validId(id) : ITEM_ID_RE.test(id);
}

function isConfigured() {
  if (bookOrbit.isConfigured()) return true;
  return !!(process.env.ABS_URL && process.env.ABS_API_KEY && process.env.ABS_LIBRARY_ID);
}

const NAMED_ENTITIES = {
  '&nbsp;': ' ',
  '&quot;': '"',
  '&apos;': "'",
  '&lt;': '<',
  '&gt;': '>',
  '&amp;': '&'
};

// Strip tags before decoding references in a single pass so escaped entities
// like &amp;lt; stay literal in the info card.
function plainText(html) {
  if (!html) return '';
  return String(html)
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<\/p>/gi, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/&(?:nbsp|quot|apos|lt|gt|amp|#([0-9]+)|#[xX]([0-9a-fA-F]+));/g, (reference, decimal, hex) => {
      if (decimal === undefined && hex === undefined) return NAMED_ENTITIES[reference];
      const codePoint = hex === undefined ? Number(decimal) : Number.parseInt(hex, 16);
      if (codePoint === 0 || codePoint > 0x10FFFF || (codePoint >= 0xD800 && codePoint <= 0xDFFF)) {
        return reference;
      }
      return String.fromCodePoint(codePoint);
    })
    .replace(/\s+/g, ' ')
    .trim();
}

// One minified ABS library item (GET /api/libraries/:id/items?minified=1) ->
// what the dashboard needs. Duration is seconds in ABS; shown as hours.
function mapItem(item, publicUrl) {
  const media = item.media || {};
  const md = media.metadata || {};
  const base = (publicUrl || '').replace(/\/+$/, '');
  return {
    id: item.id,
    title: md.title || 'Untitled',
    author: md.authorName || '',
    narrator: md.narratorName || '',
    series: md.seriesName || '',
    year: md.publishedYear || '',
    hours: media.duration ? Math.round(media.duration / 360) / 10 : null,
    overview: plainText(md.description),
    addedAt: item.addedAt || null, // epoch ms, same as Tautulli's rows (timeAgo takes either)
    cover: media.coverPath ? `/api/audiobooks/cover/${item.id}` : null,
    link: base ? `${base}/item/${item.id}` : null,
    produced: isProduced(md.title, md.narratorName)
  };
}

function bookOrbitMetadata(card) {
  const narrator = card.narrators.join(', ');
  const series = card.seriesName || '';
  return {
    title: card.title,
    author: card.authors.join(', '),
    narrator,
    series: series && card.seriesIndex ? `${series} #${card.seriesIndex}` : series,
    produced: isProduced(card.title, narrator)
  };
}

async function fetchBookOrbitRecent(limit) {
  const url = bookOrbit.libraryUrl();
  const base = (process.env.BOOKORBIT_PUBLIC_URL || '').replace(/\/+$/, '');
  if (orbitRecentCache && orbitRecentCache.url === url && orbitRecentCache.base === base &&
      orbitRecentCache.limit === limit && Date.now() - orbitRecentCache.at < CACHE_MS) return orbitRecentCache.items;
  const cards = await bookOrbit.fetchCards(limit);
  const items = await Promise.all(cards.map(async card => {
    const detail = await bookOrbit.fetchDetail(card);
    return {
      id: card.id,
      ...bookOrbitMetadata(card),
      year: card.publishedYear || '',
      hours: detail.duration ? Math.round(detail.duration / 360) / 10 : null,
      overview: plainText(detail.description),
      addedAt: Date.parse(card.addedAt),
      cover: card.hasCover ? `/api/audiobooks/cover/${card.id}` : null,
      link: base ? `${base}/book/${card.id}` : null
    };
  }));
  orbitRecentCache = { url, base, limit, at: Date.now(), items };
  return items;
}

async function fetchRecentlyAdded(limit = 10) {
  if (bookOrbit.isConfigured()) return fetchBookOrbitRecent(limit);
  if (cache.items && Date.now() - cache.at < CACHE_MS) return cache.items;
  const { data } = await axios.get(`${process.env.ABS_URL}/api/libraries/${process.env.ABS_LIBRARY_ID}/items`, {
    params: { sort: 'addedAt', desc: 1, limit, minified: 1 },
    headers: { Authorization: `Bearer ${process.env.ABS_API_KEY}` },
    timeout: 10000
  });
  const items = (data.results || [])
    .filter(i => !i.isMissing && !i.isInvalid)
    .map(i => mapItem(i, process.env.ABS_PUBLIC_URL));
  cache = { at: Date.now(), items };
  return items;
}

async function fetchCover(id) {
  if (bookOrbit.isConfigured()) return bookOrbit.fetchCover(id);
  if (!ITEM_ID_RE.test(id)) throw Object.assign(new Error('Invalid id'), { status: 400 });
  const { data, headers } = await axios.get(`${process.env.ABS_URL}/api/items/${id}/cover`, {
    params: { width: 400, format: 'jpeg' },
    headers: { Authorization: `Bearer ${process.env.ABS_API_KEY}` },
    responseType: 'arraybuffer',
    timeout: 10000
  });
  return { buffer: Buffer.from(data), contentType: headers['content-type'] || 'image/jpeg' };
}

// Every book in the library (minified), for suggestions: titles, authors, series, ASINs.
async function fetchLibrary() {
  if (bookOrbit.isConfigured()) {
    const cards = await bookOrbit.fetchLibraryCards();
    return Promise.all(cards.map(async card => {
      const { asin = '' } = await bookOrbit.fetchDetail(card);
      return { ...bookOrbitMetadata(card), asin };
    }));
  }
  if (libCache.items && Date.now() - libCache.at < CACHE_MS) return libCache.items;
  const { data } = await axios.get(`${process.env.ABS_URL}/api/libraries/${process.env.ABS_LIBRARY_ID}/items`, {
    params: { limit: 1000, minified: 1 },
    headers: { Authorization: `Bearer ${process.env.ABS_API_KEY}` },
    timeout: 20000
  });
  const items = (data.results || []).filter(i => !i.isMissing && !i.isInvalid).map(i => {
    const md = i.media?.metadata || {};
    return {
      title: md.title || '',
      author: md.authorName || '',
      narrator: md.narratorName || '',
      series: md.seriesName || '',
      asin: md.asin || '',
      produced: isProduced(md.title, md.narratorName)
    };
  });
  libCache = { at: Date.now(), items };
  return items;
}

function _resetCache() {
  orbitRecentCache = undefined;
  bookOrbit.resetCache();
  cache = { at: 0, items: null };
  libCache = { at: 0, items: null };
}

module.exports = { isConfigured, backendName, validCoverId, plainText, mapItem, fetchRecentlyAdded, fetchLibrary, fetchCover, ITEM_ID_RE, PRODUCED, isProduced, _resetCache };
