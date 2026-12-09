const orbit = require('./bookOrbitClient');

// Read-only "New in Comics" tile. Comics live in a separate BookOrbit library
// (BOOKORBIT_COMICS_LIBRARY_ID). The list request shape is the same one
// bookOrbitClient uses for the audiobook library: POST /libraries/:id/books with
// sort + pagination, which only reads.
const CACHE_MS = 5 * 60 * 1000;
const FETCH_SIZE = 200;
const MAX_TILES = 12;

let cache;

function isConfigured() {
  return !!(process.env.BOOKORBIT_URL && process.env.BOOKORBIT_API_KEY &&
    orbit.validId(process.env.BOOKORBIT_COMICS_LIBRARY_ID || ''));
}

function listUrl() {
  if (isConfigured()) return orbit.apiUrl(`/libraries/${process.env.BOOKORBIT_COMICS_LIBRARY_ID}/books`);
}

const nullable = (value, type) => value === null || value === undefined || typeof value === type;

function validComic(card) {
  return card && typeof card.id === 'number' && orbit.validId(card.id) &&
    typeof card.title === 'string' && nullable(card.seriesName, 'string') &&
    nullable(card.seriesIndex, 'string') && typeof card.addedAt === 'string' &&
    Number.isFinite(Date.parse(card.addedAt)) && typeof card.hasCover === 'boolean';
}

async function fetchNewest() {
  const url = listUrl();
  if (!url) throw new Error('BookOrbit comics library is not configured');
  const { data } = await orbit.request('post', url, {
    sort: [{ field: 'addedAt', dir: 'desc' }],
    pagination: { page: 0, size: FETCH_SIZE }
  });
  if (!data || !Array.isArray(data.items) || !data.items.every(validComic)) {
    throw new Error('Unexpected BookOrbit comics response');
  }
  return data.items;
}

// Group issues by series, newest series first. A book with no series is its own tile.
function groupIssues(cards, publicUrl) {
  const base = (publicUrl || '').replace(/\/+$/, '');
  const groups = new Map();
  const ordered = [...cards].sort((a, b) => Date.parse(b.addedAt) - Date.parse(a.addedAt));
  for (const card of ordered) {
    const series = (card.seriesName || '').trim();
    const key = series ? `s:${series.toLowerCase()}` : `b:${card.id}`;
    let group = groups.get(key);
    if (!group) {
      group = { series: series || card.title, newest: card, count: 0, cover: null };
      groups.set(key, group);
    }
    group.count++;
    if (!group.cover && card.hasCover) group.cover = card;
  }
  return [...groups.values()].slice(0, MAX_TILES).map(g => ({
    id: g.newest.id,
    series: g.series,
    newestIssue: g.newest.seriesIndex ? `#${g.newest.seriesIndex}` : g.newest.title,
    count: g.count,
    addedAt: Date.parse(g.newest.addedAt),
    cover: g.cover ? `/api/comics/cover/${g.cover.id}` : null,
    link: base ? `${base}/book/${g.newest.id}` : null
  }));
}

async function fetchRecent() {
  const url = listUrl();
  const base = process.env.BOOKORBIT_PUBLIC_URL || '';
  if (cache && cache.url === url && cache.base === base && Date.now() - cache.at < CACHE_MS) return cache.items;
  const items = groupIssues(await fetchNewest(), base);
  cache = { url, base, at: Date.now(), items };
  return items;
}

function resetCache() { cache = undefined; }

module.exports = { isConfigured, listUrl, fetchRecent, groupIssues, resetCache };
